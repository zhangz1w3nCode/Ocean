import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  type AssetKind,
  isAssetKind,
  isDirKind,
  isSnapshotTextPath,
  liveAssetBaseDir,
  normalizeAssetName,
  readTextFileStrict,
} from './review-paths'
import { commitPaths, managedStateDetail, runGit } from './review-git'
import { newerPendingTimestamp, readEntry, removeEntry, setEntryStatus } from './review-queue'
import { setFrontmatterFields } from './review-frontmatter'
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
  // 快照内容不是合法 UTF-8 时置 true（正常链路不会出现：二进制不进快照）
  binary?: boolean
}

function defaultCommitMessage(kind: AssetKind, name: string, ts: string): string {
  return `chore(${kind}): ${name} ${ts}`
}

// 通过后线上文件即「已通过」：统一写 reviewStatus/ reviewedAt（六类资产完全一致，无知识专属逻辑）
function approvedContent(content: string, at: string): string {
  return setFrontmatterFields(content, { reviewStatus: 'approved', reviewedAt: at })
}

// 目录型资产：通过 = 线上与该快照全量一致。快照里没有的「文本文件」从线上删掉（= 编辑器草稿里删掉的），
// 但运行期目录（workflows 的 instance/）、队列元数据、.git 与二进制文件永不删。
// 二进制文件本来就不进快照（P1-1），这里删它等于直接丢用户数据。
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
      if (snapshotRelPaths.has(relPath)) continue
      if (!isSnapshotTextPath(relPath)) continue
      // 扩展名是文本但内容不是合法 UTF-8：同样按二进制处理（不删、也不进快照）
      if (readTextFileStrict(full) === null) continue
      fs.unlinkSync(full)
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
  opts?: { message?: string; force?: boolean },
): ApproveResult {
  const managed = managedStateDetail(root)
  if (managed.state === 'none') return { success: false, error: '尚未开启资产托管' }
  if (managed.state === 'error') {
    return { success: false, error: `资产托管仓库不可用，审核通过已中止: ${managed.error}` }
  }
  const norm = normalizeAssetName(name)
  if (!norm) return { success: false, error: `非法资产名: ${name}` }
  const entry = readEntry(root, kind, norm, ts)
  if (!entry) return { success: false, error: '待审条目不存在' }
  if (entry.status !== 'pending') return { success: false, error: '该条目已被处理' }

  // 越序通过会让线上内容静默回退：同资产还有更新的待审快照时必须显式 --force（P2-6）
  if (!opts?.force) {
    const newer = newerPendingTimestamp(root, kind, norm, ts)
    if (newer) {
      return {
        success: false,
        error: `同资产存在更新的待审快照 ${newer}，现在通过 ${ts} 会把线上内容回退到旧版本。请先通过较新的快照；确认要以旧快照为准时可用 CLI 的 --force 强制通过`,
      }
    }
  }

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
        ? approvedContent(file.content, at)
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
    // 知识通过后按「线上全部知识」重算全局索引（设计：INDEX.md 的再生成放在审核通过时）。
    // 只在 INDEX.md 已存在时重算，避免凭空创建用户没启用的索引文件。
    if (kind === 'knowledges' && norm.toLowerCase() !== 'index') {
      const indexPath = path.join(root, '.ocean', 'knowledges', 'INDEX.md')
      if (fs.existsSync(indexPath)) {
        const entries = collectLiveKnowledgeEntries(root)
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

// 线上全部知识（排除 INDEX.md），供 INDEX.md 重算使用；线上即已通过，不再看 status
function collectLiveKnowledgeEntries(root: string): Array<{ name: string; category?: string }> {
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

// 审核详情：快照内容与线上当前内容逐文件配对，供审核页 diff。
// 线上存在但不在快照内的二进制文件单独列出（标注「二进制文件（不参与 diff）」）：
// 它们不进快照、不参与 diff，也不会在通过时被改写（P1-1）。
export function getEntryDetail(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
): { success: boolean; error?: string; files?: ReviewDetailFile[]; binaryFiles?: string[] } {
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
      // 快照只收文本扩展名；保留字段供前端兜底标注（正常链路恒为 false）
      binary: !isSnapshotTextPath(file.relPath),
    }
  })

  return { success: true, files, binaryFiles: listBinaryLiveFiles(kind, liveBase, new Set(entry.files.map((f) => f.relPath))) }
}

// 线上资产目录内被排除在 diff 之外的二进制文件（只对目录型资产有意义）
function listBinaryLiveFiles(kind: AssetKind, liveBase: string, snapshotRelPaths: Set<string>): string[] {
  if (!isDirKind(kind) || !fs.existsSync(liveBase)) return []
  const out: string[] = []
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
      if (snapshotRelPaths.has(relPath)) continue
      const textual = isSnapshotTextPath(relPath) && readTextFileStrict(full) !== null
      if (!textual) out.push(relPath)
    }
  }
  walk(liveBase)
  return out.sort()
}

// 拒绝：原因必填，只改队列快照，不产生 git 动作
export function rejectEntry(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
  reason: string,
): RejectResult {
  const managed = managedStateDetail(root)
  if (managed.state === 'error') {
    return { success: false, error: `资产托管仓库不可用，审核拒绝已中止: ${managed.error}` }
  }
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
  if (managedStateDetail(root).state !== 'managed') return []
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