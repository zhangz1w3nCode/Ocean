// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 复现审查 P2-1：rememberLastLanguage 写盘后若不同步 project store 的内存 appConfig，
// 随后的侧边栏折叠/导航重排会用旧快照整体保存，把刚写入的 lastLanguage 覆盖掉。
const state = vi.hoisted(() => ({
  disk: { recentProjects: [], lastProjectPath: null as string | null, maxRecentProjects: 10 } as Record<string, unknown>,
}))

vi.mock('../i18n', () => ({
  DEFAULT_LANGUAGE: 'zh-CN',
  isAppLanguage: (value: unknown) => value === 'zh-CN' || value === 'en-US',
  normalizeLanguage: (value: unknown) => (value === 'en-US' ? 'en-US' : 'zh-CN'),
  default: { resolvedLanguage: 'zh-CN', language: 'zh-CN', t: (key: string) => key },
  changeAppLanguage: vi.fn(async () => undefined),
}))

import { loadAppConfig, rememberLastLanguage } from './storage'
import { useProjectStore } from '../stores/projectStore'
import { useAppStore } from '../stores/appStore'

beforeEach(() => {
  state.disk = { recentProjects: [], lastProjectPath: null, maxRecentProjects: 10, assetRoot: 'claude' }
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    loadAppConfig: vi.fn(async () => ({ success: true, config: structuredClone(state.disk) })),
    saveAppConfig: vi.fn(async (config: unknown) => {
      state.disk = structuredClone(config as Record<string, unknown>)
      return { success: true }
    }),
  }
  useProjectStore.setState({
    appConfig: structuredClone(state.disk) as never,
    recentProjects: [],
    currentProject: null,
  })
})

describe('P2-1 lastLanguage 写盘后同步内存 appConfig', () => {
  it('语言切换后折叠侧边栏不丢 lastLanguage', async () => {
    await rememberLastLanguage('en-US')
    expect((await loadAppConfig()).lastLanguage).toBe('en-US')

    await useAppStore.getState().toggleSidebar()
    expect((await loadAppConfig()).lastLanguage).toBe('en-US')
    expect(useProjectStore.getState().appConfig?.lastLanguage).toBe('en-US')
  })

  it('语言切换后重排导航不丢 lastLanguage', async () => {
    await rememberLastLanguage('en-US')
    await useAppStore.getState().setSidebarNavOrder(['agents', 'workflows'])
    expect((await loadAppConfig()).lastLanguage).toBe('en-US')
  })

  it('磁盘已是目标语言时也补齐内存快照（不重复写盘）', async () => {
    state.disk = { ...state.disk, lastLanguage: 'en-US' }
    useProjectStore.setState({ appConfig: structuredClone(state.disk) as never })

    await rememberLastLanguage('en-US')
    // 内存快照已经一致；折叠侧边栏仍应保留 lastLanguage。
    await useAppStore.getState().toggleSidebar()
    expect((await loadAppConfig()).lastLanguage).toBe('en-US')
  })
})
