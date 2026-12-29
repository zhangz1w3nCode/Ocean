import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

// react-diff-viewer-continued 在 SSR 下只渲染空 tbody（行在客户端算），普通渲染断言看不到任何内容。
// 这里换成「把 props 原样打出来」的桩：审核 diff 的测试要断言的是**传给 diff 组件的
// oldValue/newValue**（也就是 stripReviewFields 之后的文本），以及 splitView / 容器 min-width
// （P3-2：容窄时必须走 unified），而不是组件内部排版。
vi.mock('react-diff-viewer-continued', async () => {
  const React = await import('react')
  type StubProps = {
    oldValue?: string
    newValue?: string
    splitView?: boolean
    hideSummary?: boolean
    showDiffOnly?: boolean
    styles?: { diffContainer?: { minWidth?: string | number } }
  }
  return {
    default: (props: StubProps) =>
      React.createElement(
        'pre',
        {
          'data-review-diff': 'stub',
          'data-split-view': String(props.splitView),
          'data-diff-container-min-width': String(props.styles?.diffContainer?.minWidth ?? ''),
          'data-hide-summary': String(props.hideSummary),
          'data-show-diff-only': String(props.showDiffOnly),
        },
        `${props.oldValue ?? ''}<<<DIFF>>>${props.newValue ?? ''}`,
      ),
  }
})

import { ReviewSidebar } from './ReviewSidebar'
import { ReviewCard, ReviewCommitCard } from './ReviewCard'
import { BinaryFilesNote, DeleteFilesNote, DIFF_SPLIT_MIN_WIDTH, FileListNote, KeptFilesNote, ReviewDetailModal, ReviewFileDiffView, shouldUseSplitView } from './ReviewDetailModal'
import { ReviewRejectModal } from './ReviewRejectModal'
import { ReviewManagePage } from '../../pages/ReviewManagePage'
import { ReviewSettingsPage } from '../../pages/ReviewSettingsPage'
import { AssetHistorySection } from './AssetHistorySection'
import { Modal, setLayout } from '../ui/Modal'
import { initI18n } from '../../i18n'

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
    // 引用影响只在审核详情加载：列表卡片不得触发 reference-impact 全量扫描。
    expect(card).not.toContain('正在读取已通过版本的引用关系')
    expect(card).not.toContain('本次变更影响')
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
    expect(detail).toContain('快照文件为空')
    const reject = renderToString(createElement(ReviewRejectModal, {
      isOpen: true, onClose: () => {}, onConfirm: () => {},
    }))
    expect(reject).toContain('拒绝原因')
  })

  // owner 反馈：附加说明块（二进制 / 已过时 / 保留 / 删除）出现时，写死 420px 的 diff 把
  // 弹窗 body 撑破，overflow-hidden 直接把下沿裁掉。守卫点：diff 容器不得再是固定高度，
  // 必须是 flex-1 + 最小高度；弹窗 body 必须可滚（不能是 overflow-hidden）。
  it('diff 区域高度自适应（不再写死 420px），弹窗 body 可滚不被裁', () => {
    const detail = renderToString(createElement(ReviewDetailModal, {
      isOpen: true, onClose: () => {}, entry, onApprove: () => {}, onReject: () => {},
    }))
    expect(detail).not.toContain('h-[420px]')
    expect(detail).toContain('relative flex min-h-[120px] flex-1')
    expect(detail).not.toContain('relative flex min-h-[120px] flex-1 overflow-hidden rounded-lg border border-gray-100')
    // Modal body：定高 + 可滚（overflow-y-auto），不是 overflow-hidden
    expect(detail).toContain('overflow-y-auto')
    expect(detail).not.toMatch(/flex-1 min-h-0 flex flex-col select-text overflow-hidden/)
  })

  // owner 反馈（第二轮）：body 可滚不能当解法——“能滚到”不等于“一打开就看得见 diff”。
  // 详情弹窗改为请求 min(视口高 - 80, 760)：SSR 桩视口 1200×800 → 720px（size="xl" 档位是 600）。
  it('审核详情弹窗请求更大初始高度（min(视口-80, 760)），其它弹窗档位不变', () => {
    const detail = renderToString(createElement(ReviewDetailModal, {
      isOpen: true, onClose: () => {}, entry, onApprove: () => {}, onReject: () => {},
    }))
    // 800 - 80 = 720，且小于 760 上限
    expect(detail).toContain('height:720px')
    // 没有用户持久化尺寸时，审核详情的新默认宽度是 1160（旧 xl 是 672）
    expect(detail).toContain('width:1160px')
    // 没改 size 档位，也没打开 autoHeight（autoHeight 会改 body overflow 语义）
    const reject = renderToString(createElement(ReviewRejectModal, {
      isOpen: true, onClose: () => {}, onConfirm: () => {},
    }))
    expect(reject).toContain('height:280px')
    expect(reject).not.toContain('height:720px')
  })

  it('初始宽度升级只命中旧默认 672，不覆盖用户手动宽度', () => {
    setLayout('review-width-legacy-test', {
      pos: { x: 10, y: 40 },
      dim: { width: 672, height: 720 },
    })
    const upgraded = renderToString(createElement(Modal, {
      isOpen: true,
      onClose: () => {},
      title: '',
      layoutKey: 'review-width-legacy-test',
      size: 'xl',
      initialWidth: 1160,
      initialMaxHeight: 760,
      children: createElement('div', null, 'content'),
    }))
    expect(upgraded).toContain('width:1160px')

    setLayout('review-width-manual-test', {
      pos: { x: 10, y: 40 },
      dim: { width: 900, height: 720 },
    })
    const preserved = renderToString(createElement(Modal, {
      isOpen: true,
      onClose: () => {},
      title: '',
      layoutKey: 'review-width-manual-test',
      size: 'xl',
      initialWidth: 1160,
      initialMaxHeight: 760,
      children: createElement('div', null, 'content'),
    }))
    expect(preserved).toContain('width:900px')
    expect(preserved).not.toContain('width:1160px')
  })

  it('基线已过时（stale）：卡片与详情都标「已过时」并给原因（不是静默禁用通过）', () => {    const staleEntry = { ...entry, stale: true }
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

  it('二进制文件提示：标出「不参与 diff」，折叠只露首个文件名，展开后列全（P1-1）', () => {
    const collapsed = renderToString(createElement(BinaryFilesNote, { files: ['logo.png', 'docs/manual.pdf'] }))
    expect(collapsed).toContain('二进制文件（不参与 diff）')
    expect(collapsed).toContain('logo.png')
    expect(collapsed).toContain('等 2 个')
    expect(collapsed).toContain('展开')
    expect(collapsed).toContain('aria-expanded="false"')
    // 没有二进制文件时不渲染占位
    expect(renderToString(createElement(BinaryFilesNote, { files: [] }))).toBe('')
  })

  it('未跟踪文件提示：说明「通过时保留（不删除）」并给出路径（单文件直接显示）', () => {
    const note = renderToString(createElement(KeptFilesNote, { files: ['nodes/遗留.md'] }))
    expect(note).toContain('通过时保留（不删除）')
    expect(note).toContain('nodes/遗留.md')
    // 单个文件没有可展开的内容，不渲染「展开」按钮
    expect(note).not.toContain('展开')
    expect(renderToString(createElement(KeptFilesNote, { files: [] }))).toBe('')
  })

  it('本次通过会删除的文件：点「通过」之前就列出（P1-T3-1）', () => {
    const note = renderToString(createElement(DeleteFilesNote, { files: ['nodes/孤儿.md'] }))
    expect(note).toContain('本次通过会删除 1 个文件')
    expect(note).toContain('已跟踪、不在快照内')
    expect(note).toContain('nodes/孤儿.md')
    // 没有删除时不渲染占位
    expect(renderToString(createElement(DeleteFilesNote, { files: [] }))).toBe('')
  })

  // 过时条目（基线已落后）：现在通过会被后端拒绝，删除只会在 --force 强过时发生。
  // 桌面端经 review i18n 使用独立措辞；CLI 仍保留 deletedFilesSummary，两者语义一致。
  it('过时条目的删除提示：写明「通过会被拒绝 / 仅 --force 才会删」', () => {
    const stale = renderToString(createElement(DeleteFilesNote, { files: ['nodes/局部2.md'], stale: true }))
    expect(stale).toContain('该条目已过时')
    expect(stale).toContain('通过会被拒绝')
    expect(stale).toContain('--force')
    expect(stale).toContain('将删除 1 个文件')
    expect(stale).toContain('nodes/局部2.md')
    expect(stale).not.toContain('本次通过会删除')
    // 非 stale 时不带这个限定语（默认值 false，调用方漏传也不会误报「已过时」）
    const normal = renderToString(createElement(DeleteFilesNote, { files: ['nodes/局部2.md'] }))
    expect(normal).toContain('本次通过会删除')
    expect(normal).not.toContain('已过时')
  })

  it('删除提示跟随 en-US / zh-CN 本地化，普通与 stale 都不漏中文、冒号为 ASCII', async () => {
    await initI18n('en-US')
    try {
      const normalOne = renderToString(createElement(DeleteFilesNote, { files: ['nodes/a.md'] }))
      const normalTwo = renderToString(createElement(DeleteFilesNote, { files: ['nodes/a.md', 'nodes/b.md'] }))
      const staleOne = renderToString(createElement(DeleteFilesNote, { files: ['nodes/a.md'], stale: true }))
      const staleTwo = renderToString(createElement(DeleteFilesNote, { files: ['nodes/a.md', 'nodes/b.md'], stale: true }))
      expect(normalOne).toContain('Approval will delete 1 file (tracked, outside the snapshot):')
      expect(normalTwo).toContain('Approval will delete 2 files (tracked, outside the snapshot):')
      expect(staleOne).toContain('This entry is stale; approval will be rejected. With --force, 1 file will be deleted (tracked, outside the snapshot):')
      expect(staleTwo).toContain('This entry is stale; approval will be rejected. With --force, 2 files will be deleted (tracked, outside the snapshot):')
      for (const html of [normalOne, normalTwo, staleOne, staleTwo]) {
        expect(html).not.toContain('本次通过会删除')
        expect(html).not.toContain('该条目已过时')
        expect(html).not.toContain('通过会被拒绝')
        expect(html).not.toContain('）：')
      }
    } finally {
      await initI18n('zh-CN')
    }

    const zhNormal = renderToString(createElement(DeleteFilesNote, { files: ['nodes/a.md'] }))
    const zhStale = renderToString(createElement(DeleteFilesNote, { files: ['nodes/a.md'], stale: true }))
    expect(zhNormal).toContain('本次通过会删除 1 个文件（已跟踪、不在快照内）:')
    expect(zhStale).toContain('该条目已过时，通过会被拒绝；若用 --force 强制通过，将删除 1 个文件（已跟踪、不在快照内）:')
    expect(zhNormal).not.toContain('）：')
    expect(zhStale).not.toContain('）：')
  })

  // 提示块单行摘要（弹窗高度有限，多块提示会把 diff 挤没）：折叠只看一行，展开必须能看全。
  it('提示块折叠/展开：多文件折叠为一行摘要，展开后完整清单都不少', () => {
    const files = ['instance/run.json', 'references/r.md', 'scripts/c.mjs']
    const collapsed = renderToString(createElement(FileListNote, { tone: 'neutral', summary: '3 个文件不在快照内：', files }))
    expect(collapsed).toContain('展开')
    expect(collapsed).toContain('instance/run.json')
    expect(collapsed).toContain('等 3 个')
    for (const f of files.slice(1)) expect(collapsed).not.toContain(f)

    const expanded = renderToString(createElement(FileListNote, { tone: 'neutral', summary: '3 个文件不在快照内：', files, defaultExpanded: true }))
    expect(expanded).toContain('收起')
    expect(expanded).toContain('aria-expanded="true"')
    for (const f of files) expect(expanded).toContain(f)
  })

  it('审核 diff 输入不含审核字段（与 CLI 共用 stripReviewFields）', () => {
    const file = {
      path: '巡检.md',
      liveContent: '---\nname: 巡检\ndescription: 旧描述\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n正文\n',
      snapshotContent: '---\nname: 巡检\ndescription: 新描述\nreviewStatus: pending\n---\n\n正文\n',
      status: 'modified' as const,
      adds: 1,
      dels: 1,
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
      status: 'unchanged' as const,
      adds: 0,
      dels: 0,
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
      status: 'modified' as const,
      adds: 1,
      dels: 1,
    }
    const html = renderToString(createElement(ReviewFileDiffView, { file }))
    expect(html).toContain('新正文')
    expect(html).toContain('旧正文')
    expect(html).not.toContain('reviewStatus')
  })

  // P3-2：1280 窗口下审核详情弹窗内容区实测只有 622px（E2E 报告 §P3-2 的 DOM 实测值），
  // 该宽度下必须不再用 split，否则新增列（绿色）会落到可视区外。
  it('容器宽度决定 split / unified（P3-2）', () => {
    expect(DIFF_SPLIT_MIN_WIDTH).toBe(900)
    // 实测窄宽度（1280 窗口的弹窗内容区）→ unified
    expect(shouldUseSplitView(622)).toBe(false)
    expect(shouldUseSplitView(320)).toBe(false)
    expect(shouldUseSplitView(DIFF_SPLIT_MIN_WIDTH - 1)).toBe(false)
    // 宽绰时仍可 split
    expect(shouldUseSplitView(DIFF_SPLIT_MIN_WIDTH)).toBe(true)
    expect(shouldUseSplitView(1200)).toBe(true)
    // 未量到宽度（SSR / 首帧）不猜宽，按 unified 处理
    expect(shouldUseSplitView(null)).toBe(false)
  })

  it('默认（未量到宽度前）就是 unified，并关掉库自带的 table min-width:1000px', () => {
    const file = {
      path: 'meta-data/flow.json',
      liveContent: '{\n  "nodes": []\n}\n',
      snapshotContent: '{\n  "nodes": [\n    { "id": "n1" }\n  ]\n}\n',
      status: 'modified' as const,
      adds: 2,
      dels: 1,
    }
    const html = renderToString(createElement(ReviewFileDiffView, { file }))
    expect(html).toContain('data-split-view="false"')
    // 覆盖 diffContainer.minWidth —— 库默认 1000px 是本次溢出的直接原因
    expect(html).toContain('data-diff-container-min-width="unset"')
    // owner 要求：不要库自带变更统计条（绿色方块），也不要折叠块的 @@ 行。
    expect(html).toContain('data-hide-summary="true"')
    expect(html).toContain('data-show-diff-only="false"')
  })
})
