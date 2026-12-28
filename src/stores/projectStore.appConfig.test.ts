import { beforeEach, describe, expect, it, vi } from 'vitest'

// 回归：selectProject / removeRecentProject 过去手工重建 AppConfig，会静默丢掉
// language / assetRoot / knowledgeGraphConfig 等字段。这里锁定「展开旧对象」的行为。
const { saveAppConfigMock } = vi.hoisted(() => ({
  saveAppConfigMock: vi.fn(async (_config: unknown) => true),
}))

vi.mock('../utils/storage', () => ({
  loadAppConfig: vi.fn(async () => ({
    recentProjects: [],
    lastProjectPath: null,
    maxRecentProjects: 10,
    language: 'zh-CN',
  })),
  saveAppConfig: saveAppConfigMock,
  openFolderDialog: vi.fn(async () => null),
  initProjectDir: vi.fn(async () => ({ success: true })),
  setProjectPath: vi.fn(async () => ({ success: true, projectId: 'id-a', projectName: 'A' })),
  isElectron: () => false,
}))

import { useProjectStore } from './projectStore'
import type { AppConfig } from '../types'

const knowledgeGraphConfig = {
  nodeSize: 5,
  linkDistance: 80,
  linkWidth: 0.5,
  labelSize: 6,
  relationLabelSize: 4,
  showRelationLabel: true,
  centerForce: 0.05,
  linkStrength: 0.5,
  chargeStrength: 100,
}

const baseConfig: AppConfig = {
  recentProjects: [
    { id: 'id-a', name: 'A', path: '/tmp/a', lastOpenedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'id-b', name: 'B', path: '/tmp/b', lastOpenedAt: '2026-01-02T00:00:00.000Z' },
  ],
  lastProjectPath: '/tmp/a',
  maxRecentProjects: 10,
  sidebarNavOrder: ['agents', 'settings'],
  sidebarCollapsed: true,
  assetRoot: 'pi',
  knowledgeGraphConfig,
  language: 'en-US',
}

const lastSaved = () => saveAppConfigMock.mock.calls.at(-1)![0] as AppConfig

beforeEach(() => {
  saveAppConfigMock.mockClear()
  useProjectStore.setState({
    appConfig: { ...baseConfig, recentProjects: [...baseConfig.recentProjects] },
    recentProjects: [...baseConfig.recentProjects],
    currentProject: null,
    isProjectLoaded: false,
    isLoading: false,
    loadingMessage: '',
  })
})

describe('AppConfig 保字段回归', () => {
  it('选择项目后 language / assetRoot / knowledgeGraphConfig 不丢', async () => {
    await useProjectStore.getState().selectProject({
      id: 'id-c',
      name: 'C',
      path: '/tmp/c',
      lastOpenedAt: '2026-01-03T00:00:00.000Z',
    })

    const saved = lastSaved()
    expect(saved.language).toBe('en-US')
    expect(saved.assetRoot).toBe('pi')
    expect(saved.knowledgeGraphConfig).toEqual(knowledgeGraphConfig)
    expect(saved.sidebarCollapsed).toBe(true)
    expect(saved.sidebarNavOrder).toEqual(['agents', 'settings'])
    expect(saved.lastProjectPath).toBe('/tmp/c')
    expect(saved.recentProjects[0].path).toBe('/tmp/c')
    expect(useProjectStore.getState().appConfig?.language).toBe('en-US')
  })

  it('删除最近项目后 language / assetRoot / knowledgeGraphConfig 不丢', async () => {
    await useProjectStore.getState().removeRecentProject('id-b')

    const saved = lastSaved()
    expect(saved.language).toBe('en-US')
    expect(saved.assetRoot).toBe('pi')
    expect(saved.knowledgeGraphConfig).toEqual(knowledgeGraphConfig)
    expect(saved.sidebarCollapsed).toBe(true)
    expect(saved.recentProjects.map((p) => p.id)).toEqual(['id-a'])
  })

  it('updateAppConfig 只改传入字段，其余字段保持并持久化', async () => {
    const savedOk = await useProjectStore.getState().updateAppConfig({ language: 'zh-CN' })

    expect(savedOk).toBe(true)
    const saved = lastSaved()
    expect(saved.language).toBe('zh-CN')
    expect(saved.assetRoot).toBe('pi')
    expect(saved.knowledgeGraphConfig).toEqual(knowledgeGraphConfig)
    expect(saved.recentProjects).toHaveLength(2)
    expect(useProjectStore.getState().appConfig?.language).toBe('zh-CN')
  })
})
