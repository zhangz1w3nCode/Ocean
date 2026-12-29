// 设置 → 索引 卡片的纯函数：general.json 的开关读写、IPC 状态整形、状态行/错误文案。
//
// 持久化：<项目>/.ocean/setting/general.json 的 assetIndex = { enabled }。
// 写入沿用语言设置同一套 read-merge-write（load-general-settings → save-general-settings），
// language / webServerEnabled / reference.* / 未知键一律保留。

export type AssetIndexState = 'idle' | 'building' | 'ready' | 'failed'

export interface AssetIndexStatus {
  enabled: boolean
  state: AssetIndexState
  processed: number
  total: number
  assetCount: number
  edgeCount: number
  builtAt: string | null
  sizeBytes: number
  errorCode: string | null
  errorDetail: string | null
}

export interface AssetIndexStatusResponse {
  success: boolean
  status?: AssetIndexStatus | null
  error?: string | null
}

export type AssetIndexTranslate = (key: string, options?: Record<string, unknown>) => string

/** preload/webApiShim 暴露的索引 API 子集（页面按这个形状取用，便于单测注入假实现）。 */
export interface AssetIndexApi {
  indexGetStatus?: () => Promise<AssetIndexStatusResponse>
  indexSetEnabled?: (enabled: boolean) => Promise<AssetIndexStatusResponse>
  indexRebuild?: () => Promise<AssetIndexStatusResponse>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

const toIsoOrNull = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value.trim()) return null
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? null : time.toISOString()
}

/** general.json → assetIndex.enabled；缺失/畸形按关闭处理。 */
export const readAssetIndexEnabled = (settings: unknown): boolean => {
  if (!isRecord(settings)) return false
  const section = settings.assetIndex
  if (!isRecord(section)) return false
  return section.enabled === true
}

/** read-merge-write 的纯函数部分：只覆盖 assetIndex.enabled。 */
export const mergeAssetIndexEnabled = (
  settings: unknown,
  enabled: boolean,
): Record<string, unknown> => {
  const base = isRecord(settings) ? settings : {}
  const section = isRecord(base.assetIndex) ? base.assetIndex : {}
  return {
    ...base,
    assetIndex: { ...section, enabled },
  }
}

/** IPC 返回的状态整形；形状不合法返回 null（页面显示不可用，不崩）。 */
export const parseAssetIndexStatus = (raw: unknown): AssetIndexStatus | null => {
  if (!isRecord(raw)) return null
  const state = raw.state
  if (state !== 'idle' && state !== 'building' && state !== 'ready' && state !== 'failed') return null
  return {
    enabled: raw.enabled === true,
    state,
    processed: toCount(raw.processed),
    total: toCount(raw.total),
    assetCount: toCount(raw.assetCount),
    edgeCount: toCount(raw.edgeCount),
    builtAt: toIsoOrNull(raw.builtAt),
    sizeBytes: toCount(raw.sizeBytes),
    errorCode: typeof raw.errorCode === 'string' && raw.errorCode ? raw.errorCode : null,
    errorDetail: typeof raw.errorDetail === 'string' && raw.errorDetail ? raw.errorDetail : null,
  }
}

/** yyyy-mm-dd hh:mm（本地时区）；EN 模式也不会出现中文。 */
export const formatIndexTimestamp = (iso: string | null): string | null => {
  if (!iso) return null
  const time = new Date(iso)
  if (Number.isNaN(time.getTime())) return null
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`
}

const formatCount = (value: number): string => value.toLocaleString('en-US')

export const assetIndexProgressPercent = (status: AssetIndexStatus | null): number => {
  if (!status || status.state !== 'building') return 0
  if (status.total <= 0) return 0
  const ratio = status.processed / status.total
  if (!Number.isFinite(ratio) || ratio <= 0) return 0
  return Math.min(100, Math.max(0, Math.round(ratio * 100)))
}

/** 失败摘要：已知错误码走 i18n，未知错误码退化到技术细节，两者都没有时用通用失败文案。 */
export const assetIndexErrorText = (t: AssetIndexTranslate, status: AssetIndexStatus): string => {
  const code = status.errorCode ?? 'unknown'
  const key = `index.error.${code}`
  const translated = t(key, { detail: status.errorDetail ?? '' })
  if (translated !== key) return translated
  if (status.errorDetail) return t('index.error.withDetail', { detail: status.errorDetail })
  return t('index.error.unknown')
}

/**
 * 状态行：未构建 / 构建中（已处理 X / Y）/ 已就绪（N 个资产 · 时间）/ 失败（摘要）。
 * 返回纯文本，页面用 data-testid 暴露给 E2E 断言。
 */
export const assetIndexStatusLine = (
  t: AssetIndexTranslate,
  status: AssetIndexStatus | null,
): string => {
  if (!status) return t('index.state.unavailable')
  if (status.state === 'building') {
    const detail = status.total > 0
      ? t('index.processed', { processed: formatCount(status.processed), total: formatCount(status.total) })
      : t('index.processedUnknown', { processed: formatCount(status.processed) })
    return `${t('index.state.building')} · ${detail}`
  }
  if (status.state === 'ready') {
    const time = formatIndexTimestamp(status.builtAt)
    const detail = time
      ? t('index.readyDetail', { count: formatCount(status.assetCount), time })
      : t('index.readyDetailNoTime', { count: formatCount(status.assetCount) })
    return `${t('index.state.ready')} · ${detail}`
  }
  if (status.state === 'failed') {
    return `${t('index.state.failed')} · ${assetIndexErrorText(t, status)}`
  }
  return t('index.state.idle')
}
