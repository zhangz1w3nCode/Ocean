// @vitest-environment jsdom
// 回归（Review 管理页“未提交变更”提示）：常驻内联提示改为进入页面时一次性 warning toast。
// 语义：本页生命周期内只在首次观察到 pendingCommits > 0 时弹一次；rerender / 筛选切换 /
// 刷新轮询带来的后续变化都不重复；离开页面（unmount）再进入（重新 mount）重新允许弹一次；
// pendingCommits === 0 不弹。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18n from '../i18n'
import { ReviewManagePage } from './ReviewManagePage'

// 页面树会引入 diff 组件；本测试不打开详情弹窗，用空桩隔离其浏览器依赖
vi.mock('react-diff-viewer-continued', () => ({ default: () => null }))

// vi.mock 工厂会被提升到 import 之前，可变状态放进 vi.hoisted 以便各用例重置
const hoisted = vi.hoisted(() => ({
  addToast: vi.fn(),
  pendingCommits: { value: 0 },
  load: vi.fn(async () => {}),
}))

// 托管 + 1 条待审数据：走正常队列分支，状态里的 pendingCommits 由各用例自定义
vi.mock('../stores/reviewStore', () => ({
  useReviewStore: () => ({
    status: {
      managed: true,
      branch: 'ocean-assets',
      hasCommits: true,
      pendingCommits: hoisted.pendingCommits.value,
      pendingReviews: 1,
      legacyKnowledgeRepo: false,
      syncState: 'synced',
      syncBranch: 'main',
    },
    pending: [{
      kind: 'agents',
      name: 'E2E Pending Agent',
      timestamp: '1733901234567',
      status: 'pending',
      primaryRelPath: 'E2E Pending Agent.md',
      files: [{ relPath: 'E2E Pending Agent.md', content: '---\nname: E2E Pending Agent\n---\n' }],
      source: 'create',
    }],
    rejected: [],
    approved: [],
    loading: false,
    load: hoisted.load,
    approve: async () => ({ success: true }),
    reject: async () => ({ success: true }),
  }),
}))
vi.mock('../stores/toastStore', () => ({ useToastStore: () => ({ addToast: hoisted.addToast }) }))
vi.mock('../stores/settingsStore', () => ({
  useSettingsStore: () => ({ llmProviders: [], loadLLMProviders: async () => {} }),
}))
vi.mock('../stores/appStore', () => ({ useAppStore: () => ({ setReviewSubPage: () => {} }) }))
vi.mock('../utils/storage', () => ({
  loadReviewConfig: async () => null,
  loadReviewDetail: async () => ({ files: [] }),
  resolveReviewProvider: async () => null,
}))

let container: HTMLDivElement
let root: Root
let mounted = false

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const mount = async () => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(createElement(ReviewManagePage))
  })
  await flush()
  mounted = true
}

const rerender = async () => {
  await act(async () => {
    root.render(createElement(ReviewManagePage))
  })
  await flush()
}

const unmount = async () => {
  if (!mounted) return
  await act(async () => root.unmount())
  container.remove()
  mounted = false
}

const click = async (el: HTMLElement) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
}

const typeTrigger = (): HTMLButtonElement => container.querySelector('div.relative.w-28 > button') as HTMLButtonElement

const pendingCommitsText = (count: number): string =>
  i18n.t('review:manage.pendingCommits', { count })

beforeAll(async () => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await i18n.changeLanguage('en-US')
})

afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  hoisted.addToast.mockClear()
  hoisted.pendingCommits.value = 0
})

afterEach(async () => {
  await unmount()
})

describe('Review 管理页未提交变更 toast（一次性 warning）', () => {
  it('pendingCommits: 1 挂载后弹一次 warning toast，时长 5000ms', async () => {
    hoisted.pendingCommits.value = 1
    await mount()

    const expected = pendingCommitsText(1)
    expect(expected).toContain('1 uncommitted change')
    expect(hoisted.addToast).toHaveBeenCalledTimes(1)
    expect(hoisted.addToast).toHaveBeenNthCalledWith(1, expected, 'warning', 5000)
  })

  it('同页 rerender / 筛选切换 / pendingCommits 变化都不重复弹', async () => {
    hoisted.pendingCommits.value = 1
    await mount()
    expect(hoisted.addToast).toHaveBeenCalledTimes(1)

    // 1) 等价于父级 rerender：状态值不变
    await rerender()
    expect(hoisted.addToast).toHaveBeenCalledTimes(1)

    // 2) 筛选切换（类型下拉选 Agent）
    await click(typeTrigger())
    const agentOption = [...container.querySelectorAll('div.absolute.top-full button')]
      .find((b) => (b.textContent || '').trim() === 'Agent') as HTMLButtonElement | undefined
    expect(agentOption).toBeTruthy()
    await click(agentOption as HTMLButtonElement)
    expect(hoisted.addToast).toHaveBeenCalledTimes(1)

    // 3) 刷新/轮询把 pendingCommits 从 1 改成 2：仍然不再弹，且文案不被改写
    hoisted.pendingCommits.value = 2
    await rerender()
    expect(hoisted.addToast).toHaveBeenCalledTimes(1)
    expect(hoisted.addToast).toHaveBeenNthCalledWith(1, pendingCommitsText(1), 'warning', 5000)
  })

  it('unmount 后重新 mount 重新允许弹一次', async () => {
    hoisted.pendingCommits.value = 1
    await mount()
    expect(hoisted.addToast).toHaveBeenCalledTimes(1)

    await unmount()
    await mount()
    expect(hoisted.addToast).toHaveBeenCalledTimes(2)
    expect(hoisted.addToast).toHaveBeenNthCalledWith(2, pendingCommitsText(1), 'warning', 5000)
  })

  it('pendingCommits: 0 不弹', async () => {
    hoisted.pendingCommits.value = 0
    await mount()
    expect(hoisted.addToast).not.toHaveBeenCalled()
  })

  it('DOM 中不再有常驻的未提交变更内联提示', async () => {
    hoisted.pendingCommits.value = 3
    await mount()

    // 页面本身正常渲染（有卡片），仅提示块被移除
    expect(container.textContent).toContain('E2E Pending Agent')
    expect(container.textContent).not.toContain(pendingCommitsText(3))
    expect(container.textContent).not.toContain('uncommitted changes (saving and queuing')
    // 旧内联提示靠 AlertCircle 图标区分（卡片徽标不含 svg），确认图标随提示块一起移除
    expect(container.querySelector('.lucide-alert-circle')).toBeNull()
  })
})
