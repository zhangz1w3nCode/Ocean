// 引用索引卡片的状态与持久化工具。
//
// 持久化位置：<项目>/.ocean/setting/general.json 的 reference.index = { lastRunAt, counts }。
// 写入必须 read-merge-write：language / webServerEnabled / reference.graphDepth 等未知键
// 一律原样保留（与语言设置同一套 load-general-settings → save-general-settings 读写方式）。
import type { ReferenceInitCounts } from '../types'

export interface ReferenceIndexCounts extends ReferenceInitCounts {}

export interface ReferenceIndexSetting {
  // ISO 时间戳；解析失败的历史值按「从未运行」处理
  lastRunAt: string
  counts: ReferenceIndexCounts
}

export type ReferenceIndexMetricKey = keyof ReferenceInitCounts

export interface ReferenceIndexMetric {
  key: ReferenceIndexMetricKey
  value: number
}

// 四指标顺序固定：已一致 / 新增待审 / 已在队列 / 失败（与 owner 选定的卡片一致）
export const REFERENCE_INDEX_METRIC_ORDER: readonly ReferenceIndexMetricKey[] = [
  'upToDate',
  'queued',
  'pendingExists',
  'failed',
]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

const toIsoString = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value.trim()) return null
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? null : time.toISOString()
}

/**
 * 从 general.json 里取出 reference.index；缺失/畸形一律返回 null（卡片显示「从未运行」），
 * 不抛错、不修补文件。
 */
export const parseReferenceIndexSetting = (settings: unknown): ReferenceIndexSetting | null => {
  if (!isRecord(settings)) return null
  const reference = settings.reference
  if (!isRecord(reference)) return null
  const index = reference.index
  if (!isRecord(index)) return null
  const lastRunAt = toIsoString(index.lastRunAt)
  if (!lastRunAt) return null
  const counts = isRecord(index.counts) ? index.counts : {}
  return {
    lastRunAt,
    counts: {
      upToDate: toCount(counts.upToDate),
      queued: toCount(counts.queued),
      pendingExists: toCount(counts.pendingExists),
      failed: toCount(counts.failed),
    },
  }
}

/**
 * read-merge-write 的纯函数部分：只覆盖 reference.index，其余键（含 reference 下的
 * graphDepth 等兄弟键）全部保留。reference 不是对象时没有可合并的旧值，整体替换为新对象。
 */
export const mergeReferenceIndexSetting = (
  settings: unknown,
  index: ReferenceIndexSetting,
): Record<string, unknown> => {
  const base = isRecord(settings) ? settings : {}
  const reference = isRecord(base.reference) ? base.reference : {}
  return {
    ...base,
    reference: {
      ...reference,
      index: {
        lastRunAt: index.lastRunAt,
        counts: {
          upToDate: index.counts.upToDate,
          queued: index.counts.queued,
          pendingExists: index.counts.pendingExists,
          failed: index.counts.failed,
        },
      },
    },
  }
}

// counts → 四个指标格（顺序固定，值统一为非负整数）
export const referenceIndexMetrics = (counts: ReferenceInitCounts): ReferenceIndexMetric[] =>
  REFERENCE_INDEX_METRIC_ORDER.map((key) => ({ key, value: toCount(counts[key]) }))

// yyyy-mm-dd hh:mm（本地时区）。只用于「上次运行」，不依赖语言，EN 模式不会有中文。
export const formatLastRunAt = (iso: string): string | null => {
  const time = new Date(iso)
  if (Number.isNaN(time.getTime())) return null
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`
}
