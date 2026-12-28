import { parentPort, workerData } from 'node:worker_threads'
import { buildAssetIndex, type AssetIndexBuildProgress } from './asset-index'

/**
 * 索引构建 worker 入口：只在 worker_threads 里跑，避免阻塞主进程 IPC。
 * 只用 node: 内置模块（fs/path/crypto/sqlite），因此可以被 tsc 直接编译成 CJS 单文件依赖图。
 */
interface WorkerInput {
  root: string
  dbPath: string
  progressInterval?: number
}

const port = parentPort
const input = workerData as WorkerInput

if (!port) {
  throw new Error('asset-index-worker must run inside a worker_threads Worker')
}

try {
  const result = buildAssetIndex({
    root: input.root,
    dbPath: input.dbPath,
    progressInterval: input.progressInterval,
    onProgress: (progress: AssetIndexBuildProgress) => {
      port.postMessage({ type: 'progress', progress })
    },
  })
  port.postMessage({ type: 'done', result })
} catch (error: any) {
  port.postMessage({ type: 'error', error: error?.message ?? String(error), code: error?.code ?? null })
}
