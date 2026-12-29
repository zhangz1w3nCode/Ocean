import * as fs from 'node:fs'
import {
  ASSET_INDEX_SCHEMA_VERSION,
  readAssetIndexFileState,
  resolveAssetIndexDbPath,
  type AssetIndexBuildProgress,
  type AssetIndexFileState,
  type AssetIndexSourceMode,
} from './asset-index'
import {
  buildAssetIndexFromSource,
  readAssetIndexWorktreeState,
  type AssetIndexSourceBuildResult,
} from './asset-index-source'
import {
  isAssetIndexAutoSyncDue,
  readAssetIndexConfig,
  updateAssetIndexConfig,
  withFileLock,
  type AssetIndexConfig,
  type AssetIndexLastSync,
} from './asset-index-config'

export interface SyncAssetIndexOptions {
  root: string
  userDataDir: string
  onProgress?: (progress: AssetIndexBuildProgress) => void
  now?: () => Date
}

export interface SyncAssetIndexResult extends AssetIndexSourceBuildResult {
  config: AssetIndexConfig
  warning: string | null
}

export interface AssetIndexInspection {
  enabled: boolean
  state: 'idle' | 'ready' | 'failed'
  assetCount: number
  edgeCount: number
  builtAt: string | null
  sizeBytes: number
  errorCode: string | null
  errorDetail: string | null
  sourceCommit: string | null
  sourceBranch: string | null
  sourceFetchedAt: string | null
  sourceMode: AssetIndexSourceMode | null
  dirtyWorktreeCount: number
  autoSync: AssetIndexConfig['autoSync']
  lastSync: AssetIndexLastSync
  dbPath: string
}

export interface PrepareAssetIndexQueryOptions extends SyncAssetIndexOptions {
  noSync?: boolean
}

export interface PrepareAssetIndexQueryResult {
  config: AssetIndexConfig
  inspection: AssetIndexInspection
  synced: boolean
  stale: boolean
  warning: string | null
  indexAvailable: boolean
}

const syncWarning = (result: AssetIndexSourceBuildResult): string | null => {
  if (result.source.fetchError) {
    return `远端同步失败，已回落 ${result.source.mode}: ${result.source.fetchError}`
  }
  if (result.source.mode === 'worktree') return 'Git 仓库不可用，索引已回落工作树'
  return null
}

/**
 * 桌面 worker 与 CLI 共用的手动/自动同步入口。
 * 构建锁跨进程串行化：同一项目不会同时写 index.sqlite；后到者会在同一 commit 上幂等跳过。
 */
export function syncAssetIndex(options: SyncAssetIndexOptions): SyncAssetIndexResult {
  const dbPath = resolveAssetIndexDbPath(options.userDataDir, options.root)
  return withFileLock(`${dbPath}.sync.lock`, () => {
    const config = readAssetIndexConfig(options.root)
    if (!config.enabled) {
      const error = new Error('索引已关闭') as Error & { code?: string }
      error.code = 'disabled'
      throw error
    }
    const result = buildAssetIndexFromSource({
      root: options.root,
      dbPath,
      onProgress: options.onProgress,
    })
    if (result.fetchFailed) {
      const error = new Error(`同步失败，已保留现有索引: ${result.source.fetchError ?? result.source.mode}`) as Error & { code?: string }
      error.code = 'sync-failed'
      throw error
    }
    const syncedAt = (options.now?.() ?? new Date()).toISOString()
    const next = updateAssetIndexConfig(options.root, {
      lastSync: {
        branch: result.source.branch,
        commit: result.source.commit,
        syncedAt,
        mode: result.source.mode,
      },
    })
    return { ...result, config: next, warning: syncWarning(result) }
  }, { timeoutMs: 10 * 60_000, staleMs: 30 * 60_000 })
}

/** CLI status 与桌面状态卡共用的磁盘事实；不做构建，不隐藏 fallback/failed。 */
export function inspectAssetIndex(root: string, userDataDir: string): AssetIndexInspection {
  const config = readAssetIndexConfig(root)
  const dbPath = resolveAssetIndexDbPath(userDataDir, root)
  let fileState: AssetIndexFileState | null = null
  let errorCode: string | null = null
  let errorDetail: string | null = null
  try {
    fileState = readAssetIndexFileState(dbPath)
    if (fileState && fileState.schemaVersion !== ASSET_INDEX_SCHEMA_VERSION) {
      errorCode = 'schema-mismatch'
      errorDetail = `expected ${ASSET_INDEX_SCHEMA_VERSION}, got ${fileState.schemaVersion}`
    }
  } catch (error: any) {
    errorCode = 'corrupt'
    errorDetail = error?.message ? String(error.message) : String(error)
  }
  let dirtyWorktreeCount = 0
  try {
    dirtyWorktreeCount = readAssetIndexWorktreeState(root).dirtyCount
  } catch {
    // 工作树状态只用于提示，不影响索引状态读取
  }
  const state = errorCode === 'corrupt' || errorCode === 'schema-mismatch'
    ? 'failed'
    : fileState
      ? 'ready'
      : 'idle'
  return {
    enabled: config.enabled,
    state,
    assetCount: fileState?.assetCount ?? 0,
    edgeCount: fileState?.edgeCount ?? 0,
    builtAt: fileState ? new Date(fileState.builtAtMs).toISOString() : null,
    sizeBytes: fileState?.sizeBytes ?? 0,
    errorCode,
    errorDetail,
    sourceCommit: fileState?.sourceCommit ?? null,
    sourceBranch: fileState?.sourceBranch ?? null,
    sourceFetchedAt: fileState?.sourceFetchedAt ?? null,
    sourceMode: fileState?.sourceMode ?? null,
    dirtyWorktreeCount,
    autoSync: config.autoSync,
    lastSync: config.lastSync,
    dbPath,
  }
}

/**
 * search/status 前的 CLI 自动同步检查。
 * 失败只标记 stale 并保留旧索引可查，不在查询路径上抛错；关闭索引时由调用方回落直读。
 */
export function prepareAssetIndexQuery(
  options: PrepareAssetIndexQueryOptions,
): PrepareAssetIndexQueryResult {
  let config = readAssetIndexConfig(options.root)
  let synced = false
  let warning: string | null = null
  const before = inspectAssetIndex(options.root, options.userDataDir)
  const due = isAssetIndexAutoSyncDue(config, options.now?.() ?? new Date())
  const shouldSync = config.enabled && !options.noSync && (due || !fs.existsSync(before.dbPath))
  if (shouldSync) {
    try {
      const result = syncAssetIndex(options)
      config = result.config
      warning = result.warning
      synced = true
    } catch (error: any) {
      warning = `自动同步失败，继续使用现有索引: ${error?.message ?? String(error)}`
    }
  }
  const inspection = inspectAssetIndex(options.root, options.userDataDir)
  // 到期后即使本次构建成功，只要发生 fetch/远端解析失败并回落到本地源，
  // 查询结果仍然 stale；不能因为“重建了一份本地索引”就把风险吞掉。
  const stale = config.enabled && config.autoSync.enabled && due && warning !== null
  if (warning) process.stderr.write(`提示: ${warning}\n`)
  return {
    config,
    inspection,
    synced,
    stale,
    warning,
    indexAvailable: config.enabled && inspection.state === 'ready',
  }
}
