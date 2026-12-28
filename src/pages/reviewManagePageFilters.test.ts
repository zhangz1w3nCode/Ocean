// @vitest-environment jsdom
// 回归（E2E F5 / FIX-REVIEW-NO-RAW-KEYS）：Review 队列有数据时，类型/状态筛选下拉必须显示译好的文案。
// 曾在 useTranslation('review') 作用域里使用 review.manage.* / review.kinds.* 全限定 key，
// 导致下拉直接渲染原始 i18n key（review.manage.allTypes 等）。该测试在 en-US 下渲染托管且有
// 待审数据的队列，逐个断言两个下拉的全部选项文案，并禁止出现 review. 前缀的原始 key。
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18n from '../i18n'
import { ReviewManagePage } from './ReviewManagePage'

// 页面树会引入 diff 组件；本测试不打开详情弹窗，用空桩隔离其浏览器依赖
vi.mock('react-diff-viewer-continued', () => ({ default: () => null }))

// 托管 + 1 条待审数据：走筛选下拉所在的分支，而不是未托管引导态
vi.mock('../stores/reviewStore', () => ({
  useReviewStore: () => ({
    status: {
      managed: true,
      branch: 'ocean-assets',
      hasCommits: true,
      pendingCommits: 0,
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
    load: async () => {},
    approve: async () => ({ success: true }),
    reject: async () => ({ success: true }),
  }),
}))
vi.mock('../stores/toastStore', () => ({ useToastStore: () => ({ addToast: () => {} }) }))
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

const typeTrigger = (): HTMLButtonElement => container.querySelector('div.relative.w-28 > button') as HTMLButtonElement
const statusTrigger = (): HTMLButtonElement => container.querySelector('div.relative.w-32 > button') as HTMLButtonElement
// 只看当前下拉自己的浮层：AnimatePresence 的退出动画在 jsdom 里不会立即移除旧节点
const openLabels = (trigger: HTMLButtonElement): string[] =>
  [...(trigger.parentElement as HTMLElement).querySelectorAll('div.absolute.top-full button')].map((b) =>
    (b.textContent || '').trim(),
  )

const click = async (el: HTMLElement) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
}

beforeAll(async () => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  await i18n.changeLanguage('en-US')
})

afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('Review 队列筛选下拉（有数据，en-US）', () => {
  it('两个下拉的全部选项渲染英文文案，不出现 review. 前缀原始 key', async () => {
    expect(await i18n.t('review:manage.allTypes')).toBe('All types')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(createElement(ReviewManagePage))
    })

    // 先证明队列有数据（卡片渲染），再检查筛选下拉
    expect(container.textContent).toContain('E2E Pending Agent')

    // 收起态：当前选中项已经是译好的文案
    expect(typeTrigger().textContent).toContain('All types')
    expect(statusTrigger().textContent).toContain('Pending')
    expect(container.textContent).not.toMatch(/review\.(manage|kinds)\./)

    // 展开类型下拉：7 个选项全部是英文标签
    await click(typeTrigger())
    expect(openLabels(typeTrigger())).toEqual(['All types', 'Node', 'Resource', 'Agent', 'Knowledge', 'Skill', 'Workflow'])
    expect(container.innerHTML).not.toMatch(/review\.(manage|kinds)\./)

    // 展开状态下拉：3 个选项全部是英文标签
    await click(statusTrigger())
    expect(openLabels(statusTrigger())).toEqual(['Pending', 'Rejected', 'Approved'])
    expect(container.innerHTML).not.toMatch(/review\.(manage|kinds)\./)
  })
})
