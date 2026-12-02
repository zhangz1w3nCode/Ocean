import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { ReviewSidebar } from './ReviewSidebar'
import { ReviewCard, ReviewCommitCard } from './ReviewCard'
import { BinaryFilesNote, KeptFilesNote, ReviewDetailModal } from './ReviewDetailModal'
import { ReviewRejectModal } from './ReviewRejectModal'
import { ReviewManagePage } from '../../pages/ReviewManagePage'
import { ReviewSettingsPage } from '../../pages/ReviewSettingsPage'
import { AssetHistorySection } from './AssetHistorySection'

// Modal 用 window.innerWidth 计算初始尺寸（SSR 无 DOM），这里给最小桩
;(globalThis as unknown as { window: unknown }).window = { innerWidth: 1200, innerHeight: 800 }

const entry = {
  kind: 'nodes' as const,
  name: '巡检',
  timestamp: '1733901234567',
  status: 'pending' as const,
  primaryRelPath: '巡检.md',
  files: [{ relPath: '巡检.md', content: 'x' }],
  source: 'update' as const,
}

// 渲染冒烟：只验证组件树能渲染（zustand 在 SSR 下读 initial state，
// 所以这里断言的都是未托管默认态；托管态的交互由 filters/reviewGit 单测与手工验收覆盖）
describe('review UI 渲染冒烟（默认 store 状态）', () => {
  it('侧栏 / 卡片 / 提交卡片', () => {
    expect(renderToString(createElement(ReviewSidebar))).toContain('审核管理')
    const card = renderToString(createElement(ReviewCard, { entry }))
    expect(card).toContain('巡检')
    expect(card).toContain('待审核')
    const commit = renderToString(createElement(ReviewCommitCard, {
      commit: { hash: 'abc1234', date: '2026-12-01T10:00:00+08:00', message: 'feat(nodes): x', kind: 'nodes', name: '巡检' },
    }))
    expect(commit).toContain('abc1234')
  })

  it('管理页（未托管 → 引导态）与设置页（未托管）', () => {
    expect(renderToString(createElement(ReviewManagePage))).toContain('尚未开启资产 git 托管')
    const settings = renderToString(createElement(ReviewSettingsPage))
    expect(settings).toContain('资产 git 托管')
    expect(settings).toContain('托管分支')
    expect(settings).toContain('LLM 生成提交信息')
  })

  it('变更历史区块可渲染（SSR 下处于加载态；未托管的引导态由 E2E 覆盖）', () => {
    const html = renderToString(createElement(AssetHistorySection, { kind: 'nodes', name: '示例节点' }))
    expect(html).toContain('正在读取变更历史')
  })

  it('详情弹窗与拒绝弹窗', () => {
    const detail = renderToString(createElement(ReviewDetailModal, {
      isOpen: true, onClose: () => {}, entry, onApprove: () => {}, onReject: () => {},
    }))
    expect(detail).toContain('变更对比')
    const reject = renderToString(createElement(ReviewRejectModal, {
      isOpen: true, onClose: () => {}, onConfirm: () => {},
    }))
    expect(reject).toContain('拒绝原因')
  })

  it('二进制文件提示：标出「不参与 diff」并列出路径（P1-1）', () => {
    const note = renderToString(createElement(BinaryFilesNote, { files: ['logo.png', 'docs/manual.pdf'] }))
    expect(note).toContain('二进制文件（不参与 diff）')
    expect(note).toContain('logo.png')
    expect(note).toContain('docs/manual.pdf')
    // 没有二进制文件时不渲染占位
    expect(renderToString(createElement(BinaryFilesNote, { files: [] }))).toBe('')
  })

  it('未跟踪文件提示：说明「通过时保留（不删除）」并列出路径', () => {
    const note = renderToString(createElement(KeptFilesNote, { files: ['nodes/遗留.md'] }))
    expect(note).toContain('通过时保留（不删除）')
    expect(note).toContain('nodes/遗留.md')
    expect(renderToString(createElement(KeptFilesNote, { files: [] }))).toBe('')
  })
})
