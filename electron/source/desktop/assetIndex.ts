import * as path from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  ASSET_INDEX_SCHEMA_VERSION,
  readAssetIndexFileState,
  resolveAssetIndexDbPath,
  type AssetIndexBuildProgress,
  type AssetIndexBuildResult,
  type AssetIndexFileState,
  type AssetIndexSourceMode,
} from '../../core/asset-index'
import {
  buildAssetIndexFromSource,
  readAssetIndexWorktreeState,
  type AssetIndexWorktreeState,
} from '../../core/asset-index-source'
import {
  isAssetIndexAutoSyncDue,
  readAssetIndexConfig,
  updateAssetIndexConfig,
  type AssetIndexAutoSyncConfig,
  type AssetIndexConfig,
  type AssetIndexLastSync,
} from '../../core/asset-index-config'
import type { SyncAssetIndexResult } from '../../core/asset-index-sync'

/**
 * 主进程资产索引管理器：状态机、index.json 配置、worker 构建调度与自动同步。
 *
 * - index.json 是唯一开关/同步事实源；general.json 的 legacy enabled 只在首次读取时迁移；
 * - 构建与最后一次成功同步都走 syncAssetIndex（与 CLI 同一 core、同一跨进程锁）；
 * - 自动同步每 5 秒检查一次配置/到期时间，应用在前台或后台都由主进程定时器驱动；
 * - 同一时刻只允许一个 worker；自动同步失败后至少等到下一个 interval 才重试，不做紧凑重试。
 */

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
  warning: string | null
  sourceCommit: string | null
  sourceBranch: string | null
  sourceFetchedAt: string | null
  sourceMode: AssetIndexSourceMode | null
  dirtyWorktreeCount: number
  autoSync: AssetIndexAutoSyncConfig
  lastSync: AssetIndexLastSync
}

export interface AssetIndexBuildRequest {
  root: string
  dbPath: string
  userDataDir: string
  onProgress: (progress: AssetIndexBuildProgress) => void
}

export type AssetIndexBuildRunner = (request: AssetIndexBuildRequest) => Promise<SyncAssetIndexResult>

export interface AssetIndexManagerDeps {
  getProjectRoot: () => string | null
  getUserDataDir: () => string
  readConfig?: (root: string) => AssetIndexConfig
  updateConfig?: typeof updateAssetIndexConfig
  runBuild: AssetIndexBuildRunner
  readFileState?: (dbPath: string) => AssetIndexFileState | null
  readWorktreeState?: (root: string) => AssetIndexWorktreeState
  now?: () => Date
  scheduleIntervalMs?: number
}

export interface AssetIndexManager {
  getStatus: () => AssetIndexStatus
  /** 查询路径缺索引/schema 不符时调用；只调度 worker，不读工作树、不等待构建完成。 */
  startBackgroundRebuild: () => void
  setEnabled: (enabled: boolean) => AssetIndexStatus
  setAutoSync: (enabled: boolean, intervalMinutes?: number) => AssetIndexStatus
  rebuild: () => AssetIndexStatus
  isBuilding: () => boolean
  dispose: () => void
}

const IDLE_STATUS: AssetIndexStatus = {
  enabled: false,
  state: 'idle',
  processed: 0,
  total: 0,
  assetCount: 0,
  edgeCount: 0,
  builtAt: null,
  sizeBytes: 0,
  errorCode: null,
  errorDetail: null,
  warning: null,
  sourceCommit: null,
  sourceBranch: null,
  sourceFetchedAt: null,
  sourceMode: null,
  dirtyWorktreeCount: 0,
  autoSync: { enabled: false, intervalMinutes: 15 },
  lastSync: { branch: null, commit: null, syncedAt: null, mode: null },
}

export function createAssetIndexManager(deps: AssetIndexManagerDeps): AssetIndexManager {
  const readConfig = deps.readConfig ?? readAssetIndexConfig
  const updateConfig = deps.updateConfig ?? updateAssetIndexConfig
  const readFileState = deps.readFileState ?? readAssetIndexFileState
  const readWorktreeState = deps.readWorktreeState ?? readAssetIndexWorktreeState
  const now = deps.now ?? (() => new Date())
  let building: { reason: 'initial' | 'manual' | 'auto'; processed: number; total: number } | null = null
  let lastError: { code: string; detail: string | null } | null = null
  let lastWarning: string | null = null
  let generation = 0
  let autoRetryAt = 0

  const statusOf = (config: AssetIndexConfig): AssetIndexStatus => {
    const root = deps.getProjectRoot()
    if (!root) return { ...IDLE_STATUS, enabled: config.enabled, autoSync: config.autoSync, lastSync: config.lastSync, errorCode: 'no-project' }
    const dbPath = resolveAssetIndexDbPath(deps.getUserDataDir(), root)
    let fileState: AssetIndexFileState | null = null
    let corrupt = false
    try {
      fileState = readFileState(dbPath)
    } catch {
      corrupt = true
    }
    let worktreeState: AssetIndexWorktreeState
    try {
      worktreeState = readWorktreeState(root)
    } catch {
      worktreeState = {
        repositoryAvailable: false,
        branch: null,
        commit: null,
        dirtyCount: 0,
        error: 'worktree status unavailable',
      }
    }
    const common = {
      enabled: config.enabled,
      autoSync: config.autoSync,
      lastSync: config.lastSync,
      warning: lastWarning,
    }
    const sourceFields = (source: AssetIndexFileState | null) => ({
      sourceCommit: source?.sourceCommit ?? null,
      sourceBranch: source?.sourceBranch ?? null,
      sourceFetchedAt: source?.sourceFetchedAt ?? null,
      sourceMode: source?.sourceMode ?? null,
      dirtyWorktreeCount: worktreeState.dirtyCount,
    })
    if (fileState && fileState.schemaVersion !== ASSET_INDEX_SCHEMA_VERSION) fileState = null
    if (building) {
      return {
        ...IDLE_STATUS,
        ...common,
        state: 'building',
        processed: building.processed,
        total: building.total,
        ...sourceFields(fileState),
      }
    }
    if (corrupt) {
      return {
        ...IDLE_STATUS,
        ...common,
        state: 'failed',
        errorCode: 'corrupt',
        ...sourceFields(null),
      }
    }
    if (lastError) {
      return {
        ...IDLE_STATUS,
        ...common,
        state: 'failed',
        assetCount: fileState?.assetCount ?? 0,
        edgeCount: fileState?.edgeCount ?? 0,
        builtAt: fileState ? new Date(fileState.builtAtMs).toISOString() : null,
        sizeBytes: fileState?.sizeBytes ?? 0,
        errorCode: lastError.code,
        errorDetail: lastError.detail,
        ...sourceFields(fileState),
      }
    }
    if (fileState) {
      return {
        ...common,
        state: 'ready',
        processed: fileState.assetCount,
        total: fileState.assetCount,
        assetCount: fileState.assetCount,
        edgeCount: fileState.edgeCount,
        builtAt: new Date(fileState.builtAtMs).toISOString(),
        sizeBytes: fileState.sizeBytes,
        errorCode: null,
        errorDetail: null,
        ...sourceFields(fileState),
      }
    }
    return { ...IDLE_STATUS, ...common, ...sourceFields(null) }
  }

  const startBuild = (reason: 'initial' | 'manual' | 'auto'): void => {
    const root = deps.getProjectRoot()
    if (!root) {
      lastError = { code: 'no-project', detail: null }
      return
    }
    if (building) return
    const dbPath = resolveAssetIndexDbPath(deps.getUserDataDir(), root)
    const current = ++generation
    building = { reason, processed: 0, total: 0 }
    lastError = null
    lastWarning = null
    void deps
      .runBuild({
        root,
        dbPath,
        userDataDir: deps.getUserDataDir(),
        onProgress: (progress) => {
          if (current !== generation || !building) return
          building = { ...building, processed: progress.processed, total: progress.total }
        },
      })
      .then((result) => {
        if (current !== generation) return
        building = null
        lastError = null
        lastWarning = result.warning
        autoRetryAt = 0
      })
      .catch((error: any) => {
        if (current !== generation) return
        building = null
        lastError = {
          code: typeof error?.code === 'string' ? error.code : 'build-failed',
          detail: error?.message ? String(error.message) : String(error),
        }
        lastWarning = null
        if (reason === 'auto') {
          const interval = readConfig(root).autoSync.intervalMinutes
          autoRetryAt = now().getTime() + interval * 60_000
        }
      })
  }

  const maybeAutoSync = (): void => {
    const root = deps.getProjectRoot()
    if (!root || building) return
    const config = readConfig(root)
    if (!isAssetIndexAutoSyncDue(config, now())) return
    if (now().getTime() < autoRetryAt) return
    startBuild('auto')
  }

  const getStatus = (): AssetIndexStatus => {
    const root = deps.getProjectRoot()
    if (!root) return { ...IDLE_STATUS, errorCode: 'no-project' }
    const config = readConfig(root)
    const status = statusOf(config)
    if (status.enabled && status.state === 'idle') {
      startBuild('initial')
      return statusOf(config)
    }
    return status
  }

  const timer = setInterval(() => {
    try {
      maybeAutoSync()
    } catch (error) {
      lastError = { code: 'config-read-failed', detail: error instanceof Error ? error.message : String(error) }
    }
  }, deps.scheduleIntervalMs ?? 5_000)
  ;(timer as any).unref?.()

  return {
    getStatus,
    startBackgroundRebuild: () => {
      const root = deps.getProjectRoot()
      if (!root) return
      if (!readConfig(root).enabled) return
      startBuild('initial')
    },
    setEnabled: (enabled: boolean) => {
      const root = deps.getProjectRoot()
      if (!root) throw new Error('no-project')
      const config = updateConfig(root, { enabled })
      if (!enabled) return statusOf(config)
      const status = statusOf(config)
      if (status.state === 'idle') {
        startBuild('initial')
        return statusOf(config)
      }
      return status
    },
    setAutoSync: (enabled: boolean, intervalMinutes?: number) => {
      const root = deps.getProjectRoot()
      if (!root) throw new Error('no-project')
      const config = updateConfig(root, {
        autoSync: {
          enabled,
          ...(intervalMinutes === undefined ? {} : { intervalMinutes }),
        },
      })
      if (enabled) maybeAutoSync()
      return statusOf(config)
    },
    rebuild: () => {
      const root = deps.getProjectRoot()
      if (!root) throw new Error('no-project')
      const config = readConfig(root)
      if (!config.enabled) throw new Error('disabled')
      startBuild('manual')
      return statusOf(config)
    },
    isBuilding: () => building !== null,
    dispose: () => {
      generation += 1
      building = null
      lastError = null
      lastWarning = null
      autoRetryAt = 0
      clearInterval(timer)
    },
  }
}

/** worker 内执行与 CLI 相同的 syncAssetIndex；主进程只收进度和结果。 */
export function createWorkerBuildRunner(workerPath: string): AssetIndexBuildRunner {
  return (request) =>
    new Promise<SyncAssetIndexResult>((resolve, reject) => {
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        fn()
        void worker.terminate()
      }
      const worker = new Worker(workerPath, {
        workerData: {
          root: request.root,
          dbPath: request.dbPath,
          userDataDir: request.userDataDir,
        },
      })
      worker.on('message', (message: any) => {
        if (!message || typeof message !== 'object') return
        if (message.type === 'progress') {
          request.onProgress(message.progress)
          return
        }
        if (message.type === 'done') {
          finish(() => resolve(message.result as SyncAssetIndexResult))
          return
        }
        if (message.type === 'error') {
          const error = new Error(message.error || 'asset index build failed') as Error & { code?: string }
          if (message.code) error.code = message.code
          finish(() => reject(error))
        }
      })
      worker.on('error', (error) => finish(() => reject(error)))
      worker.on('exit', (code) => {
        if (code === 0) return
        finish(() => reject(new Error(`asset index worker exited with code ${code}`)))
      })
    })
}

/** 直接在主线程同步构建（供测试/降级使用；不写 index.json）。 */
export function buildAssetIndexDirect(root: string, dbPath: string): AssetIndexBuildResult {
  return buildAssetIndexFromSource({ root, dbPath })
}

export const ASSET_INDEX_WORKER_SCHEMA_VERSION = ASSET_INDEX_SCHEMA_VERSION
export const ASSET_INDEX_WORKER_PATH_HINT = path.join('dist', 'core', 'asset-index-worker.js')
