import * as path from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  ASSET_INDEX_SCHEMA_VERSION,
  buildAssetIndex,
  mergeAssetIndexSetting,
  parseAssetIndexSetting,
  readAssetIndexFileState,
  resolveAssetIndexDbPath,
  type AssetIndexBuildProgress,
  type AssetIndexBuildResult,
  type AssetIndexFileState,
  type AssetIndexSourceMode,
} from '../../core/asset-index'
import {
  readAssetIndexWorktreeState,
  type AssetIndexWorktreeState,
} from '../../core/asset-index-source'

/**
 * 主进程的资产索引管理器：状态机 + 开关持久化 + worker 构建调度。
 *
 * 设计要点：
 * - 构建走 worker_threads（runBuild 可注入，单测用假实现覆盖状态机）；
 * - 关闭开关只写 general.json，不删索引、不构建；
 * - 状态查询按需读盘（COUNT(*) 在 1 万量级是毫秒级），不在内存里伪造数量；
 * - 项目切换通过 dispose() 重置，迟到的 worker 结果按 generation 丢弃。
 */

export type AssetIndexState = 'idle' | 'building' | 'ready' | 'failed'

export interface AssetIndexStatus {
  enabled: boolean
  state: AssetIndexState
  // 构建中：已处理数量；其余状态为 0
  processed: number
  // 构建中：总数量（scan 完成前为 0）；其余状态为已建索引的资产数
  total: number
  assetCount: number
  edgeCount: number
  // ISO 时间；未构建为 null
  builtAt: string | null
  sizeBytes: number
  // 稳定的错误码，渲染层据此做本地化文案
  errorCode: string | null
  // 技术细节（英文/系统原文），仅用于「失败（错误摘要）」的补充
  errorDetail: string | null
  // 本份索引对应的 Git 数据源；旧版/不可用索引为 null。
  sourceCommit: string | null
  sourceBranch: string | null
  sourceFetchedAt: string | null
  sourceMode: AssetIndexSourceMode | null
  // 当前工作树未提交项数量（-uall），只用于提示，不影响 Git commit 索引内容。
  dirtyWorktreeCount: number
}

export interface AssetIndexBuildRequest {
  root: string
  dbPath: string
  onProgress: (progress: AssetIndexBuildProgress) => void
}

export type AssetIndexBuildRunner = (request: AssetIndexBuildRequest) => Promise<AssetIndexBuildResult>

export interface AssetIndexManagerDeps {
  getProjectRoot: () => string | null
  getUserDataDir: () => string
  readSetting: (root: string) => unknown
  writeSetting: (root: string, enabled: boolean) => void
  runBuild: AssetIndexBuildRunner
  readFileState?: (dbPath: string) => AssetIndexFileState | null
  readWorktreeState?: (root: string) => AssetIndexWorktreeState
}

export interface AssetIndexManager {
  getStatus: () => AssetIndexStatus
  setEnabled: (enabled: boolean) => AssetIndexStatus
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
  sourceCommit: null,
  sourceBranch: null,
  sourceFetchedAt: null,
  sourceMode: null,
  dirtyWorktreeCount: 0,
}

export function createAssetIndexManager(deps: AssetIndexManagerDeps): AssetIndexManager {
  const readFileState = deps.readFileState ?? readAssetIndexFileState
  const readWorktreeState = deps.readWorktreeState ?? readAssetIndexWorktreeState
  let building: { processed: number; total: number } | null = null
  let lastError: { code: string; detail: string | null } | null = null
  let generation = 0

  const statusOf = (enabled: boolean): AssetIndexStatus => {
    const root = deps.getProjectRoot()
    if (!root) {
      return { ...IDLE_STATUS, enabled, errorCode: 'no-project' }
    }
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
    const sourceFields = (source: AssetIndexFileState | null) => ({
      sourceCommit: source?.sourceCommit ?? null,
      sourceBranch: source?.sourceBranch ?? null,
      sourceFetchedAt: source?.sourceFetchedAt ?? null,
      sourceMode: source?.sourceMode ?? null,
      dirtyWorktreeCount: worktreeState.dirtyCount,
    })
    // schema 版本不符：整库重建（v1 没有 body 列，不能当作可用索引；也不是损坏）
    if (fileState && fileState.schemaVersion !== ASSET_INDEX_SCHEMA_VERSION) {
      fileState = null
    }
    if (building) {
      return {
        enabled,
        state: 'building',
        processed: building.processed,
        total: building.total,
        assetCount: 0,
        edgeCount: 0,
        builtAt: null,
        sizeBytes: 0,
        errorCode: null,
        errorDetail: null,
        ...sourceFields(fileState),
      }
    }
    if (corrupt) {
      return { ...IDLE_STATUS, enabled, state: 'failed', errorCode: 'corrupt', ...sourceFields(null) }
    }
    if (lastError) {
      return {
        ...IDLE_STATUS,
        enabled,
        state: 'failed',
        // 失败但旧库仍可用时，仍然把旧库的资产数/时间透出，便于判断当前搜索走的是哪份数据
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
        enabled,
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
    return { ...IDLE_STATUS, enabled, ...sourceFields(null) }
  }

  const startBuild = (): void => {
    const root = deps.getProjectRoot()
    if (!root) {
      lastError = { code: 'no-project', detail: null }
      return
    }
    const dbPath = resolveAssetIndexDbPath(deps.getUserDataDir(), root)
    const current = ++generation
    building = { processed: 0, total: 0 }
    lastError = null
    void deps
      .runBuild({
        root,
        dbPath,
        onProgress: (progress) => {
          if (current !== generation) return
          building = { processed: progress.processed, total: progress.total }
        },
      })
      .then(() => {
        if (current !== generation) return
        building = null
        lastError = null
      })
      .catch((error: any) => {
        if (current !== generation) return
        building = null
        lastError = { code: 'build-failed', detail: error?.message ? String(error.message) : String(error) }
      })
  }

  const getStatus = (): AssetIndexStatus => {
    const root = deps.getProjectRoot()
    if (!root) return { ...IDLE_STATUS, errorCode: 'no-project' }
    const enabled = parseAssetIndexSetting(deps.readSetting(root)).enabled
    const status = statusOf(enabled)
    // 开启后第一次查询：没有索引且没有在构建，就补一次首建（崩溃/重启后能自愈）
    if (status.enabled && status.state === 'idle') {
      startBuild()
      return statusOf(enabled)
    }
    return status
  }

  return {
    getStatus,
    setEnabled: (enabled: boolean) => {
      const root = deps.getProjectRoot()
      if (!root) throw new Error('no-project')
      deps.writeSetting(root, enabled)
      // 关闭：不删文件、不构建；进行中的构建允许跑完（它写的是同一份缓存）
      if (enabled) {
        const status = statusOf(true)
        if (status.state === 'idle') {
          startBuild()
          return statusOf(true)
        }
        return status
      }
      return statusOf(false)
    },
    rebuild: () => {
      const root = deps.getProjectRoot()
      if (!root) throw new Error('no-project')
      const enabled = parseAssetIndexSetting(deps.readSetting(root)).enabled
      if (!enabled) {
        throw new Error('disabled')
      }
      if (building) return statusOf(true)
      startBuild()
      return statusOf(true)
    },
    isBuilding: () => building !== null,
    dispose: () => {
      generation += 1
      building = null
      lastError = null
    },
  }
}

/** 真实构建入口：worker_threads 里跑 buildAssetIndex，主进程只收进度消息。 */
export function createWorkerBuildRunner(workerPath: string): AssetIndexBuildRunner {
  return (request) =>
    new Promise<AssetIndexBuildResult>((resolve, reject) => {
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        fn()
        void worker.terminate()
      }
      const worker = new Worker(workerPath, {
        workerData: { root: request.root, dbPath: request.dbPath },
      })
      worker.on('message', (message: any) => {
        if (!message || typeof message !== 'object') return
        if (message.type === 'progress') {
          request.onProgress(message.progress)
          return
        }
        if (message.type === 'done') {
          finish(() => resolve(message.result as AssetIndexBuildResult))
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

/**
 * 直接在主线程同步构建（供 CLI/测试/降级使用）。主进程 IPC 不要走这条路径，
 * 桌面端统一用 createWorkerBuildRunner。
 */
export function buildAssetIndexDirect(root: string, dbPath: string): AssetIndexBuildResult {
  return buildAssetIndex({ root, dbPath })
}

export { mergeAssetIndexSetting, parseAssetIndexSetting, resolveAssetIndexDbPath }
export type { AssetIndexBuildResult, AssetIndexFileState }
export const ASSET_INDEX_WORKER_SCHEMA_VERSION = ASSET_INDEX_SCHEMA_VERSION
export const ASSET_INDEX_WORKER_PATH_HINT = path.join('dist', 'core', 'asset-index-worker.js')
