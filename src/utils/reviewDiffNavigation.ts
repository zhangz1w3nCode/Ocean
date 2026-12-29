import type { ReviewFileDiff, ReviewFileStatus } from '../types'

// 连续 diff 的性能护栏：超过任一阈值就退回单文件 diff + 左栏。
// 阈值是产品行为的一部分，单测直接覆盖边界（20 个 / 2 MiB 仍允许，再多就退回）。
export const CONTINUOUS_DIFF_MAX_FILES = 20
export const CONTINUOUS_DIFF_MAX_TEXT_BYTES = 2 * 1024 * 1024

export const REVIEW_FILE_VIEW_MODE_KEY = 'ocean.reviewDetail.fileViewMode'
export const REVIEW_SIDEBAR_WIDTH_KEY = 'ocean.reviewDetail.sidebarWidth'
export const REVIEW_SIDEBAR_DEFAULT_WIDTH = 220
export const REVIEW_SIDEBAR_MIN_WIDTH = 160
export const REVIEW_SIDEBAR_MAX_WIDTH = 420
export const REVIEW_DRAWER_MAX_WIDTH = 270
export type ReviewFileViewMode = 'tree' | 'list'

export function clampReviewSidebarWidth(value: unknown): number {
  const width = Number(value)
  if (!Number.isFinite(width)) return REVIEW_SIDEBAR_DEFAULT_WIDTH
  return Math.min(REVIEW_SIDEBAR_MAX_WIDTH, Math.max(REVIEW_SIDEBAR_MIN_WIDTH, Math.round(width)))
}

export function reviewDrawerWidth(sidebarWidth: number): number {
  return Math.min(REVIEW_DRAWER_MAX_WIDTH, clampReviewSidebarWidth(sidebarWidth))
}

export type ReviewFileStatusOrBinary = ReviewFileStatus | 'binary'

export interface ReviewFileStatusBadge {
  code: 'A' | 'M' | 'D' | 'R' | 'U' | 'B'
  status: ReviewFileStatusOrBinary
  className: string
}

export interface ReviewListRow {
  kind: 'file'
  path: string
  name: string
  depth: number
  file: ReviewFileDiff
}

export interface ReviewDirectoryRow {
  kind: 'directory'
  path: string
  name: string
  depth: number
  fileCount: number
  adds: number
  dels: number
}

export interface ReviewTreeRow extends ReviewDirectoryRow {
  collapsed: boolean
}

export type ReviewNavRow = ReviewListRow | ReviewTreeRow

export interface ContinuousDiffGuard {
  allowed: boolean
  reason?: 'files' | 'text'
  fileCount: number
  textBytes: number
}

export function reviewFileStatus(file: ReviewFileDiff): ReviewFileStatus {
  if (file.status) return file.status
  // 旧 IPC 数据兼容：新字段缺失时做保守推断，不把未知状态硬说成 modified。
  if (file.binary) return 'modified'
  if (file.liveContent === null) return 'added'
  return file.liveContent === file.snapshotContent ? 'unchanged' : 'modified'
}

export function reviewFileStatusBadge(file: ReviewFileDiff): ReviewFileStatusBadge {
  if (file.binary) {
    return { code: 'B', status: 'binary', className: 'bg-slate-100 text-slate-600' }
  }
  const status = reviewFileStatus(file)
  switch (status) {
    case 'added':
      return { code: 'A', status, className: 'bg-emerald-50 text-emerald-700' }
    case 'deleted':
      return { code: 'D', status, className: 'bg-red-50 text-red-700' }
    case 'renamed':
      return { code: 'R', status, className: 'bg-violet-50 text-violet-700' }
    case 'unchanged':
      return { code: 'U', status, className: 'bg-gray-100 text-gray-600' }
    case 'modified':
    default:
      return { code: 'M', status: 'modified', className: 'bg-amber-50 text-amber-700' }
  }
}

/** UTF-8 字节数（不分配临时编码缓冲区；阈值判断会被文件数 × 内容大小放大）。 */
export function utf8ByteLength(value: string): number {
  let bytes = 0
  for (const char of String(value ?? '')) {
    const code = char.codePointAt(0) ?? 0
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4
  }
  return bytes
}

export function reviewDetailTextBytes(files: readonly ReviewFileDiff[]): number {
  return files.reduce(
    (total, file) =>
      total + utf8ByteLength(file.liveContent ?? '') + utf8ByteLength(file.snapshotContent ?? ''),
    0,
  )
}

export function getContinuousDiffGuard(files: readonly ReviewFileDiff[]): ContinuousDiffGuard {
  const textBytes = reviewDetailTextBytes(files)
  const fileCount = files.length
  if (fileCount > CONTINUOUS_DIFF_MAX_FILES) {
    return { allowed: false, reason: 'files', fileCount, textBytes }
  }
  if (textBytes > CONTINUOUS_DIFF_MAX_TEXT_BYTES) {
    return { allowed: false, reason: 'text', fileCount, textBytes }
  }
  return { allowed: true, fileCount, textBytes }
}

const comparePath = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true })

/** List 模式：文件集合与 Tree 相同，只显示完整路径，不插目录节点。 */
export function buildReviewFileListRows(files: readonly ReviewFileDiff[]): ReviewListRow[] {
  return [...files]
    .sort((a, b) => comparePath(a.path, b.path))
    .map((file) => ({ kind: 'file' as const, path: file.path, name: file.path, depth: 0, file }))
}

interface DirectoryNode {
  name: string
  path: string
  directories: Map<string, DirectoryNode>
  files: ReviewFileDiff[]
  fileCount: number
  adds: number
  dels: number
}

function emptyDirectory(name: string, path: string): DirectoryNode {
  return { name, path, directories: new Map(), files: [], fileCount: 0, adds: 0, dels: 0 }
}

/**
 * Tree 模式：目录先于文件，节点显示 basename（完整路径由 title 暴露）。
 * collapsed 只影响展开；目录聚合值始终按完整子树计算，折叠后数字不会变。
 */
export function buildReviewFileTreeRows(
  files: readonly ReviewFileDiff[],
  collapsed: ReadonlySet<string> = new Set(),
): ReviewNavRow[] {
  const root = emptyDirectory('', '')
  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean)
    let current = root
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i]
      const childPath = current.path ? `${current.path}/${name}` : name
      let child = current.directories.get(name)
      if (!child) {
        child = emptyDirectory(name, childPath)
        current.directories.set(name, child)
      }
      current = child
    }
    current.files.push(file)
  }

  const aggregate = (dir: DirectoryNode): void => {
    dir.fileCount = dir.files.length
    dir.adds = dir.files.reduce((sum, file) => sum + (file.adds || 0), 0)
    dir.dels = dir.files.reduce((sum, file) => sum + (file.dels || 0), 0)
    for (const child of dir.directories.values()) {
      aggregate(child)
      dir.fileCount += child.fileCount
      dir.adds += child.adds
      dir.dels += child.dels
    }
  }
  aggregate(root)

  const rows: ReviewNavRow[] = []
  const visit = (dir: DirectoryNode, depth: number): void => {
    const directories = [...dir.directories.values()].sort((a, b) => comparePath(a.name, b.name))
    for (const child of directories) {
      const isCollapsed = collapsed.has(child.path)
      rows.push({
        kind: 'directory',
        path: child.path,
        name: child.name,
        depth,
        fileCount: child.fileCount,
        adds: child.adds,
        dels: child.dels,
        collapsed: isCollapsed,
      })
      if (!isCollapsed) visit(child, depth + 1)
    }
    const sortedFiles = [...dir.files].sort((a, b) => comparePath(a.path, b.path))
    for (const file of sortedFiles) {
      rows.push({
        kind: 'file',
        path: file.path,
        name: file.path.split('/').pop() || file.path,
        depth,
        file,
      })
    }
  }
  visit(root, 0)
  return rows
}

export function readReviewFileViewMode(): ReviewFileViewMode {
  try {
    return globalThis.localStorage?.getItem(REVIEW_FILE_VIEW_MODE_KEY) === 'list' ? 'list' : 'tree'
  } catch {
    return 'tree'
  }
}

export function persistReviewFileViewMode(mode: ReviewFileViewMode): void {
  try {
    globalThis.localStorage?.setItem(REVIEW_FILE_VIEW_MODE_KEY, mode)
  } catch {
    // localStorage 不可用（SSR / 隐私模式）时退化为当前会话内存状态，不影响审核。
  }
}

export function readReviewSidebarWidth(): number {
  try {
    const raw = globalThis.localStorage?.getItem(REVIEW_SIDEBAR_WIDTH_KEY)
    return raw === null || raw === undefined || raw === ''
      ? REVIEW_SIDEBAR_DEFAULT_WIDTH
      : clampReviewSidebarWidth(raw)
  } catch {
    return REVIEW_SIDEBAR_DEFAULT_WIDTH
  }
}

export function persistReviewSidebarWidth(width: number): number {
  const normalized = clampReviewSidebarWidth(width)
  try {
    globalThis.localStorage?.setItem(REVIEW_SIDEBAR_WIDTH_KEY, String(normalized))
  } catch {
    // localStorage 不可用时只保留当前会话状态。
  }
  return normalized
}
