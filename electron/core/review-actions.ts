import * as fs from 'node:fs'
import * as path from 'node:path'
import { type AssetKind, isAssetKind, isDirKind, liveAssetBaseDir, normalizeAssetName } from './review-paths'
import { commitPaths, isManaged, runGit } from './review-git'
import { readEntry, removeEntry, setEntryStatus } from './review-queue'
import { readFrontmatterField, setFrontmatterFields } from './review-frontmatter'
import { generateKnowledgeIndex } from './knowledge-index'

export interface ApproveResult {
  success: boolean
  hash?: string
  message?: string
  error?: string
}

export interface RejectResult {
  success: boolean
  error?: string
}

export interface CommitEntry {
  hash: string
  date: string
  message: string
  kind: AssetKind
  name: string
}

export interface ReviewDetailFile {
  path: string
  liveContent: string | null
  snapshotContent: string
}

function defaultCommitMessage(kind: AssetKind, name: string, ts: string): string {
  return `chore(${kind}): ${name} ${ts}`
}

// 通过后线上文件即「已通过」：写 reviewStatus/ reviewedAt；知识同时把旧 status 置为 validated，
// 以免旧检索（status === validated）看不到新通过的卡片
function approvedContent(kind: AssetKind, relPath: string, content: string, at: string): string {
  let next = setFrontmatterFields(content, { reviewStatus: 'approved', reviewedAt: at })
  if (kind === 'knowledges' && readFrontmatterField(content, 'status') !== null) {
    next = setFrontmatterFields(next, { status: 'validated' })
  }
  return next
}

// 目录型资产：通过 = 线上与该快照全量一致。快照里没有的文件从线上删掉（= 编辑器草稿里删掉的），
// 但运行时目录（workflows 的 instance/）、队列元数据与 .git 永不删；目录只在变空时才清理。
function pruneLiveToSnapshot(kind: AssetKind, liveBase: string, snapshotRelPaths: Set<string>): void {
  if (!fs.existsSync(liveBase)) return
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name === '.review.json' || item.name === '.git') continue
      if (kind === 'workflows' && item.name === 'instance') continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      const relPath = path.relative(liveBase, full).split(path.sep).join('/')
      if (!snapshotRelPaths.has(relPath)) fs.unlinkSync(full)
    }
    if (dir === liveBase) return
    // 空目录清理：只删空目录（有内容一律保留）
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir)
    } catch {
      // 清理失败不影响入库（目录还在，但没有文件）
    }
  }
  walk(liveBase)
}

// 通过：快照写 approved → 按相对路径落盘（目录型资产与快照对齐）→ 该资产一条提交 → 删快照
export function approveEntry(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
  opts?: { message?: string },
): ApproveResult {
  if (!isManaged(root)) return { success: false, error: '尚未开启资产托管' }
  const norm = normalizeAssetName(name)
  if (!norm) return { success: false, error: `非法资产名: ${name}` }
  const entry = readEntry(root, kind, norm, ts)
  if (!entry) return { success: false, error: '待审条目不存在' }
  if (entry.status !== 'pending') return { success: false, error: '该条目已被处理' }

  const at = new Date().toISOString()
  const message = (opts?.message || '').trim() || defaultCommitMessage(kind, norm, ts)
  const relPaths: string[] = []
  const liveBase = liveAssetBaseDir(root, kind, norm)
  const dirKind = isDirKind(kind)
  // 目录型资产按资产目录整体提交：git add -A 才能把删除也放进暂存区
  const repoBase = dirKind ? `${kind}/${norm}` : kind
  const snapshotRelPaths = new Set(entry.files.map((file) => file.relPath))

  try {
    for (const file of entry.files) {
      const content = file.relPath === entry.primaryRelPath
        ? approvedContent(kind, file.relPath, file.content, at)
        : file.content
      const target = path.join(liveBase, ...file.relPath.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content, 'utf-8')
      if (!dirKind) relPaths.push(`${repoBase}/${file.relPath}`)
    }
    // 目录型资产：快照是资产全量镜像，线上多出来的文件即已删除
    if (dirKind) {
      pruneLiveToSnapshot(kind, liveBase, snapshotRelPaths)
      relPaths.push(repoBase)
    }
    // 知识通过后按「已通过」内容重算全局索引（设计：INDEX.md 的再生成放在审核通过时）。
    // 只在 INDEX.md 已存在时重算，避免凭空创建用户没启用的索引文件。
    if (kind === 'knowledges' && norm.toLowerCase() !== 'index') {
      const indexPath = path.join(root, '.ocean', 'knowledges', 'INDEX.md')
      if (fs.existsSync(indexPath)) {
        const entries = collectApprovedKnowledgeEntries(root)
        fs.writeFileSync(indexPath, generateKnowledgeIndex(entries), 'utf-8')
        relPaths.push('knowledges/INDEX.md')
      }
    }
  } catch (e: any) {
    // 落盘失败时保留快照，便于重新通过；已写入的部分文件按设计不回收
    return { success: false, error: `写入线上文件失败: ${e?.message ?? String(e)}` }
  }

  const commit = commitPaths(root, relPaths, message)
  if (!commit.success) {
    // 提交失败保留快照（线上文件已是新内容但未提交，设置页展示未提交变更）
    return { success: false, error: commit.error || '提交失败' }
  }

  removeEntry(root, kind, norm, ts)
  return { success: true, hash: commit.hash, message }
}

// 已通过的知识条目（status: validated），供 INDEX.md 重算使用
function collectApprovedKnowledgeEntries(root: string): Array<{ name: string; category?: string }> {
  const base = path.join(root, '.ocean', 'knowledges')
  const out: Array<{ name: string; category?: string }> = []
  if (!fs.existsSync(base)) return out
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name.startsWith('.')) continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      if (!item.name.toLowerCase().endsWith('.md')) continue
      if (item.name.toLowerCase() === 'index.md') continue
      const raw = fs.readFileSync(full, 'utf-8')
      if ((readFrontmatterField(raw, 'status') || '').trim() !== 'validated') continue
      const relDir = path.relative(base, path.dirname(full)).split(path.sep).join('/')
      out.push({
        name: item.name.replace(/\.md$/i, ''),
        category: relDir || undefined,
      })
    }
  }
  walk(base)
  return out
}

// 审核详情：快照内容与线上当前内容逐文件配对，供审核页 diff
export function getEntryDetail(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
): { success: boolean; error?: string; files?: ReviewDetailFile[] } {
  const norm = normalizeAssetName(name)
  if (!norm) return { success: false, error: `非法资产名: ${name}` }
  const entry = readEntry(root, kind, norm, ts)
  if (!entry) return { success: false, error: '待审条目不存在' }

  const liveBase = liveAssetBaseDir(root, kind, norm)
  const files = entry.files.map((file) => {
    const livePath = path.join(liveBase, ...file.relPath.split('/'))
    return {
      path: file.relPath,
      liveContent: fs.existsSync(livePath) ? fs.readFileSync(livePath, 'utf-8') : null,
      snapshotContent: file.content,
    }
  })
  return { success: true, files }
}

// 拒绝：原因必填，只改队列快照，不产生 git 动作
export function rejectEntry(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
  reason: string,
): RejectResult {
  const trimmed = String(reason ?? '').trim()
  if (!trimmed) return { success: false, error: '拒绝原因不能为空' }
  const norm = normalizeAssetName(name)
  if (!norm) return { success: false, error: `非法资产名: ${name}` }
  const entry = readEntry(root, kind, norm, ts)
  if (!entry) return { success: false, error: '待审条目不存在' }
  if (entry.status !== 'pending') return { success: false, error: '该条目已被处理' }

  const ok = setEntryStatus(root, kind, norm, ts, 'rejected', {
    reason: trimmed,
    at: new Date().toISOString(),
  })
  return ok ? { success: true } : { success: false, error: '写入拒绝状态失败' }
}

// 已通过列表不单独存历史：读 git log，按六类路径过滤，每条 commit 一张卡
export function listApproved(root: string, limit: number = 200): CommitEntry[] {
  if (!isManaged(root)) return []
  const res = runGit(root, [
    '-c', 'core.quotepath=false',
    'log',
    '--name-status',
    `-n${Math.max(1, limit)}`,
    '--format=%x1e%h%x09%cI%x09%s',
  ])
  if (res.status !== 0) return []

  const out: CommitEntry[] = []
  for (const block of String(res.stdout || '').split('\x1e')) {
    const lines = block.split('\n').filter((l) => l.trim())
    if (lines.length === 0) continue
    const [hash, date, ...subjectParts] = lines[0].split('\t')
    const message = subjectParts.join('\t')
    for (const line of lines.slice(1)) {
      // name-status 行：状态 + 制表符 + 路径（重命名时有两列）
      const cols = line.split('\t')
      if (cols.length < 2) continue
      const filePath = cols[cols.length - 1].trim()
      const asset = toAsset(filePath)
      if (!asset) continue
      out.push({ hash, date, message, kind: asset.kind, name: asset.name })
      break
    }
  }
  return out
}

function toAsset(filePath: string): { kind: AssetKind; name: string } | null {
  const segs = filePath.split('/').filter(Boolean)
  if (segs.length < 2) return null
  const kind = segs[0]
  if (!isAssetKind(kind)) return null
  if (kind === 'skills' || kind === 'workflows') {
    return { kind, name: segs[1] }
  }
  const rel = segs.slice(1).join('/').replace(/\.md$/i, '')
  return { kind, name: rel }
}