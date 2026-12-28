// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n, { initI18n } from '../../i18n'
import { useProjectStore } from '../../stores/projectStore'
import { LanguageSettingRow } from './LanguageSettingRow'

// React 19 的 act 需要显式声明测试环境；本文件不使用 testing-library，直接用 react-dom/client
// 挂载真实组件，避免为单个组件测试引入整套 RTL 依赖。
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const currentLanguage = () => i18n.resolvedLanguage ?? i18n.language

let container: HTMLDivElement
let root: Root
let saveResolvers: Array<() => void>
let saveCalls: Array<{ settings: unknown; projectPath: unknown }>

const radios = () =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
const selectedRadio = () => radios().find((node) => node.getAttribute('aria-checked') === 'true')!

const waitFor = async (predicate: () => boolean, timeout = 3000) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate()) return
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
  throw new Error('waitFor timeout')
}

const pressKey = async (key: string) => {
  const target = selectedRadio()
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
}

const settlePendingSave = async () => {
  await waitFor(() => saveResolvers.length > 0)
  const resolve = saveResolvers.shift()!
  await act(async () => {
    resolve()
    await Promise.resolve()
  })
  await waitFor(() => radios().every((node) => node.getAttribute('aria-disabled') === null))
}

beforeEach(async () => {
  await act(async () => {
    await initI18n('zh-CN')
  })
  saveResolvers = []
  saveCalls = []
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    // 语言切换会顺带记住 AppConfig.lastLanguage：这里给最小可用的配置读写桩，避免测试输出噪声。
    loadAppConfig: vi.fn(async () => ({ success: true, config: { recentProjects: [], lastProjectPath: null, maxRecentProjects: 10 } })),
    saveAppConfig: vi.fn(async () => ({ success: true })),
    saveGeneralSettings: vi.fn((settings: unknown, projectPath: unknown) => new Promise((resolve) => {
      saveCalls.push({ settings, projectPath })
      saveResolvers.push(() => resolve({ success: true }))
    })),
  }
  useProjectStore.setState({
    appConfig: {
      recentProjects: [],
      lastProjectPath: null,
      maxRecentProjects: 10,
    },
    recentProjects: [],
    currentProject: {
      id: 'project-a',
      name: 'Project A',
      path: '/tmp/project-a',
      lastOpenedAt: '2026-12-28T00:00:00.000Z',
    },
    isProjectLoaded: true,
    isLoading: false,
    loadingMessage: '',
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(createElement(LanguageSettingRow))
  })
  await waitFor(() => radios().length === 2)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
})

describe('LanguageSettingRow 键盘连续操作', () => {
  it('切换中不使用原生 disabled，焦点留在新选项，且同一时刻只提交一次', async () => {
    const initialSelected = selectedRadio()
    expect(initialSelected.textContent?.trim()).toBe('中文')
    await act(async () => {
      initialSelected.focus()
    })

    await pressKey('ArrowRight')
    await waitFor(() => currentLanguage() === 'en-US')
    await waitFor(() => selectedRadio().textContent?.trim() === 'English')
    await waitFor(() => radios()[1]?.getAttribute('aria-disabled') === 'true')

    // 核心回归：原生 disabled 会把焦点丢到 BODY；现在必须仍停在新选中的 English 上。
    expect(document.activeElement).toBe(radios()[1])
    expect(radios()[1].disabled).toBe(false)
    expect(radios()[0].disabled).toBe(false)

    // 切换尚未落盘时再按 ArrowLeft：事件 guard 必须拒绝第二次提交。
    await pressKey('ArrowLeft')
    await act(async () => {
      await Promise.resolve()
    })
    expect(currentLanguage()).toBe('en-US')
    expect(saveCalls).toHaveLength(1)

    await settlePendingSave()
    expect(document.activeElement).toBe(radios()[1])

    await pressKey('ArrowLeft')
    await waitFor(() => currentLanguage() === 'zh-CN')
    await waitFor(() => selectedRadio().textContent?.trim() === '中文')
    await settlePendingSave()
    expect(document.activeElement).toBe(radios()[0])
    expect(saveCalls).toHaveLength(2)
    expect(saveCalls[0]).toEqual({ settings: { language: 'en-US' }, projectPath: '/tmp/project-a' })
  })

  it('ArrowRight→ArrowLeft→Home→End 连续两轮后焦点与选中项仍同步', async () => {
    const saveMock = vi.fn(async () => ({ success: true }))
    ;(window as unknown as { electronAPI: { saveGeneralSettings: unknown } }).electronAPI.saveGeneralSettings = saveMock
    await act(async () => {
      selectedRadio().focus()
    })

    const sequence = [
      ['ArrowRight', 'en-US'],
      ['ArrowLeft', 'zh-CN'],
      ['Home', 'zh-CN'],
      ['End', 'en-US'],
      ['ArrowRight', 'zh-CN'],
      ['ArrowLeft', 'en-US'],
      ['Home', 'zh-CN'],
      ['End', 'en-US'],
    ] as const

    for (const [key, expectedLanguage] of sequence) {
      await pressKey(key)
      await waitFor(() => currentLanguage() === expectedLanguage)
      await waitFor(() => radios().every((node) => node.getAttribute('aria-disabled') === null))
      const active = document.activeElement as HTMLButtonElement | null
      expect(active?.getAttribute('role')).toBe('radio')
      expect(active?.getAttribute('aria-checked')).toBe('true')
      expect(active).toBe(selectedRadio())
    }
  })
})

describe('LanguageSettingRow 语言选项文案（en 界面不出现中文 endonym）', () => {
  it('切到 en 后显示 Chinese (Simplified) / English，切回时持久化值仍是 zh-CN', async () => {
    await act(async () => {
      selectedRadio().focus()
    })
    await pressKey('ArrowRight')
    await waitFor(() => currentLanguage() === 'en-US')
    await waitFor(() => radios()[0]?.textContent?.trim() === 'Chinese (Simplified)')
    expect(radios().map((node) => node.textContent?.trim())).toEqual(['Chinese (Simplified)', 'English'])
    expect(radios()[0].textContent).not.toMatch(/[\u4e00-\u9fff]/)
    await settlePendingSave()

    await pressKey('ArrowLeft')
    await waitFor(() => currentLanguage() === 'zh-CN')
    await waitFor(() => selectedRadio().textContent?.trim() === '中文')
    await settlePendingSave()
    expect(saveCalls[0]).toEqual({ settings: { language: 'en-US' }, projectPath: '/tmp/project-a' })
    expect(saveCalls[1]).toEqual({ settings: { language: 'zh-CN' }, projectPath: '/tmp/project-a' })
  })
})
