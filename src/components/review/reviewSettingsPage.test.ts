import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import type { ReviewGitStatus } from '../../types'

// zustand 的 SSR 快照固定取 initial state，setState 不影响 renderToString：
// 这里用可变的 status 替身直接喂给设置页，验证首次同步 / 已同步 / 错误三态下的按钮文案与禁用。
const state: { status: ReviewGitStatus } = {
  status: {
    managed: true,
    branch: 'ocean-assets',
    hasCommits: true,
    pendingCommits: 0,
    pendingReviews: 0,
    legacyKnowledgeRepo: false,
    syncState: 'first',
    syncBranch: 'ocean-assets',
  },
}

vi.mock('../../stores/reviewStore', () => ({
  useReviewStore: () => ({ status: state.status, loading: false, load: async () => {} }),
}))

import { ReviewSettingsPage } from '../../pages/ReviewSettingsPage'

// Modal（同步确认弹窗）用 window.innerWidth/innerHeight 计算初始尺寸（SSR 无 DOM），这里给最小桩
;(globalThis as unknown as { window: unknown }).window = { innerWidth: 1200, innerHeight: 800 }

// React SSR 在相邻文本节点之间插入 <!-- -->，断言前去掉便于按可读文案匹配
const render = (): string => renderToString(createElement(ReviewSettingsPage)).replace(/<!-- -->/g, '')

const buttonHtml = (html: string, label: string): string => {
  let from = 0
  while (from < html.length) {
    const at = html.indexOf(label, from)
    if (at < 0) return ''
    const start = html.lastIndexOf('<button', at)
    const openEnd = start >= 0 ? html.indexOf('>', start) : -1
    const close = html.indexOf('</button>', at)
    if (start >= 0 && openEnd > start && openEnd < at && close > at) {
      return html.slice(start, close + '</button>'.length)
    }
    from = at + label.length
  }
  return ''
}

describe('同步资产卡片：首次同步门禁的按钮状态', () => {
  beforeEach(() => {
    state.status = {
      managed: true,
      branch: 'ocean-assets',
      hasCommits: true,
      pendingCommits: 0,
      pendingReviews: 0,
      legacyKnowledgeRepo: false,
      syncState: 'first',
      syncBranch: 'ocean-assets',
    }
  })

  it('first：按钮「同步资产」可点，提示当前分支尚未同步', () => {
    const html = render()
    expect(html).toContain('尚未同步')
    const btn = buttonHtml(html, '同步资产')
    expect(btn).toContain('>同步资产<')
    expect(btn).not.toMatch(/\sdisabled=""/)
    expect(html).not.toContain('之后的新资产请走正常审核')
    // 同步预览已移进弹窗：未读到 plan（同步计划）时卡片里不得平铺预览内容或「确认同步 / 取消」按钮
    expect(html).not.toContain('确认同步：共')
    expect(html).not.toContain('确认后将直接提交进托管分支')
    expect(html).not.toContain('确认同步资产')
    expect(html).not.toMatch(/<button[^>]*>确认同步<\/button>/)
  })

  it('synced：按钮「已同步」禁用，卡片说明完成首次同步的分支', () => {
    state.status = {
      ...state.status,
      syncState: 'synced',
      syncBranch: 'ocean-assets',
    }
    const html = render()
    expect(html).toContain('已在 ocean-assets 完成首次同步')
    const btn = buttonHtml(html, '已同步')
    expect(btn).toContain('>已同步<')
    expect(btn).toMatch(/\sdisabled=""/)
    // 同步资产按钮自身变成「已同步」：除卡片标题外不应再有「同步资产」按钮
    expect(html).not.toMatch(/<button[^>]*>同步资产<\/button>/)
  })

  it('unmanaged / error：按钮禁用并给出原因', () => {
    state.status = {
      ...state.status,
      managed: false,
      branch: null,
      syncState: 'unmanaged',
      syncBranch: '',
    }
    const unmanagedHtml = render()
    expect(unmanagedHtml).toContain('开启托管后才能同步资产')
    expect(buttonHtml(unmanagedHtml, '同步资产')).toMatch(/\sdisabled=""/)

    state.status = {
      ...state.status,
      managed: true,
      syncState: 'error',
      syncError: '无法读取分支 ocean-assets 的根提交',
    }
    const errorHtml = render()
    expect(errorHtml).toContain('同步状态校验失败，无法同步资产：无法读取分支 ocean-assets 的根提交')
    expect(buttonHtml(errorHtml, '同步资产')).toMatch(/\sdisabled=""/)
  })
})
