import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  createAssetIndexManager,
  type AssetIndexBuildRequest,
  type AssetIndexManagerDeps,
} from '../../source/desktop/assetIndex'
import { ASSET_INDEX_SCHEMA_VERSION, type AssetIndexFileState } from '../asset-index'
import {
  defaultAssetIndexConfig,
  mergeAssetIndexConfig,
  parseAssetIndexConfig,
  type AssetIndexConfig,
  type AssetIndexConfigPatch,
} from '../asset-index-config'
import type { SyncAssetIndexResult } from '../asset-index-sync'

const dirs: string[] = []
const tmpDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const buildResult = (assetCount = 5): SyncAssetIndexResult => {
  const config = { ...defaultAssetIndexConfig(), enabled: true }
  return {
    dbPath: '/tmp/whatever/index.sqlite',
    assetCount,
    edgeCount: 2,
    dbSizeBytes: 1024,
    durationMs: 12,
    source: {
      mode: 'remote-ref',
      commit: 'abcdef0123456789abcdef0123456789abcdef02',
      branch: 'ocean-assets',
      fetchedAt: '2026-12-29T01:55:00.000Z',
    },
    skipped: false,
    fetchFailed: false,
    config,
    warning: null,
  }
}

interface Harness {
  deps: AssetIndexManagerDeps
  fileState: { value: AssetIndexFileState | null }
  config: AssetIndexConfig
  pending: Array<{
    request: AssetIndexBuildRequest
    resolve: (result: SyncAssetIndexResult) => void
    reject: (error: Error) => void
  }>
  writes: Array<boolean | undefined>
  worktreeState: {
    value: {
      repositoryAvailable: boolean
      branch: string | null
      commit: string | null
      dirtyCount: number
      error: string | null
    }
  }
}

const makeHarness = (opts: { withFile?: boolean } = {}): Harness => {
  const config = defaultAssetIndexConfig()
  const fileState = {
    value: opts.withFile
      ? {
          assetCount: 4,
          edgeCount: 1,
          builtAtMs: Date.parse('2026-12-29T01:00:00.000Z'),
          sizeBytes: 4096,
          schemaVersion: ASSET_INDEX_SCHEMA_VERSION,
          sourceCommit: 'abcdef0123456789abcdef0123456789abcdef01',
          sourceBranch: 'ocean-assets',
          sourceFetchedAt: '2026-12-29T00:55:00.000Z',
          sourceMode: 'remote-ref' as const,
        }
      : null,
  }
  const pending: Harness['pending'] = []
  const writes: Harness['writes'] = []
  const worktreeState: Harness['worktreeState'] = {
    value: { repositoryAvailable: true, branch: 'ocean-assets', commit: null, dirtyCount: 0, error: null },
  }
  const deps: AssetIndexManagerDeps = {
    getProjectRoot: () => '/tmp/fake-project',
    getUserDataDir: () => '/tmp/fake-userdata',
    readConfig: () => structuredClone(config),
    updateConfig: (_root, patch: AssetIndexConfigPatch) => {
      writes.push(patch.enabled)
      const merged = mergeAssetIndexConfig(config, patch)
      Object.assign(config, parseAssetIndexConfig(merged))
      return structuredClone(config)
    },
    runBuild: (request) =>
      new Promise<SyncAssetIndexResult>((resolve, reject) => {
        pending.push({ request, resolve, reject })
      }),
    readFileState: () => fileState.value,
    readWorktreeState: () => worktreeState.value,
    scheduleIntervalMs: 60_000,
  }
  return { deps, fileState, config, pending, writes, worktreeState }
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('assetIndexManager 状态机', () => {
  it('未开启时是 idle；开启后立刻 building，进度可见，成功后 ready', async () => {
    const h = makeHarness()
    const manager = createAssetIndexManager(h.deps)

    expect(manager.getStatus()).toMatchObject({ enabled: false, state: 'idle' })

    const status = manager.setEnabled(true)
    expect(h.writes).toEqual([true])
    expect(status).toMatchObject({ enabled: true, state: 'building' })
    expect(h.pending).toHaveLength(1)

    h.pending[0].request.onProgress({ processed: 3, total: 5 })
    expect(manager.getStatus()).toMatchObject({ state: 'building', processed: 3, total: 5 })

    h.pending[0].resolve(buildResult())
    h.fileState.value = {
      assetCount: 5,
      edgeCount: 2,
      builtAtMs: Date.parse('2026-12-29T02:00:00.000Z'),
      sizeBytes: 2048,
      schemaVersion: ASSET_INDEX_SCHEMA_VERSION,
      sourceCommit: 'abcdef0123456789abcdef0123456789abcdef02',
      sourceBranch: 'ocean-assets',
      sourceFetchedAt: '2026-12-29T01:55:00.000Z',
      sourceMode: 'remote-ref',
    }
    await flush()

    expect(manager.getStatus()).toMatchObject({
      enabled: true,
      state: 'ready',
      assetCount: 5,
      edgeCount: 2,
      errorCode: null,
      sourceCommit: 'abcdef0123456789abcdef0123456789abcdef02',
      sourceMode: 'remote-ref',
    })
    expect(manager.getStatus().builtAt).toBe('2026-12-29T02:00:00.000Z')
    h.worktreeState.value.dirtyCount = 3
    expect(manager.getStatus()).toMatchObject({ dirtyWorktreeCount: 3 })
  })

  it('构建失败：state=failed + errorCode，旧库的资产数仍然透出', async () => {
    const h = makeHarness({ withFile: true })
    h.config.enabled = true
    const manager = createAssetIndexManager(h.deps)

    const status = manager.rebuild()
    expect(status.state).toBe('building')
    h.pending[0].reject(new Error('disk full'))
    await flush()

    expect(manager.getStatus()).toMatchObject({
      enabled: true,
      state: 'failed',
      errorCode: 'build-failed',
      errorDetail: 'disk full',
      assetCount: 4,
    })
  })

  it('关闭开关：不触发构建、不删文件；rebuild 在关闭时拒绝', async () => {
    const h = makeHarness({ withFile: true })
    h.config.enabled = true
    const manager = createAssetIndexManager(h.deps)

    expect(manager.setEnabled(false)).toMatchObject({ enabled: false, state: 'ready', assetCount: 4 })
    expect(h.writes).toEqual([false])
    expect(h.pending).toHaveLength(0)
    expect(() => manager.rebuild()).toThrow(/disabled/)
  })

  it('构建中再点重建不会并发起第二个 worker', () => {
    const h = makeHarness()
    h.config.enabled = true
    const manager = createAssetIndexManager(h.deps)

    manager.rebuild()
    const second = manager.rebuild()
    expect(second.state).toBe('building')
    expect(h.pending).toHaveLength(1)
  })

  it('开启且无索引时，getStatus 会补一次首建（重启后自愈）', () => {
    const h = makeHarness()
    h.config.enabled = true
    const manager = createAssetIndexManager(h.deps)

    const status = manager.getStatus()
    expect(status.state).toBe('building')
    expect(h.pending).toHaveLength(1)
  })

  it('schema 版本不符：按整库重建处理，而不是 failed/corrupt', () => {
    const h = makeHarness({ withFile: true })
    h.config.enabled = true
    h.fileState.value = { ...h.fileState.value!, schemaVersion: ASSET_INDEX_SCHEMA_VERSION - 1 }
    const manager = createAssetIndexManager(h.deps)

    const status = manager.getStatus()
    expect(status.state).toBe('building')
    expect(status.errorCode).toBeNull()
    expect(h.pending).toHaveLength(1)
  })

  it('查询路径调度后台重建时不读取工作树状态', () => {
    const h = makeHarness()
    h.config.enabled = true
    h.deps.readWorktreeState = () => {
      throw new Error('query path must not read worktree')
    }
    const manager = createAssetIndexManager(h.deps)

    expect(() => manager.startBackgroundRebuild()).not.toThrow()
    expect(h.pending).toHaveLength(1)
  })

  it('dispose 之后迟到的构建结果被丢弃（不会把新项目的状态改成 ready）', async () => {
    const h = makeHarness()
    h.config.enabled = true
    const manager = createAssetIndexManager(h.deps)
    manager.rebuild()
    expect(h.pending).toHaveLength(1)

    manager.dispose()
    expect(manager.isBuilding()).toBe(false)

    // dispose 后重新查询会为当前项目起新的构建（第 2 个 worker）
    expect(manager.getStatus().state).toBe('building')
    expect(h.pending).toHaveLength(2)

    // 旧 worker 现在才返回：必须被 generation 丢弃，状态仍是 building（新 worker 未完成）
    h.pending[0].resolve(buildResult(99))
    await flush()
    const status = manager.getStatus()
    expect(status.state).toBe('building')
    expect(status.assetCount).toBe(0)
  })
})
