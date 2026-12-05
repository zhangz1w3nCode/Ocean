import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

// react-diff-viewer-continued 在 SSR 下只渲染空 tbody（行在客户端算），普通渲染断言看不到任何内容。
// 这里换成「把 props 原样打出来」的桩：审核 diff 的测试要断言的是**传给 diff 组件的
// oldValue/newValue**（也就是 stripReviewFields 之后的文本），而不是组件内部排版。
vi.mock('react-diff-viewer-continued', async () => {
  const React = await import('react')
  return {
    default: (props: { oldValue?: string; newValue?: string }) =>
      React.createElement('pre', { 'data-review-diff': 'stub' }, `${props.oldValue ?? ''}<<<DIFF>>>${props.newValue ?? ''}`),
  }
})

import { ReviewSidebar } from './ReviewSidebar'
import { ReviewCard, ReviewCommitCard } from './ReviewCard'
import { BinaryFilesNote, KeptFilesNote, ReviewDetailModal, ReviewFileDiffView } from './ReviewDetailModal'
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

  it('基线已过时（stale）：卡片与详情都标「已过时」并给原因（不是静默禁用通过）', () => {
    const staleEntry = { ...entry, stale: true }
    const card = renderToString(createElement(ReviewCard, { entry: staleEntry }))
    expect(card).toContain('已过时')
    expect(card).toContain('待审核')
    // 未过时的卡片不出现这个标识
    expect(renderToString(createElement(ReviewCard, { entry }))).not.toContain('已过时')

    const detail = renderToString(createElement(ReviewDetailModal, {
      isOpen: true, onClose: () => {}, entry: staleEntry, onApprove: () => {}, onReject: () => {},
    }))
    expect(detail).toContain('已过时')
    expect(detail).toContain('回退到旧版本')
    // 通过按钮不被禁用（点下去用后端原文错误告知原因）
    expect(detail).toContain('通过')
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

  it('审核 diff 输入不含审核字段（与 CLI 共用 stripReviewFields）', () => {
    const file = {
      path: '巡检.md',
      liveContent: '---\nname: 巡检\ndescription: 旧描述\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n正文\n',
      snapshotContent: '---\nname: 巡检\ndescription: 新描述\nreviewStatus: pending\n---\n\n正文\n',
    }
    const html = renderToString(createElement(ReviewFileDiffView, { file }))
    // 审核字段不能出现在 diff 输入里（否则 pending → approved 会淹没真实变更）
    expect(html).not.toContain('reviewStatus')
    expect(html).not.toContain('reviewedAt')
    // 真实元信息变更必须保留
    expect(html).toContain('旧描述')
    expect(html).toContain('新描述')
  })

  it('只改审核字段时 diff 显示「无内容变化（仅审核字段变化）」', () => {
    const file = {
      path: '巡检.md',
      liveContent: '---\nname: 巡检\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n正文\n',
      snapshotContent: '---\nname: 巡检\nreviewStatus: pending\n---\n\n正文\n',
    }
    const html = renderToString(createElement(ReviewFileDiffView, { file }))
    expect(html).toContain('无内容变化（仅审核字段变化）')
    expect(html).not.toContain('reviewStatus')
  })

  it('正文变更：diff 里能看到新增行', () => {
    const file = {
      path: '巡检.md',
      liveContent: '---\nname: 巡检\nreviewStatus: approved\n---\n\n旧正文\n',
      snapshotContent: '---\nname: 巡检\nreviewStatus: pending\n---\n\n新正文\n',
    }
    const html = renderToString(createElement(ReviewFileDiffView, { file }))
    expect(html).toContain('新正文')
    expect(html).toContain('旧正文')
    expect(html).not.toContain('reviewStatus')
  })
})
