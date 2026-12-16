import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import type { AssetKind, ReviewSyncKindCount, ReviewSyncPlan } from '../../types'

import { SyncAssetsPreviewModal } from './SyncAssetsPreviewModal'

// Modal 用 window.innerWidth/innerHeight 计算初始尺寸（SSR 无 DOM），这里给最小桩
;(globalThis as unknown as { window: unknown }).window = { innerWidth: 1200, innerHeight: 800 }

// React SSR 在相邻文本节点之间插入 <!-- -->，断言前去掉便于按可读文案匹配
const render = (props: Parameters<typeof SyncAssetsPreviewModal>[0]): string =>
  renderToString(createElement(SyncAssetsPreviewModal, props)).replace(/<!-- -->/g, '')

const emptyCount = (kind: AssetKind): ReviewSyncKindCount => ({
  kind, total: 0, untracked: 0, modified: 0, normalize: 0, unchanged: 0,
})

const plan: ReviewSyncPlan = {
  success: true,
  counts: {
    nodes: { kind: 'nodes', total: 3, untracked: 1, modified: 1, normalize: 2, unchanged: 1 },
    resources: emptyCount('resources'),
    agents: { kind: 'agents', total: 5, untracked: 5, modified: 0, normalize: 5, unchanged: 0 },
    knowledges: emptyCount('knowledges'),
    skills: emptyCount('skills'),
    workflows: emptyCount('workflows'),
  },
  total: 8,
  untrackedFiles: ['nodes/巡检.md', 'agents/code-base-search.md'],
  modifiedFiles: ['nodes/巡检.md'],
  normalizeFiles: [
    { path: 'agents/code-base-search.md', kind: 'agents', name: 'code-base-search', fields: ['reviewStatus', 'reviewedAt'] },
    { path: 'nodes/巡检.md', kind: 'nodes', name: '巡检', fields: ['reviewedAt'] },
  ],
  hasChanges: true,
  stalePending: 2,
  binaryFiles: ['resources/banner.png'],
  skipped: [
    { path: 'knowledges/instance/run-1/x.md', kind: 'knowledges', reason: 'instance' },
    { path: 'nodes/.DS_Store', kind: 'nodes', reason: 'ds-store' },
  ],
  skippedCounts: { instance: 1, 'git-dir': 0, 'ds-store': 1, 'review-meta': 0, 'outside-snapshot': 0 },
  syncState: 'first',
  syncBranch: 'ocean-assets',
}

const noop = () => {}

describe('SyncAssetsPreviewModal：同步确认弹窗内容', () => {
  it('isOpen=true 时渲染弹窗标题与完整预览（计数 / 文件清单 / 待审 / 被排除 / 琥珀色提示 / 按钮）', () => {
    const html = render({ isOpen: true, plan, syncing: false, onCancel: noop, onConfirm: noop })

    expect(html).toContain('确认同步资产')
    expect(html).toContain('确认同步：共 8 个资产文件，其中 2 个将补齐审核标记')

    // 有文件的类型逐行列出；计数为 0 的类型（资源）不出现
    expect(html).toContain('节点')
    expect(html).toContain('总数 3')
    expect(html).toContain('新增 1')
    expect(html).toContain('修改 1')
    expect(html).toContain('规范化 2')
    expect(html).toContain('无变化 1')
    expect(html).toContain('智能体')
    expect(html).toContain('总数 5')
    expect(html).not.toContain('>资源<')

    // 将补齐审核标记的文件（路径 + 字段）
    expect(html).toContain('将补齐审核标记的文件:')
    expect(html).toContain('agents/code-base-search.md（reviewStatus、reviewedAt）')
    expect(html).toContain('nodes/巡检.md（reviewedAt）')

    // 新增（未跟踪）文件 / 已跟踪的改动文件（plan 原始分类，照实列出）
    expect(html).toContain('新增（未跟踪）文件: 2 个')
    expect(html).toContain('nodes/巡检.md')
    expect(html).toContain('agents/code-base-search.md')
    expect(html).toContain('已跟踪的改动文件: 1 个')

    // 二进制 / 非 UTF-8 文件
    expect(html).toContain('二进制 / 非 UTF-8 文件（不补审核标记，原样入库）: 1 个')
    expect(html).toContain('resources/banner.png')

    // 受影响的过期待审条目
    expect(html).toContain('受影响的过期待审条目: 2 条（只统计，不删除、不改写队列条目）')

    // 被排除的文件 + 原因汇总
    expect(html).toContain('被排除的文件（不写、不提交、不删除）: 2 个（instance 段 1、.DS_Store 1）')
    expect(html).toContain('knowledges/instance/run-1/x.md（instance 段）')
    expect(html).toContain('nodes/.DS_Store（.DS_Store）')

    // 琥珀色提示
    expect(html).toContain('确认后将直接提交进托管分支（不再逐条审核）。')

    // 按钮：取消 + 确认同步，非同步中不禁用
    expect(html).toContain('取消')
    expect(html).toContain('确认同步')
    expect(html).not.toContain('同步中...')
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>(取消|确认同步)<\/button>/)
  })

  it('syncing=true：确认按钮显示「同步中...」且两个按钮都禁用', () => {
    const html = render({ isOpen: true, plan, syncing: true, onCancel: noop, onConfirm: noop })
    expect(html).toContain('同步中...')
    expect(html).not.toMatch(/<button[^>]*>(?:<[^>]+>)*确认同步(?:<\/[^>]+>)*<\/button>/)
    const buttons = html.match(/<button[^>]*>.*?<\/button>/g) ?? []
    const busy = buttons.filter((b) => b.includes('取消') || b.includes('同步中...'))
    expect(busy.length).toBeGreaterThanOrEqual(2)
    for (const b of busy) expect(b).toMatch(/\sdisabled=""/)
  })

  it('isOpen=false：不渲染任何预览内容', () => {
    const html = render({ isOpen: false, plan, syncing: false, onCancel: noop, onConfirm: noop })
    expect(html).not.toContain('确认同步：共')
    expect(html).not.toContain('确认同步资产')
    expect(html).not.toContain('确认后将直接提交进托管分支')
  })

  it('清单不截断：超过 10 条时第 11 条及以后仍完整渲染（补齐审核标记 / 新增 / 改动 / 二进制 / 被排除）', () => {
    const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`)
    const bigPlan: ReviewSyncPlan = {
      ...plan,
      total: 25,
      normalizeFiles: many(30, 'agents/a').map((p) => ({
        path: `${p}.md`, kind: 'agents' as const, name: p, fields: ['reviewStatus', 'reviewedAt'],
      })),
      untrackedFiles: many(12, 'agents/u').map((p) => `${p}.md`),
      modifiedFiles: many(12, 'nodes/m').map((p) => `${p}.md`),
      binaryFiles: many(11, 'resources/b'),
      skipped: many(30, 'knowledges/instance/s').map((p) => ({
        path: `${p}.md`, kind: 'knowledges' as const, reason: 'instance' as const,
      })),
      skippedCounts: { instance: 30, 'git-dir': 0, 'ds-store': 0, 'review-meta': 0, 'outside-snapshot': 0 },
    }
    const html = render({ isOpen: true, plan: bigPlan, syncing: false, onCancel: noop, onConfirm: noop })

    // 补齐审核标记：标题带计数，第 11 / 30 条都渲染，不再有「等 N 个文件」
    expect(html).toContain('将补齐审核标记的文件: 30 个')
    expect(html).toContain('agents/a10.md（reviewStatus、reviewedAt）')
    expect(html).toContain('agents/a11.md（reviewStatus、reviewedAt）')
    expect(html).toContain('agents/a30.md（reviewStatus、reviewedAt）')
    expect(html).not.toContain('等 30 个文件')

    // 新增（未跟踪）/ 已跟踪的改动
    expect(html).toContain('新增（未跟踪）文件: 12 个')
    expect(html).toContain('agents/u11.md')
    expect(html).toContain('agents/u12.md')
    expect(html).toContain('已跟踪的改动文件: 12 个')
    expect(html).toContain('nodes/m11.md')
    expect(html).toContain('nodes/m12.md')

    // 二进制
    expect(html).toContain('resources/b10')
    expect(html).toContain('resources/b11')
    expect(html).not.toContain('等 11 个文件')

    // 被排除：第 11 / 30 条都渲染
    expect(html).toContain('knowledges/instance/s10.md（instance 段）')
    expect(html).toContain('knowledges/instance/s11.md（instance 段）')
    expect(html).toContain('knowledges/instance/s30.md（instance 段）')
    expect(html).not.toContain('等 30 个文件')
  })

  it('大列表（250 个文件）全部渲染，列表各自在可滚动容器内（不靠截断）', () => {
    const many = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`)
    const hugePlan: ReviewSyncPlan = {
      ...plan,
      total: 250,
      normalizeFiles: many(250, 'agents/big').map((p) => ({
        path: `${p}.md`, kind: 'agents' as const, name: p, fields: ['reviewStatus'],
      })),
      untrackedFiles: many(250, 'nodes/big').map((p) => `${p}.md`),
      modifiedFiles: many(250, 'resources/big').map((p) => `${p}.md`),
      binaryFiles: many(250, 'resources/bin').map((p) => `${p}.bin`),
      skipped: many(250, 'knowledges/instance/big').map((p) => ({
        path: `${p}.md`, kind: 'knowledges' as const, reason: 'instance' as const,
      })),
      skippedCounts: { instance: 250, 'git-dir': 0, 'ds-store': 0, 'review-meta': 0, 'outside-snapshot': 0 },
    }
    const html = render({ isOpen: true, plan: hugePlan, syncing: false, onCancel: noop, onConfirm: noop })

    // 每个清单的第 250 条都在 HTML 里（没有 slice / 截断）
    expect(html).toContain('将补齐审核标记的文件: 250 个')
    expect(html).toContain('agents/big250.md（reviewStatus）')
    expect(html).toContain('新增（未跟踪）文件: 250 个')
    expect(html).toContain('nodes/big250.md')
    expect(html).toContain('已跟踪的改动文件: 250 个')
    expect(html).toContain('resources/big250.md')
    expect(html).toContain('resources/bin250.bin')
    expect(html).toContain('knowledges/instance/big250.md（instance 段）')
    expect(html).not.toContain('等 250 个文件')

    // 每个清单容器各自可纵向滚动（max-h-48 overflow-y-auto），不把弹窗撑爆
    const scrollContainers = html.match(/<ul[^>]*overflow-y-auto[^>]*>/g) ?? []
    expect(scrollContainers.length).toBe(5)
    for (const ul of scrollContainers) {
      expect(ul).toContain('max-h-48')
      expect(ul).toContain('pr-1')
    }
  })

  it('弹窗高度自适应：Modal 用 autoHeight（style height:auto + 视口高度上限），不再有固定 640 高', () => {
    const html = render({ isOpen: true, plan, syncing: false, onCancel: noop, onConfirm: noop })
    expect(html).toMatch(/style="[^"]*height:auto/)
    expect(html).toContain('max-height:calc(100vh - 64px)')
    expect(html).not.toContain('height:640px')
    // 内容区在 autoHeight 下自身可滚动
    expect(html).toContain('overflow-y-auto')
  })

  it('没有二进制 / 被排除 / 新增 / 改动文件时对应区块不渲染，计数为 0 的待审提示仍显示', () => {
    const minimal: ReviewSyncPlan = {
      ...plan,
      untrackedFiles: [],
      modifiedFiles: [],
      binaryFiles: [],
      skipped: [],
      skippedCounts: { instance: 0, 'git-dir': 0, 'ds-store': 0, 'review-meta': 0, 'outside-snapshot': 0 },
      stalePending: 0,
    }
    const html = render({ isOpen: true, plan: minimal, syncing: false, onCancel: noop, onConfirm: noop })
    expect(html).not.toContain('二进制 / 非 UTF-8 文件')
    expect(html).not.toContain('被排除的文件')
    expect(html).not.toContain('新增（未跟踪）文件')
    expect(html).not.toContain('已跟踪的改动文件')
    expect(html).toContain('受影响的过期待审条目: 0 条（只统计，不删除、不改写队列条目）')
  })
})
