import { beforeEach, describe, expect, it, vi } from 'vitest'

// changeAppLanguage 在运行时负责真正切换 i18n 语言；这里用一个可变状态镜像它，
// 以便测试能断言“选择页保持英文 → 选 B 后变中文”这种跨步骤的语言状态。
const {
  setProjectPathMock,
  loadProjectLanguageMock,
  changeAppLanguageMock,
  saveAppConfigMock,
  languageState,
} = vi.hoisted(() => {
  const languageState: { current: 'zh-CN' | 'en-US' } = { current: 'zh-CN' }
  return {
    languageState,
    setProjectPathMock: vi.fn(async (projectPath: string | null) => ({
      success: true,
      projectId: projectPath?.endsWith('/a') ? 'id-a' : projectPath ? 'id-b' : undefined,
      projectName: projectPath?.endsWith('/a') ? 'A' : projectPath ? 'B' : undefined,
    })),
    loadProjectLanguageMock: vi.fn(async (projectPath: string) => (
      projectPath.endsWith('/a') ? 'en-US' as const : 'zh-CN' as const
    )),
    changeAppLanguageMock: vi.fn(async (language: string) => {
      languageState.current = language as 'zh-CN' | 'en-US'
      return undefined
    }),
    saveAppConfigMock: vi.fn(async (_config: unknown) => true),
  }
})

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
  // 每次用例都从“冷启动默认中文”出发
  languageState.current = 'zh-CN'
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

  it('项目 A 英文 → 进入项目选择页仍英文（不重置、不清空主进程项目）→ 选 B 中文 → 变中文', async () => {
    // 打开项目 A：切到 en-US
    await useProjectStore.getState().selectProject(projectA)
    expect(changeAppLanguageMock).toHaveBeenLastCalledWith('en-US')
    expect(languageState.current).toBe('en-US')

    // 回到项目选择页：保持当前语言，不重新写入 zh-CN，也不清空主进程当前项目
    changeAppLanguageMock.mockClear()
    setProjectPathMock.mockClear()
    useProjectStore.getState().setCurrentProject(null)
    await Promise.resolve()

    expect(changeAppLanguageMock).not.toHaveBeenCalled()
    expect(setProjectPathMock).not.toHaveBeenCalled()
    expect(languageState.current).toBe('en-US') // 选择页仍为英文
    expect(useProjectStore.getState().isProjectLoaded).toBe(false)
    expect(useProjectStore.getState().currentProject).toBeNull()

    // 选择项目 B：按 B 的 general.json 切到 zh-CN
    await useProjectStore.getState().selectProject(projectB)
    expect(loadProjectLanguageMock).toHaveBeenLastCalledWith('/tmp/b')
    expect(changeAppLanguageMock).toHaveBeenLastCalledWith('zh-CN')
    expect(languageState.current).toBe('zh-CN')
  })
})
