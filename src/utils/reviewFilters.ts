// 审核页的纯函数：类型筛选、状态筛选、搜索、时间展示。
// 不依赖 React / store，便于单测；store 与页面只做数据装配。
import type { AssetKind, ReviewCommitEntry, ReviewEntry } from '../types'
import i18n from '../i18n'

export type ReviewTypeFilter = 'all' | AssetKind
export type ReviewStatusFilter = 'pending' | 'rejected' | 'approved'

// 相对 review 命名空间的 key：只在 review 作用域的 t() 里解析（拼 review. 前缀会渲染原始 key）
export const REVIEW_KIND_LABELS: Record<AssetKind, string> = {
  nodes: 'kinds.nodes',
  resources: 'kinds.resources',
  agents: 'kinds.agents',
  knowledges: 'kinds.knowledges',
  skills: 'kinds.skills',
  workflows: 'kinds.workflows',
}

/** 审核资产类型显示名（按当前界面语言解析）。 */
export const reviewKindLabel = (kind: AssetKind): string => i18n.t(`review:kinds.${kind}`)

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
    .filter((e) => matchesQuery(query, e.name, e.reviewReason, reviewKindLabel(e.kind)))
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
    .filter((c) => matchesQuery(query, c.name, c.message, c.hash, reviewKindLabel(c.kind)))
    .sort(byDateDesc)
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前 / YYYY/MM/DD */
export function formatRelativeTime(input: string | number, now: number = Date.now()): string {
  const ts = typeof input === 'number' ? input : Date.parse(input)
  if (!Number.isFinite(ts)) return '-'
  const diff = now - ts
  if (diff < 0) return i18n.t('review:time.justNow')
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return i18n.t('review:time.justNow')
  if (diff < hour) return i18n.t('review:time.minutes', { count: Math.floor(diff / minute) })
  if (diff < day) return i18n.t('review:time.hours', { count: Math.floor(diff / hour) })
  if (diff < 30 * day) return i18n.t('review:time.days', { count: Math.floor(diff / day) })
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
