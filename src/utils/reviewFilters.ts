// 审核页的纯函数：类型筛选、状态筛选、搜索、待审角标索引、时间展示。
// 不依赖 React / store，便于单测；store 与页面只做数据装配。
import type { AssetKind, ReviewCommitEntry, ReviewEntry } from '../types'

export type ReviewTypeFilter = 'all' | AssetKind
export type ReviewStatusFilter = 'pending' | 'rejected' | 'approved'

export const REVIEW_KIND_LABELS: Record<AssetKind, string> = {
  nodes: '节点',
  resources: '资源',
  agents: '智能体',
  knowledges: '知识',
  skills: '技能',
  workflows: '工作流',
}

/** 资产唯一键：kind/name（name 可能含子目录，如 entities/foo） */
export const reviewEntryKey = (kind: AssetKind, name: string): string => `${kind}/${name}`

/** 待审索引：{ 'nodes/巡检': 2 }，供资产列表角标使用 */
export function buildPendingIndex(entries: ReviewEntry[]): Record<string, number> {
  const index: Record<string, number> = {}
  for (const entry of entries) {
    const key = reviewEntryKey(entry.kind, entry.name)
    index[key] = (index[key] || 0) + 1
  }
  return index
}

export function pendingCountOf(index: Record<string, number>, kind: AssetKind, name: string): number {
  return index[reviewEntryKey(kind, name)] || 0
}

/** 关键字匹配：任意字段包含即命中，大小写不敏感，空查询恒为 true */
export function matchesQuery(query: string, ...fields: Array<string | null | undefined>): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return fields.some((field) => (field || '').toLowerCase().includes(q))
}

const byTimestampAsc = (a: ReviewEntry, b: ReviewEntry): number =>
  Number(a.timestamp) - Number(b.timestamp) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)

const byDateDesc = (a: ReviewCommitEntry, b: ReviewCommitEntry): number =>
  (b.date || '').localeCompare(a.date || '')

function matchType(kind: AssetKind, type: ReviewTypeFilter): boolean {
  return type === 'all' || kind === type
}

/** 待审 / 已拒绝：类型 + 搜索筛选，按时间戳升序（先入先审，D5） */
export function filterReviewEntries(
  entries: ReviewEntry[],
  opts: { type?: ReviewTypeFilter; query?: string } = {},
): ReviewEntry[] {
  const type = opts.type || 'all'
  const query = opts.query || ''
  return entries
    .filter((e) => matchType(e.kind, type))
    .filter((e) => matchesQuery(query, e.name, e.reviewReason, REVIEW_KIND_LABELS[e.kind]))
    .sort(byTimestampAsc)
}

/** 已通过：类型 + 搜索筛选，按 commit 时间倒序 */
export function filterApprovedCommits(
  commits: ReviewCommitEntry[],
  opts: { type?: ReviewTypeFilter; query?: string } = {},
): ReviewCommitEntry[] {
  const type = opts.type || 'all'
  const query = opts.query || ''
  return commits
    .filter((c) => matchType(c.kind, type))
    .filter((c) => matchesQuery(query, c.name, c.message, c.hash, REVIEW_KIND_LABELS[c.kind]))
    .sort(byDateDesc)
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前 / YYYY/MM/DD */
export function formatRelativeTime(input: string | number, now: number = Date.now()): string {
  const ts = typeof input === 'number' ? input : Date.parse(input)
  if (!Number.isFinite(ts)) return '-'
  const diff = now - ts
  if (diff < 0) return '刚刚'
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`
  const d = new Date(ts)
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
}

/** 拒绝原因校验：空与纯空白都不接受 */
export function isValidRejectReason(reason: string | null | undefined): boolean {
  return !!reason && reason.trim().length > 0
}

/** 变更文件数（审核卡展示用） */
export function entryFileCount(entry: ReviewEntry): number {
  return entry.files.length
}