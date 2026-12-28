import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  setProjectPathMock,
  loadProjectLanguageMock,
  changeAppLanguageMock,
  saveAppConfigMock,
} = vi.hoisted(() => ({
  setProjectPathMock: vi.fn(async (projectPath: string | null) => ({
    success: true,
    projectId: projectPath?.endsWith('/a') ? 'id-a' : projectPath ? 'id-b' : undefined,
    projectName: projectPath?.endsWith('/a') ? 'A' : projectPath ? 'B' : undefined,
  })),
  loadProjectLanguageMock: vi.fn(async (projectPath: string) => (
    projectPath.endsWith('/a') ? 'en-US' as const : 'zh-CN' as const
  )),
  changeAppLanguageMock: vi.fn(async (_language: string) => undefined),
  saveAppConfigMock: vi.fn(async (_config: unknown) => true),
}))

vi.mock('../utils/storage', () => ({
  loadAppConfig: vi.fn(async () => ({
    recentProjects: [],
    lastProjectPath: null,
    maxRecentProjects: 10,
  })),
  loadProjectLanguage: loadProjectLanguageMock,
  saveAppConfig: saveAppConfigMock,
  openFolderDialog: vi.fn(async () => null),
  initProjectDir: vi.fn(async () => ({ success: true })),
  setProjectPath: setProjectPathMock,
  isElectron: () => false,
}))

vi.mock('../i18n', () => ({
  changeAppLanguage: changeAppLanguageMock,
  DEFAULT_LANGUAGE: 'zh-CN',
  default: { t: (key: string) => key, language: 'zh-CN' },
}))

import { useProjectStore } from './projectStore'
import type { Project } from '../types'

const projectA: Project = { id: 'id-a', name: 'A', path: '/tmp/a', lastOpenedAt: '2026-01-01T00:00:00.000Z' }
const projectB: Project = { id: 'id-b', name: 'B', path: '/tmp/b', lastOpenedAt: '2026-01-02T00:00:00.000Z' }

beforeEach(() => {
  setProjectPathMock.mockClear()
  loadProjectLanguageMock.mockClear()
  changeAppLanguageMock.mockClear()
  saveAppConfigMock.mockClear()
  useProjectStore.setState({
    appConfig: {
      recentProjects: [],
      lastProjectPath: null,
      maxRecentProjects: 10,
      assetRoot: 'pi',
      knowledgeGraphConfig: {
        nodeSize: 5,
        linkDistance: 80,
        linkWidth: 0.5,
        labelSize: 6,
        relationLabelSize: 4,
        showRelationLabel: true,
        centerForce: 0.05,
        linkStrength: 0.5,
        chargeStrength: 100,
      },
    },
    recentProjects: [],
    currentProject: null,
    isProjectLoaded: false,
    isLoading: false,
    loadingMessage: '',
  })
})

describe('项目切换语言', () => {
  it('项目 A 应用 en-US，项目 B 应用 zh-CN', async () => {
    await useProjectStore.getState().selectProject(projectA)
    expect(loadProjectLanguageMock).toHaveBeenLastCalledWith('/tmp/a')
    expect(changeAppLanguageMock).toHaveBeenLastCalledWith('en-US')

    await useProjectStore.getState().selectProject(projectB)
    expect(loadProjectLanguageMock).toHaveBeenLastCalledWith('/tmp/b')
    expect(changeAppLanguageMock).toHaveBeenLastCalledWith('zh-CN')

    const saved = saveAppConfigMock.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(saved.assetRoot).toBe('pi')
    expect(saved.knowledgeGraphConfig).toBeTruthy()
    expect(saved.lastProjectPath).toBe('/tmp/b')
  })

  it('回到项目选择页（setCurrentProject(null)）时重置为 zh-CN', async () => {
    await useProjectStore.getState().selectProject(projectA)
    changeAppLanguageMock.mockClear()

    useProjectStore.getState().setCurrentProject(null)
    await Promise.resolve()
    expect(changeAppLanguageMock).toHaveBeenCalledWith('zh-CN')
    expect(setProjectPathMock).toHaveBeenLastCalledWith(null)
    expect(useProjectStore.getState().isProjectLoaded).toBe(false)
  })
})
