// 设置 → 索引 卡片的纯函数：index.json 状态整形、状态行/错误文案。
// 配置持久化由主进程 core/asset-index-config 负责；渲染层只经 IPC 读改写。

export type AssetIndexState = 'idle' | 'building' | 'ready' | 'failed'
export type AssetIndexSourceMode = 'remote-ref' | 'local-head' | 'worktree'

export interface AssetIndexAutoSyncConfig {
  enabled: boolean
  intervalMinutes: number
}

export interface AssetIndexLastSync {
  branch: string | null
  commit: string | null
  syncedAt: string | null
  mode: AssetIndexSourceMode | null
}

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
  warning: string | null
  sourceCommit: string | null
  sourceBranch: string | null
  sourceFetchedAt: string | null
  sourceMode: AssetIndexSourceMode | null
  dirtyWorktreeCount: number
  autoSync: AssetIndexAutoSyncConfig
  lastSync: AssetIndexLastSync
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
  indexSetAutoSync?: (enabled: boolean, intervalMinutes?: number) => Promise<AssetIndexStatusResponse>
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

/** IPC 返回的状态整形；形状不合法返回 null（页面显示不可用，不崩）。 */
export const parseAssetIndexStatus = (raw: unknown): AssetIndexStatus | null => {
  if (!isRecord(raw)) return null
  const state = raw.state
  if (state !== 'idle' && state !== 'building' && state !== 'ready' && state !== 'failed') return null
  const sourceMode = raw.sourceMode
  const autoSync = isRecord(raw.autoSync) ? raw.autoSync : {}
  const lastSync = isRecord(raw.lastSync) ? raw.lastSync : {}
  const lastMode = lastSync.mode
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
    warning: typeof raw.warning === 'string' && raw.warning ? raw.warning : null,
    sourceCommit: typeof raw.sourceCommit === 'string' && /^[0-9a-f]{40}$/i.test(raw.sourceCommit)
      ? raw.sourceCommit.toLowerCase()
      : null,
    sourceBranch: typeof raw.sourceBranch === 'string' && raw.sourceBranch ? raw.sourceBranch : null,
    sourceFetchedAt: toIsoOrNull(raw.sourceFetchedAt),
    sourceMode: sourceMode === 'remote-ref' || sourceMode === 'local-head' || sourceMode === 'worktree'
      ? sourceMode
      : null,
    dirtyWorktreeCount: toCount(raw.dirtyWorktreeCount),
    autoSync: {
      enabled: autoSync.enabled === true,
      intervalMinutes: typeof autoSync.intervalMinutes === 'number' && Number.isFinite(autoSync.intervalMinutes)
        ? Math.min(7 * 24 * 60, Math.max(1, Math.floor(autoSync.intervalMinutes)))
        : 15,
    },
    lastSync: {
      branch: typeof lastSync.branch === 'string' && lastSync.branch ? lastSync.branch : null,
      commit: typeof lastSync.commit === 'string' && /^[0-9a-f]{40}$/i.test(lastSync.commit)
        ? lastSync.commit.toLowerCase()
        : null,
      syncedAt: toIsoOrNull(lastSync.syncedAt),
      mode: lastMode === 'remote-ref' || lastMode === 'local-head' || lastMode === 'worktree' ? lastMode : null,
    },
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

export const shortIndexCommit = (commit: string | null): string | null =>
  commit ? commit.slice(0, 7) : null

/** 索引数据源说明：远端 commit / 本地 HEAD / 工作树三种回落都显式可见。 */
export const assetIndexSourceLine = (
  t: AssetIndexTranslate,
  status: AssetIndexStatus,
): string | null => {
  const commit = shortIndexCommit(status.lastSync.commit ?? status.sourceCommit)
  const branch = status.lastSync.branch ?? status.sourceBranch
  const mode = status.lastSync.mode ?? status.sourceMode
  if (mode === 'remote-ref' && commit) {
    const time = formatIndexTimestamp(status.lastSync.syncedAt ?? status.sourceFetchedAt)
    return time
      ? t('index.source.remote', { commit, branch: branch ?? '—', time })
      : t('index.source.remoteNoTime', { commit, branch: branch ?? '—' })
  }
  if (mode === 'local-head') {
    return commit
      ? t('index.source.localHead', { commit, branch: branch ?? '—' })
      : t('index.source.localHeadNoCommit')
  }
  if (mode === 'worktree') {
    return commit
      ? t('index.source.worktreeAt', { commit, branch: branch ?? '—' })
      : t('index.source.worktree')
  }
  return null
}

/** 远端索引下工作树的未提交项不会进入索引，必须显式提示。 */
export const assetIndexDirtyLine = (
  t: AssetIndexTranslate,
  status: AssetIndexStatus,
): string | null => {
  if ((status.lastSync.mode ?? status.sourceMode) === 'worktree') {
    return t('index.source.worktreeIncludesChanges')
  }
  if (status.dirtyWorktreeCount > 0 && (status.state === 'ready' || status.state === 'failed')) {
    return t('index.source.dirty', { count: formatCount(status.dirtyWorktreeCount) })
  }
  return null
}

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
    const line = `${t('index.state.building')} · ${detail}`
    const source = assetIndexSourceLine(t, status)
    return source ? `${line} · ${source}` : line
  }
  if (status.state === 'ready') {
    const time = formatIndexTimestamp(status.builtAt)
    const detail = time
      ? t('index.readyDetail', { count: formatCount(status.assetCount), time })
      : t('index.readyDetailNoTime', { count: formatCount(status.assetCount) })
    const line = `${t('index.state.ready')} · ${detail}`
    const source = assetIndexSourceLine(t, status)
    return source ? `${line} · ${source}` : line
  }
  if (status.state === 'failed') {
    const line = `${t('index.state.failed')} · ${assetIndexErrorText(t, status)}`
    const source = assetIndexSourceLine(t, status)
    return source ? `${line} · ${source}` : line
  }
  return t('index.state.idle')
}
