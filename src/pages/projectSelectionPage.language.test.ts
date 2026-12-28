// @vitest-environment jsdom
// 回归（E2E 选择页语言）：进入项目选择页应保持当前语言——en 下渲染英文文案，
// 且从中选择另一个语言为 zh 的项目后随该项目切换为 zh-CN。
// 这里用真实 projectStore + 真实 i18n，仅 mock 存储 IPC，从而同时覆盖
// 「页面可见文案」与「选择项目后实际切换 document.lang」两端。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

vi.mock('../utils/storage', () => ({
  loadAppConfig: vi.fn(async () => ({ recentProjects: [], lastProjectPath: null, maxRecentProjects: 10 })),
  // 项目 B 为中文；其它（项目 A）为英文
  loadProjectLanguage: vi.fn(async (projectPath: string) => (
    projectPath.endsWith('/b') ? 'zh-CN' as const : 'en-US' as const
  )),
  saveAppConfig: vi.fn(async () => true),
  openFolderDialog: vi.fn(async () => null),
  initProjectDir: vi.fn(async () => ({ success: true })),
  setProjectPath: vi.fn(async (projectPath: string | null) => ({
    success: true,
    projectId: projectPath ? `id-${projectPath.slice(-1)}` : undefined,
    projectName: projectPath ? projectPath.slice(-1).toUpperCase() : undefined,
  })),
  isElectron: () => true,
}))

import i18n, { initI18n } from '../i18n'
import { useProjectStore } from '../stores/projectStore'
import { ProjectSelectionPage } from './ProjectSelectionPage'
import type { Project } from '../types'

const projectA: Project = { id: 'id-a', name: 'Project A', path: '/tmp/a', lastOpenedAt: '2026-01-01T00:00:00.000Z' }
const projectB: Project = { id: 'id-b', name: 'Project B', path: '/tmp/b', lastOpenedAt: '2026-01-02T00:00:00.000Z' }

let container: HTMLDivElement
let root: Root

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })

beforeAll(async () => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await initI18n('en-US')
})

afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(async () => {
  await act(async () => { await i18n.changeLanguage('en-US') })
  useProjectStore.setState({
    recentProjects: [projectA, projectB],
    currentProject: null,
    isProjectLoaded: false,
    isLoading: false,
    loadingMessage: '',
    appConfig: { recentProjects: [projectA, projectB], lastProjectPath: null, maxRecentProjects: 10 },
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(ProjectSelectionPage)) })
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('项目选择页语言（en-US）', () => {
  it('en 下显示英文文案；选择语言为 zh 的项目 B 后切换为 zh-CN', async () => {
    // 进入选择页时保持 en-US
    expect(document.documentElement.lang).toBe('en-US')
    const text = container.textContent || ''
    expect(text).toContain('Open Folder')
    expect(text).toContain('Recent Projects')
    expect(text).toContain('Project A')
    expect(text).toContain('Project B')
    // 不应出现中文选择页文案
    expect(text).not.toContain('打开文件夹')
    expect(text).not.toContain('最近项目')

    // 点击项目 B 卡片：按 B 的 general.json 切到 zh-CN
    const bCard = [...container.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Project B')) as HTMLButtonElement
    expect(bCard).toBeTruthy()
    await act(async () => {
      bCard.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await flush()

    expect(document.documentElement.lang).toBe('zh-CN')
    expect(useProjectStore.getState().currentProject?.path).toBe('/tmp/b')
    expect(useProjectStore.getState().isProjectLoaded).toBe(true)
  })
})
