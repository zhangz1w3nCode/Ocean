// 引用索引的「一次运行」流程（不含 React）：调 reference-init IPC、把结果映射成卡片状态，
// 并在成功后 read-merge-write 持久化 { lastRunAt, counts }。页面只负责 running/最终态渲染，
// 流程本身可在单测里用假 API 覆盖成功 / 部分失败 / 入口失败 / 抛异常 / 保存失败。
import type { ReferenceInitCounts, ReferenceInitResult } from '../types'
import { mergeReferenceIndexSetting, type ReferenceIndexSetting } from './referenceIndex'
import {
  getReferenceIndexCopy,
  referenceIndexErrorText,
  summarizeReferenceInitError,
  type AppLanguage,
} from './referenceIndexCopy'

export const ZERO_REFERENCE_INIT_COUNTS: ReferenceInitCounts = {
  upToDate: 0,
  queued: 0,
  pendingExists: 0,
  failed: 0,
}

export interface ReferenceInitApi {
  referenceInit?: () => Promise<ReferenceInitResult>
  loadGeneralSettings?: () => Promise<{ success: boolean; settings?: Record<string, unknown> | null; error?: string }>
  saveGeneralSettings?: (settings: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>
}

export interface ReferenceInitOutcome {
  // done：全部一致或全部入队；failed：入口失败或存在单项失败
  status: 'done' | 'failed'
  counts: ReferenceInitCounts
  // null 表示本次没有可落盘的时间（失败不覆盖上一次成功记录）
  lastRunAt: string | null
  errorSummary: string | null
  // 本次是否真的写入了 general.json（保存失败不影响卡片展示）
  persisted: boolean
}

const normalizeCounts = (counts: ReferenceInitCounts | undefined): ReferenceInitCounts => ({
  upToDate: counts?.upToDate ?? 0,
  queued: counts?.queued ?? 0,
  pendingExists: counts?.pendingExists ?? 0,
  failed: counts?.failed ?? 0,
})

const failedOutcome = (language: AppLanguage, raw: string | null): ReferenceInitOutcome => ({
  status: 'failed',
  counts: { ...ZERO_REFERENCE_INIT_COUNTS },
  lastRunAt: null,
  errorSummary: summarizeReferenceInitError(raw, language),
  persisted: false,
})

/**
 * read-merge-write 写 general.json：只覆盖 reference.index，未知键（language /
 * webServerEnabled / reference.graphDepth 等）原样保留。任何失败都返回 false，不抛出。
 */
export const persistReferenceIndex = async (
  api: ReferenceInitApi | undefined,
  index: ReferenceIndexSetting,
): Promise<boolean> => {
  if (!api?.loadGeneralSettings || !api?.saveGeneralSettings) return false
  try {
    const current = await api.loadGeneralSettings()
    const merged = mergeReferenceIndexSetting(current?.success ? current.settings : {}, index)
    const saved = await api.saveGeneralSettings(merged)
    return !!saved?.success
  } catch {
    return false
  }
}

export const executeReferenceInit = async (
  api: ReferenceInitApi | undefined,
  language: AppLanguage,
  nowIso: string = new Date().toISOString(),
): Promise<ReferenceInitOutcome> => {
  if (!api?.referenceInit) {
    return { ...failedOutcome(language, null), errorSummary: getReferenceIndexCopy(language).error.unavailable }
  }

  let result: ReferenceInitResult
  try {
    result = await api.referenceInit()
  } catch (error) {
    return failedOutcome(language, String(error))
  }

  if (!result?.success || !result.data) {
    return failedOutcome(language, result?.error ?? null)
  }

  const counts = normalizeCounts(result.data.counts)
  const persisted = await persistReferenceIndex(api, { lastRunAt: nowIso, counts })
  if (counts.failed > 0) {
    const firstFailure = (result.data.results ?? []).find((item) => item.action === 'failed')
    // EN 模式不渲染 core 的中文 reason，只给英文计数摘要
    const summary = language === 'en-US'
      ? referenceIndexErrorText(language, 'itemsFailed', counts.failed)
      : firstFailure?.reason ?? referenceIndexErrorText(language, 'itemsFailed', counts.failed)
    return { status: 'failed', counts, lastRunAt: nowIso, errorSummary: summary, persisted }
  }
  return { status: 'done', counts, lastRunAt: nowIso, errorSummary: null, persisted }
}
