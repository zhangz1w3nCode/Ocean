import * as fs from 'node:fs'
import * as path from 'node:path'
import { type AssetKind, isAssetKind, isDirKind, normalizeAssetName } from './review-paths'
import { commitPaths, isManaged, runGit } from './review-git'
import { readEntry, removeEntry, setEntryStatus } from './review-queue'
import { readFrontmatterField, setFrontmatterFields } from './review-frontmatter'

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

// 快照落盘基准：目录型资产落在 <kind>/<name>/ 下，单文件资产落在 <kind>/ 下（知识快照带子目录层级）
function liveBaseDir(root: string, kind: AssetKind, name: string): string {
  return isDirKind(kind)
    ? path.join(root, '.ocean', kind, name)
    : path.join(root, '.ocean', kind)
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

// 通过：快照写 approved → 按相对路径落盘 → 该资产一条提交 → 删快照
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
  const liveBase = liveBaseDir(root, kind, norm)
  const repoBase = isDirKind(kind) ? `${kind}/${norm}` : kind

  try {
    for (const file of entry.files) {
      const content = file.relPath === entry.primaryRelPath
        ? approvedContent(kind, file.relPath, file.content, at)
        : file.content
      const target = path.join(liveBase, ...file.relPath.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content, 'utf-8')
      relPaths.push(`${repoBase}/${file.relPath}`)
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

  const liveBase = liveBaseDir(root, kind, norm)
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