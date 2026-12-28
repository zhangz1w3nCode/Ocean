import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadAppConfig, isElectron, loadProjectLanguage, saveProjectLanguage } from './storage'

const project = {
  id: 'legacy-id',
  name: 'Legacy',
  path: '/tmp/legacy-project',
  lastOpenedAt: '2026-01-01T00:00:00.000Z',
}

const stubElectronConfig = (config: unknown) => {
  vi.stubGlobal('window', {
    electronAPI: {
      loadAppConfig: vi.fn(async () => ({ success: true, config })),
    },
  })
}

const expectDefaults = (config: Awaited<ReturnType<typeof loadAppConfig>>) => {
  expect(config.recentProjects).toEqual([])
  expect(config.lastProjectPath).toBeNull()
  expect(config.maxRecentProjects).toBe(10)
  expect(config.assetRoot).toBe('claude')
  expect(config.sidebarNavOrder).toEqual(['agents', 'knowledges', 'workflows', 'nodes', 'resources'])
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('loadAppConfig 形状归一化', () => {
  it.each([
    ['空对象', {}],
    ['null', null],
    ['数组', []],
    ['字符串', 'broken-config'],
    ['数字', 42],
  ])('%s 回落完整默认配置且不抛错', async (_label, raw) => {
    stubElectronConfig(raw)
    const config = await loadAppConfig()
    expectDefaults(config)
  })

  it('缺失字段时补齐 lastProjectPath / maxRecentProjects 等默认值，同时保留 recentProjects', async () => {
    stubElectronConfig({ recentProjects: [project] })
    const config = await loadAppConfig()

    expect(config.recentProjects).toEqual([project])
    expect(config.lastProjectPath).toBeNull()
    expect(config.maxRecentProjects).toBe(10)
    expect(config.assetRoot).toBe('claude')
  })

  it('字段类型错误时逐项回落默认值，不把非法形状传给首屏', async () => {
    stubElectronConfig({
      recentProjects: { path: '/tmp/wrong' },
      lastProjectPath: 42,
      maxRecentProjects: '10',
      language: 'fr-FR',
      sidebarNavOrder: 'agents',
      assetRoot: 'unknown',
      sidebarCollapsed: 'false',
      knowledgeGraphConfig: [],
    })

    const config = await loadAppConfig()
    expectDefaults(config)
    expect('language' in config).toBe(false)
    expect(config.sidebarCollapsed).toBeUndefined()
    expect(config.knowledgeGraphConfig).toBeUndefined()
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'maxRecentProjects=%s 不是有限正数时回落 10',
    async (maxRecentProjects) => {
      stubElectronConfig({ maxRecentProjects })
      const config = await loadAppConfig()
      expect(config.maxRecentProjects).toBe(10)
    },
  )

  it('正常旧配置保留 recentProjects / lastProjectPath / maxRecentProjects，并补齐新字段默认值', async () => {
    stubElectronConfig({
      recentProjects: [project],
      lastProjectPath: project.path,
      maxRecentProjects: 5,
      // 旧配置没有 language / assetRoot / sidebarNavOrder
    })

    const config = await loadAppConfig()
    expect(config.recentProjects).toEqual([project])
    expect(config.lastProjectPath).toBe(project.path)
    expect(config.maxRecentProjects).toBe(5)
    expect(config.assetRoot).toBe('claude')
    expect(config.sidebarNavOrder).toEqual(['agents', 'knowledges', 'workflows', 'nodes', 'resources'])
  })

  it('资产来源和侧边栏顺序会被保留，AppConfig 里的旧 language 字段被忽略', async () => {
    stubElectronConfig({
      recentProjects: [project],
      lastProjectPath: null,
      maxRecentProjects: 3,
      language: 'en-US',
      assetRoot: 'pi',
      sidebarNavOrder: ['settings', 'agents'],
      sidebarCollapsed: true,
    })

    const config = await loadAppConfig()
    expect(config.assetRoot).toBe('pi')
    expect(config.sidebarNavOrder).toEqual(['settings', 'agents'])
    expect(config.sidebarCollapsed).toBe(true)
    expect('language' in config).toBe(false)
  })

  it('recentProjects 数组内的坏条目被过滤，可用条目保留并补齐展示字段', async () => {
    stubElectronConfig({
      recentProjects: [
        null,
        { name: '无路径' },
        { path: '/tmp/only-path' },
        project,
      ],
    })

    const config = await loadAppConfig()
    expect(config.recentProjects).toHaveLength(2)
    expect(config.recentProjects[0]).toMatchObject({
      id: '/tmp/only-path',
      name: 'only-path',
      path: '/tmp/only-path',
      lastOpenedAt: '',
    })
    expect(config.recentProjects[1]).toEqual(project)
  })

  it('IPC success=false 或 reject 时回落默认配置', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('window', {
      electronAPI: { loadAppConfig: vi.fn(async () => ({ success: false, error: 'boom' })) },
    })
    expectDefaults(await loadAppConfig())

    vi.stubGlobal('window', {
      electronAPI: { loadAppConfig: vi.fn(async () => { throw new Error('ipc down') }) },
    })
    expectDefaults(await loadAppConfig())
    expect(errorSpy).toHaveBeenCalled()
  })

  it('localStorage 分支的 {} / 非法 JSON 同样回落默认配置', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('window', {})
    expect(isElectron()).toBe(false)

    vi.stubGlobal('localStorage', { getItem: vi.fn(() => '{}') })
    expectDefaults(await loadAppConfig())

    vi.stubGlobal('localStorage', { getItem: vi.fn(() => '{not-json') })
    expectDefaults(await loadAppConfig())
    expect(errorSpy).toHaveBeenCalled()
  })

  it('loadProjectLanguage 用显式 projectPath 读取 general.json 的 language', async () => {
    const loadGeneralSettings = vi.fn(async () => ({ success: true, settings: { language: 'en-US' } }))
    vi.stubGlobal('window', { electronAPI: { loadGeneralSettings } })

    await expect(loadProjectLanguage('/tmp/project-a')).resolves.toBe('en-US')
    expect(loadGeneralSettings).toHaveBeenCalledWith('/tmp/project-a')
  })

  it.each([undefined, null, 'fr-FR', 42, ''])(
    'general.json language=%s 非法或缺失时回落 zh-CN',
    async (language) => {
      vi.stubGlobal('window', {
        electronAPI: { loadGeneralSettings: vi.fn(async () => ({ success: true, settings: { language } })) },
      })
      await expect(loadProjectLanguage('/tmp/project-b')).resolves.toBe('zh-CN')
    },
  )

  it('general.json 缺失、读取失败或不存在项目时回落 zh-CN 且不抛错', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('window', {
      electronAPI: { loadGeneralSettings: vi.fn(async () => ({ success: true, settings: {} })) },
    })
    await expect(loadProjectLanguage('/tmp/project-b')).resolves.toBe('zh-CN')

    vi.stubGlobal('window', {
      electronAPI: { loadGeneralSettings: vi.fn(async () => { throw new Error('invalid json') }) },
    })
    await expect(loadProjectLanguage('/tmp/project-b')).resolves.toBe('zh-CN')

    await expect(loadProjectLanguage(null)).resolves.toBe('zh-CN')
    expect(errorSpy).toHaveBeenCalled()
  })

  it('saveProjectLanguage 只提交 { language } 和项目路径，由主进程合并其它键', async () => {
    const saveGeneralSettings = vi.fn(async () => ({ success: true }))
    vi.stubGlobal('window', { electronAPI: { saveGeneralSettings } })

    await expect(saveProjectLanguage('/tmp/project-a', 'en-US')).resolves.toBe(true)
    expect(saveGeneralSettings).toHaveBeenCalledWith({ language: 'en-US' }, '/tmp/project-a')

    await expect(saveProjectLanguage(null, 'en-US')).resolves.toBe(false)
    expect(saveGeneralSettings).toHaveBeenCalledTimes(1)
  })
})
