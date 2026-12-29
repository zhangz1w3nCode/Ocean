import { parentPort, workerData } from 'node:worker_threads'
import type { AssetIndexBuildProgress } from './asset-index'
import { buildAssetIndexFromSource } from './asset-index-source'

/**
 * 索引构建 worker 入口：只在 worker_threads 里跑，避免阻塞主进程 IPC。
 * Git fetch/archive 与索引构建都在 worker 内完成，主进程只接收进度和结果。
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
  const result = buildAssetIndexFromSource({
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
