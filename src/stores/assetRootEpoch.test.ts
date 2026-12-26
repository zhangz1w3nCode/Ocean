import { beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const rootRequests: Deferred<'claude' | 'pi' | 'codex'>[] = []
const saveRequests: Deferred<boolean>[] = []
vi.mock('../utils/storage', () => ({
  loadLLMProvidersFromFile: vi.fn(async () => []),
  addLLMProviderToFile: vi.fn(),
  updateLLMProviderInFile: vi.fn(),
  deleteLLMProviderFromFile: vi.fn(),
  saveCLIAgents: vi.fn(),
  loadCLIAgents: vi.fn(async () => []),
  saveAgenticConfig: vi.fn(),
  loadAgenticConfig: vi.fn(async () => ({})),
  testLLMConnection: vi.fn(async () => ({ success: true })),
  testExecutablePath: vi.fn(async () => ({ success: true })),
  isElectron: () => true,
  loadAssetRootFromProject: vi.fn(() => {
    const request = deferred<'claude' | 'pi' | 'codex'>()
    rootRequests.push(request)
    return request.promise
  }),
  saveAssetRootToProject: vi.fn(() => {
    const request = deferred<boolean>()
    saveRequests.push(request)
    return request.promise as Promise<boolean>
  }),
}))
vi.mock('../utils/asset-config', () => ({ updateCachedAssetRoot: vi.fn() }))

import { useSettingsStore } from './settingsStore'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  rootRequests.length = 0
  saveRequests.length = 0
  useSettingsStore.setState({ assetRoot: 'claude' })
})

// save 立即完成（供不关心 save 窗口的用例使用）
const resolveSaveNow = () => saveRequests.forEach((request) => request.resolve(true))

describe('settingsStore.loadAssetRoot 代际', () => {
  it('项目切换后旧响应不写回 assetRoot', async () => {
    useSettingsStore.setState({ assetRoot: 'claude' })
    const oldLoad = useSettingsStore.getState().loadAssetRoot()
    await flush()
    const forced = useSettingsStore.getState().loadAssetRoot({ force: true })
    await flush()
    expect(rootRequests).toHaveLength(2)

    rootRequests[1].resolve('pi')
    await forced
    expect(useSettingsStore.getState().assetRoot).toBe('pi')

    // 旧项目的响应更晚返回：必须被丢弃
    rootRequests[0].resolve('claude')
    await oldLoad
    expect(useSettingsStore.getState().assetRoot).toBe('pi')
  })

  it('用户手动 setAssetRoot 后，在飞的旧 load 不允许覆盖', async () => {
    useSettingsStore.setState({ assetRoot: 'claude' })
    const pendingLoad = useSettingsStore.getState().loadAssetRoot()
    await flush()
    expect(rootRequests).toHaveLength(1)

    const setting = useSettingsStore.getState().setAssetRoot('pi')
    await flush()
    resolveSaveNow()
    await setting
    expect(useSettingsStore.getState().assetRoot).toBe('pi')

    // 旧请求后完成：必须被丢弃（用户选择优先）
    rootRequests[0].resolve('claude')
    await pendingLoad
    expect(useSettingsStore.getState().assetRoot).toBe('pi')
  })

  it('save 期间启动的 load 也不能覆盖用户选择（窄窗口）', async () => {
    useSettingsStore.setState({ assetRoot: 'claude' })
    const setting = useSettingsStore.getState().setAssetRoot('pi')
    await flush()
    expect(saveRequests).toHaveLength(1)

    // save 还没完成时，设置页 mount 触发了新的读盘
    const duringSave = useSettingsStore.getState().loadAssetRoot()
    await flush()
    expect(rootRequests).toHaveLength(1)

    saveRequests[0].resolve(true)
    await setting
    expect(useSettingsStore.getState().assetRoot).toBe('pi')

    // 这个读盘请求返回旧值：必须被 save 完成后的二次 invalidate 作废
    rootRequests[0].resolve('claude')
    await duringSave
    expect(useSettingsStore.getState().assetRoot).toBe('pi')
  })

  it('并发 setAssetRoot：后选者胜（先选的 save 后完成也不覆盖）', async () => {
    useSettingsStore.setState({ assetRoot: 'claude' })
    const first = useSettingsStore.getState().setAssetRoot('pi')
    await flush()
    const second = useSettingsStore.getState().setAssetRoot('codex')
    await flush()
    expect(saveRequests).toHaveLength(2)

    // 后选者先完成
    saveRequests[1].resolve(true)
    await second
    expect(useSettingsStore.getState().assetRoot).toBe('codex')

    // 先选的 save 后完成：epoch 已过期，丢弃
    saveRequests[0].resolve(true)
    await first
    expect(useSettingsStore.getState().assetRoot).toBe('codex')
  })
})
