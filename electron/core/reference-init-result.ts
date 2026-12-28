/**
 * reference init 报告 → 桌面端 IPC 返回值的唯一映射点。
 *
 * launch.cjs 的 handler 只做「调 core + 转调本模块」，把结果形状的裁剪（去掉 schemaVersion /
 * notManaged 等 CLI 专用字段）与防御性兜底集中在这里，单测可直接覆盖，不用起 Electron。
 *
 * 约定（与 preload / src/types / webApiShim / electron/server/http 的白名单一致）：
 *   { success: boolean, data: { total, counts, results }, error?: string }
 * - 入口级失败（未托管 / 仓库不可用 / 抛异常）也返回同一形状，data 为空账本 + error 文案，
 *   页面据此渲染「失败」而不是拿 undefined 崩掉。
 */
import type {
  ReferenceInitCounts,
  ReferenceInitReport,
  ReferenceInitResultItem,
} from './reference-init'

export interface ReferenceInitIpcData {
  total: number
  counts: ReferenceInitCounts
  results: ReferenceInitResultItem[]
}

export interface ReferenceInitIpcResult {
  success: boolean
  data: ReferenceInitIpcData
  error?: string
}

export const emptyReferenceInitCounts = (): ReferenceInitCounts => ({
  upToDate: 0,
  queued: 0,
  pendingExists: 0,
  failed: 0,
})

const emptyData = (): ReferenceInitIpcData => ({
  total: 0,
  counts: emptyReferenceInitCounts(),
  results: [],
})

const nonNegativeInt = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

// counts 理论上由 core 保证，但 IPC 边界按「不可信输入」处理：缺键补 0、负数/NaN 归 0，
// 保证页面四个指标永远是数字，不用到处做可选链。
const normalizeCounts = (counts: ReferenceInitCounts | undefined): ReferenceInitCounts => ({
  upToDate: nonNegativeInt(counts?.upToDate),
  queued: nonNegativeInt(counts?.queued),
  pendingExists: nonNegativeInt(counts?.pendingExists),
  failed: nonNegativeInt(counts?.failed),
})

export const toReferenceInitIpcResult = (report: ReferenceInitReport): ReferenceInitIpcResult => {
  const results = Array.isArray(report.results) ? report.results : []
  const out: ReferenceInitIpcResult = {
    success: !!report.success,
    data: {
      total: nonNegativeInt(report.total),
      counts: normalizeCounts(report.counts),
      results,
    },
  }
  if (!report.success) out.error = report.error || 'reference init 失败'
  return out
}

export const referenceInitFailure = (error: string): ReferenceInitIpcResult => ({
  success: false,
  data: emptyData(),
  error,
})
