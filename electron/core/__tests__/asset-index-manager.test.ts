import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import {
  createAssetIndexManager,
  type AssetIndexBuildRequest,
  type AssetIndexBuildResult,
  type AssetIndexManagerDeps,
} from '../../source/desktop/assetIndex'
import { ASSET_INDEX_SCHEMA_VERSION, type AssetIndexFileState } from '../asset-index'

const requireCjs = createRequire(import.meta.url)
const generalSettings = requireCjs('../../server/generalSettings.cjs') as {
  readGeneralSettings: (root: string) => Record<string, unknown>
  updateGeneralSettings: (root: string, patch: unknown) => Record<string, unknown>
}

const dirs: string[] = []
const tmpDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const buildResult = (assetCount = 5): AssetIndexBuildResult => ({
  dbPath: '/tmp/whatever/index.sqlite',
  assetCount,
  edgeCount: 2,
  dbSizeBytes: 1024,
  durationMs: 12,
})

interface Harness {
  deps: AssetIndexManagerDeps
  fileState: { value: AssetIndexFileState | null }
  settings: Record<string, unknown>
  pending: Array<{
    request: AssetIndexBuildRequest
    resolve: (result: AssetIndexBuildResult) => void
    reject: (error: Error) => void
  }>
  writes: boolean[]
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
  const settings: Record<string, unknown> = {}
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
  const writes: boolean[] = []
  const worktreeState: Harness['worktreeState'] = {
    value: { repositoryAvailable: true, branch: 'ocean-assets', commit: null, dirtyCount: 0, error: null },
  }
  const deps: AssetIndexManagerDeps = {
    getProjectRoot: () => '/tmp/fake-project',
    getUserDataDir: () => '/tmp/fake-userdata',
    readSetting: () => settings,
    writeSetting: (_root, enabled) => {
      writes.push(enabled)
      settings.assetIndex = { enabled }
    },
    runBuild: (request) =>
      new Promise<AssetIndexBuildResult>((resolve, reject) => {
        pending.push({ request, resolve, reject })
      }),
    readFileState: () => fileState.value,
    readWorktreeState: () => worktreeState.value,
  }
  return { deps, fileState, settings, pending, writes, worktreeState }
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
    h.settings.assetIndex = { enabled: true }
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
    h.settings.assetIndex = { enabled: true }
    const manager = createAssetIndexManager(h.deps)

    expect(manager.setEnabled(false)).toMatchObject({ enabled: false, state: 'ready', assetCount: 4 })
    expect(h.writes).toEqual([false])
    expect(h.pending).toHaveLength(0)
    expect(() => manager.rebuild()).toThrow(/disabled/)
  })

  it('构建中再点重建不会并发起第二个 worker', () => {
    const h = makeHarness()
    h.settings.assetIndex = { enabled: true }
    const manager = createAssetIndexManager(h.deps)

    manager.rebuild()
    const second = manager.rebuild()
    expect(second.state).toBe('building')
    expect(h.pending).toHaveLength(1)
  })

  it('开启且无索引时，getStatus 会补一次首建（重启后自愈）', () => {
    const h = makeHarness()
    h.settings.assetIndex = { enabled: true }
    const manager = createAssetIndexManager(h.deps)

    const status = manager.getStatus()
    expect(status.state).toBe('building')
    expect(h.pending).toHaveLength(1)
  })

  it('schema 版本不符：按整库重建处理，而不是 failed/corrupt', () => {
    const h = makeHarness({ withFile: true })
    h.settings.assetIndex = { enabled: true }
    h.fileState.value = { ...h.fileState.value!, schemaVersion: ASSET_INDEX_SCHEMA_VERSION - 1 }
    const manager = createAssetIndexManager(h.deps)

    const status = manager.getStatus()
    expect(status.state).toBe('building')
    expect(status.errorCode).toBeNull()
    expect(h.pending).toHaveLength(1)
  })

  it('dispose 之后迟到的构建结果被丢弃（不会把新项目的状态改成 ready）', async () => {
    const h = makeHarness()
    h.settings.assetIndex = { enabled: true }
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

describe('开关持久化：read-merge-write 不丢既有字段', () => {
  it('只覆盖 assetIndex.enabled，language / webServerEnabled / reference.* 原样保留', () => {
    const root = tmpDir('ocean-index-settings-')
    const settingsFile = path.join(root, '.ocean', 'setting', 'general.json')
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true })
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        language: 'en-US',
        webServerEnabled: true,
        reference: { graphDepth: 3, index: { lastRunAt: '2026-12-28T00:00:00.000Z', counts: { upToDate: 4 } } },
        assetIndex: { enabled: false, note: 'keep' },
        future: { a: 1 },
      }, null, 2),
      'utf-8',
    )

    generalSettings.updateGeneralSettings(root, { assetIndex: { enabled: true } })
    const after = generalSettings.readGeneralSettings(root) as any

    expect(after.assetIndex).toEqual({ enabled: true, note: 'keep' })
    expect(after.language).toBe('en-US')
    expect(after.webServerEnabled).toBe(true)
    expect(after.reference).toEqual({ graphDepth: 3, index: { lastRunAt: '2026-12-28T00:00:00.000Z', counts: { upToDate: 4 } } })
    expect(after.future).toEqual({ a: 1 })

    // 再关一次：仍然只动 enabled
    generalSettings.updateGeneralSettings(root, { assetIndex: { enabled: false } })
    const back = generalSettings.readGeneralSettings(root) as any
    expect(back.assetIndex).toEqual({ enabled: false, note: 'keep' })
    expect(back.language).toBe('en-US')
  })
})
