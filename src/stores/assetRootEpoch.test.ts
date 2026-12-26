import { beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const rootRequests: Deferred<'claude' | 'pi' | 'codex'>[] = []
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
  saveAssetRootToProject: vi.fn(async () => true),
}))
vi.mock('../utils/asset-config', () => ({ updateCachedAssetRoot: vi.fn() }))

import { useSettingsStore } from './settingsStore'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  rootRequests.length = 0
  useSettingsStore.setState({ assetRoot: 'claude' })
})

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

    await useSettingsStore.getState().setAssetRoot('pi')
    expect(useSettingsStore.getState().assetRoot).toBe('pi')

    // 旧请求后完成：必须被丢弃（用户选择优先）
    rootRequests[0].resolve('claude')
    await pendingLoad
    expect(useSettingsStore.getState().assetRoot).toBe('pi')
  })
})
