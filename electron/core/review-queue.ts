import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  type AssetKind,
  isAssetKind,
  normalizeAssetName,
  normalizeAssetNameForKind,
  reviewQueueEntryDir,
  reviewQueueRoot,
  nextTimestamp,
} from './review-paths'
import { readFrontmatterField, setFrontmatterFields } from './review-frontmatter'
import { headAssetRef, headAssetRefs } from './review-git'

export interface QueueFile {
  relPath: string
  content: string
}

export type ReviewStatus = 'pending' | 'approved' | 'rejected'

// create/update 只影响审核卡展示（新建 = 全新增），不影响入队逻辑
export type QueueSource = 'create' | 'update'

export interface QueueEntry {
  kind: AssetKind
  name: string
  timestamp: string
  status: ReviewStatus
  reviewReason?: string
  // 资产主 Markdown 在快照内的相对路径；纯数据快照（如只存 meta-data/flow.json）为 null
  primaryRelPath: string | null
  files: QueueFile[]
  source: QueueSource
  // 入队时该资产在托管分支 HEAD 上的基线标识（blob / tree SHA，或「不存在」）。
  // 旧条目没有这个字段，按 undefined 处理（走原逻辑，不做基线校验）。
  baseRef?: string
  // 由 listQueue 标注：快照基线已落后于线上 HEAD（桌面审核列表「已过时」标识）。
  // readEntry 不算这个值，避免每次读条目都多跑一次 git。
  stale?: boolean
}

// 队列元数据文件：记录来源，并在快照没有主 Markdown 时代为记录审核状态。
// 它只存在于 reviewQueue 内，永不参与落盘与入库。
// 同时充当「这个目录是不是一条快照」的唯一标识：不能靠目录名像不像时间戳来认
// （资产名本身可以全是数字，P2-5）。
const QUEUE_META_FILE = '.review.json'

interface QueueMeta {
  reviewStatus?: ReviewStatus
  reviewReason?: string
  reviewedAt?: string
  source?: QueueSource
  // 入队时该资产在托管分支 HEAD 的基线标识：通过前用它与「当前 HEAD」比对，
  // 拦住「先过新快照、再过旧快照」造成的线上内容静默回退（P1）。
  // 只有入队时读不到 git（未托管 / 仓库不可用）才不写这个字段。
  baseRef?: string
}

const TS_DIR_RE = /^\d{10,}$/

function entryDir(root: string, kind: AssetKind, name: string, ts: string): string {
  return reviewQueueEntryDir(root, kind, name, ts)
}

// 相对路径合法性：禁止绝对路径、反斜杠、空段、./..，并排除运行时目录
function isUsableRelPath(relPath: string): boolean {
  const p = String(relPath ?? '')
  if (!p || p.startsWith('/') || p.includes('\\')) return false
  const segs = p.split('/')
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return false
  if (segs.includes('instance')) return false
  if (segs.includes('.git')) return false
  return true
}

// 资产主 Markdown：技能 SKILL.md、工作流 WORKFLOW.md、其余取快照内第一个 .md
function resolvePrimaryRelPath(kind: AssetKind, files: QueueFile[]): string | null {
  const byName = (p: string) => files.find((f) => f.relPath === p)
  if (kind === 'skills') return byName('SKILL.md')?.relPath ?? null
  if (kind === 'workflows') return byName('WORKFLOW.md')?.relPath ?? null
  const md = files.filter((f) => f.relPath.toLowerCase().endsWith('.md'))
  if (md.length === 0) return null
  return md[0].relPath
}

function readMeta(dir: string): QueueMeta | null {
  const p = path.join(dir, QUEUE_META_FILE)
  if (!fs.existsSync(p)) return null
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as QueueMeta
  } catch {
    return null
  }
}

function writeMeta(dir: string, meta: QueueMeta): void {
  fs.writeFileSync(path.join(dir, QUEUE_META_FILE), JSON.stringify(meta, null, 2) + '\n', 'utf-8')
}

function listFilesRecursive(baseDir: string, current: string, out: string[]): void {
  if (!fs.existsSync(current)) return
  for (const item of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(current, item.name)
    if (item.isDirectory()) {
      listFilesRecursive(baseDir, full, out)
    } else if (item.name !== QUEUE_META_FILE) {
      out.push(path.relative(baseDir, full).split(path.sep).join('/'))
    }
  }
}

export interface EnqueueInput {
  kind: AssetKind
  name: string
  files: QueueFile[]
  source?: QueueSource
}

export interface EnqueueResult {
  queued: boolean
  timestamp?: string
  dir?: string
  error?: string
}

// 入队：把资产快照写进 reviewQueue，主 Markdown 标记 reviewStatus: pending
export function enqueue(root: string, input: EnqueueInput): EnqueueResult {
  const { kind, files } = input
  if (!isAssetKind(String(kind))) return { queued: false, error: `未知资产类型: ${kind}` }
  const name = normalizeAssetNameForKind(kind, input.name)
  if (!name) return { queued: false, error: `非法资产名: ${input.name}` }

  const usable = (files || []).filter((f) => isUsableRelPath(f.relPath))
  if (usable.length === 0) return { queued: false, error: '没有可写入的文件' }

  const assetDir = path.join(reviewQueueRoot(root), kind, name)
  let ts = ''
  try {
    fs.mkdirSync(assetDir, { recursive: true })
    ts = nextTimestamp(assetDir)
    const dir = entryDir(root, kind, name, ts)
    const primary = resolvePrimaryRelPath(kind, usable)
    for (const file of usable) {
      const target = path.join(dir, ...file.relPath.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      const content = file.relPath === primary
        ? setFrontmatterFields(file.content, { reviewStatus: 'pending' })
        : file.content
      fs.writeFileSync(target, content, 'utf-8')
    }
    const meta: QueueMeta = { source: input.source || 'update' }
    // 基线标识在入队时定下：读不到 git（未托管 / 仓库不可用）时不写，该条目走原逻辑
    const base = headAssetRef(root, kind, name)
    if (base.ref) meta.baseRef = base.ref
    // 没有主 Markdown 的快照（如只改了 meta-data/flow.json）用 meta 承载状态
    if (!primary) meta.reviewStatus = 'pending'
    writeMeta(dir, meta)
    return { queued: true, timestamp: ts, dir }
  } catch (e: any) {
    if (ts) fs.rmSync(entryDir(root, kind, name, ts), { recursive: true, force: true })
    return { queued: false, error: `入队失败: ${e?.message ?? String(e)}` }
  }
}

export function readEntry(root: string, kind: AssetKind, name: string, ts: string): QueueEntry | null {
  if (!isAssetKind(String(kind))) return null
  const norm = normalizeAssetName(name)
  if (!norm || !TS_DIR_RE.test(String(ts))) return null
  const dir = entryDir(root, kind, norm, ts)
  if (!fs.existsSync(dir)) return null

  const relPaths: string[] = []
  listFilesRecursive(dir, dir, relPaths)
  const files: QueueFile[] = relPaths
    .filter((relPath) => isUsableRelPath(relPath))
    .map((relPath) => ({
      relPath,
      content: fs.readFileSync(path.join(dir, ...relPath.split('/')), 'utf-8'),
    }))
  const primaryRelPath = resolvePrimaryRelPath(kind, files)
  const meta = readMeta(dir)

  let status: ReviewStatus = 'pending'
  let reviewReason: string | undefined
  if (primaryRelPath) {
    const primaryContent = files.find((f) => f.relPath === primaryRelPath)!.content
    const raw = readFrontmatterField(primaryContent, 'reviewStatus')
    // 线上视为已通过；队列里缺失状态说明快照损坏，按待审处理
    status = raw === 'approved' || raw === 'rejected' ? raw : 'pending'
    reviewReason = readFrontmatterField(primaryContent, 'reviewReason') || undefined
  } else if (meta?.reviewStatus) {
    status = meta.reviewStatus
    reviewReason = meta.reviewReason
  }

  return {
    kind,
    name: norm,
    timestamp: ts,
    status,
    reviewReason,
    primaryRelPath,
    files,
    source: meta?.source || 'update',
    ...(meta?.baseRef ? { baseRef: meta.baseRef } : {}),
  }
}

// 该资产的快照目录是否已存在（目录内含 .review.json），不靠目录名形状判断
export function isQueueEntryDir(dir: string): boolean {
  return fs.existsSync(path.join(dir, QUEUE_META_FILE))
}

// 比 ts 更新的待审快照（同资产）。用于阻止「先通过新快照、再通过旧快照」造成的静默回退（P2-6）
export function newerPendingTimestamp(root: string, kind: AssetKind, name: string, ts: string): string | null {
  if (!isAssetKind(String(kind))) return null
  const norm = normalizeAssetName(name)
  const current = Number(ts)
  if (!norm || !Number.isFinite(current)) return null
  const assetDir = path.join(reviewQueueRoot(root), kind, norm)
  if (!fs.existsSync(assetDir)) return null
  const newer = fs.readdirSync(assetDir, { withFileTypes: true })
    .filter((item) => item.isDirectory() && isQueueEntryDir(path.join(assetDir, item.name)))
    .map((item) => item.name)
    .filter((t) => Number(t) > current)
    .sort((a, b) => Number(a) - Number(b))
  for (const t of newer) {
    const entry = readEntry(root, kind, norm, t)
    if (entry && entry.status === 'pending') return t
  }
  return null
}

// 快照基线是否落后于线上：与 approveEntry 的基线校验同一判定。
// 判在 listQueue 里一次批量算完（每条单跑一次 git 会把列表拖慢）：stale 为 true 的条目
// 在审核列表/详情里标「已过时」，通过时会被后端拒绝。

// 列举队列：默认只看待审，按时间戳升序（先入先审）
export function listQueue(root: string, status: ReviewStatus = 'pending'): QueueEntry[] {
  const base = reviewQueueRoot(root)
  if (!fs.existsSync(base)) return []
  const entries: QueueEntry[] = []

  const walk = (kind: AssetKind, dir: string): void => {
    if (!fs.existsSync(dir)) return
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!item.isDirectory()) continue
      const full = path.join(dir, item.name)
      if (isQueueEntryDir(full)) {
        const name = path.relative(path.join(base, kind), path.dirname(full)).split(path.sep).join('/')
        const entry = readEntry(root, kind, name, item.name)
        if (entry && entry.status === status) entries.push(entry)
      } else {
        walk(kind, full)
      }
    }
  }

  for (const kind of fs.readdirSync(base, { withFileTypes: true })) {
    if (!kind.isDirectory() || !isAssetKind(kind.name)) continue
    walk(kind.name, path.join(base, kind.name))
  }

  markStale(root, entries)

  return entries.sort((a, b) =>
    Number(a.timestamp) - Number(b.timestamp) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

// 「已过时」标注：一次 git 调用算出所有带 baseRef 条目的当前基线。
// 读不到仓库（未托管 / 仓库不可用）时一律不标：不误报，真正的拦截在通过时。
function markStale(root: string, entries: QueueEntry[]): void {
  const withBase = entries.filter((entry) => entry.baseRef !== undefined)
  const refs = withBase.length > 0
    ? headAssetRefs(root, withBase.map((entry) => ({ kind: entry.kind, name: entry.name }))).refs
    : undefined
  for (const entry of entries) {
    if (entry.baseRef === undefined || !refs) {
      entry.stale = false
      continue
    }
    entry.stale = (refs.get(`${entry.kind}/${entry.name}`) ?? entry.baseRef) !== entry.baseRef
  }
}

// 改写快照状态：有主 Markdown 写 frontmatter，否则退回队列元数据
export function setEntryStatus(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
  status: ReviewStatus,
  extra?: { reason?: string; at?: string },
): boolean {
  const norm = normalizeAssetName(name)
  if (!norm) return false
  const dir = entryDir(root, kind, norm, ts)
  if (!fs.existsSync(dir)) return false
  const entry = readEntry(root, kind, norm, ts)
  if (!entry) return false

  const at = extra?.at || new Date().toISOString()
  if (entry.primaryRelPath) {
    const target = path.join(dir, ...entry.primaryRelPath.split('/'))
    const raw = fs.readFileSync(target, 'utf-8')
    const next = setFrontmatterFields(raw, {
      reviewStatus: status,
      reviewedAt: at,
      reviewReason: extra?.reason,
    })
    fs.writeFileSync(target, next, 'utf-8')
    const meta = readMeta(dir)
    // 状态以主 Markdown 为准，元数据里若残留旧的 reviewStatus 一并清掉
    if (meta && meta.reviewStatus) {
      delete meta.reviewStatus
      delete meta.reviewReason
      writeMeta(dir, meta)
    }
    return true
  }

  const meta = readMeta(dir) || {}
  writeMeta(dir, { ...meta, reviewStatus: status, reviewReason: extra?.reason, reviewedAt: at })
  return true
}

export function removeEntry(root: string, kind: AssetKind, name: string, ts: string): boolean {
  const norm = normalizeAssetName(name)
  if (!norm) return false
  const dir = entryDir(root, kind, norm, ts)
  if (!fs.existsSync(dir)) return false
  fs.rmSync(dir, { recursive: true, force: true })
  pruneEmptyParents(path.dirname(dir), reviewQueueRoot(root))
  return true
}

// 删掉空掉的 <kind>/<name>/（以及更深层级的空目录），但保留 reviewQueue 根与 <kind> 层
function pruneEmptyParents(startDir: string, stopDir: string): void {
  let current = path.resolve(startDir)
  const stop = path.resolve(stopDir)
  // 至少保留到 <kind> 层，避免把 kind 目录也删掉
  while (current.startsWith(stop + path.sep) && path.dirname(current) !== stop) {
    try {
      if (fs.readdirSync(current).length > 0) return
      fs.rmdirSync(current)
    } catch {
      return
    }
    current = path.dirname(current)
  }
}
