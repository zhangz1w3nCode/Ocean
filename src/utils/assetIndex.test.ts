import { describe, expect, it } from 'vitest'
import {
  assetIndexErrorText,
  assetIndexDirtyLine,
  assetIndexProgressPercent,
  assetIndexSourceLine,
  assetIndexStatusLine,
  formatIndexTimestamp,
  mergeAssetIndexEnabled,
  parseAssetIndexStatus,
  readAssetIndexEnabled,
  type AssetIndexTranslate,
} from './assetIndex'

// 用真实 zh-CN settings 词典做断言：文案与产品一致，而不是自造字符串。
import zhSettings from '../i18n/locales/zh-CN/settings.json'

const lookup = (key: string): string | undefined => {
  const parts = key.split('.')
  let node: any = zhSettings
  for (const part of parts) {
    if (!node || typeof node !== 'object') return undefined
    node = node[part]
  }
  return typeof node === 'string' ? node : undefined
}

const t: AssetIndexTranslate = (key, options) => {
  const template = lookup(key)
  if (template === undefined) return key
  if (!options) return template
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, name) => String(options[name] ?? ''))
}

const status = (patch: Partial<ReturnType<typeof parseAssetIndexStatus>>) => ({
  enabled: true,
  state: 'idle' as const,
  processed: 0,
  total: 0,
  assetCount: 0,
  edgeCount: 0,
  builtAt: null,
  sizeBytes: 0,
  errorCode: null,
  errorDetail: null,
  sourceCommit: null,
  sourceBranch: null,
  sourceFetchedAt: null,
  sourceMode: null,
  dirtyWorktreeCount: 0,
  ...patch,
})

describe('general.json 的 assetIndex 开关', () => {
  it('缺失/畸形按关闭处理，只有 enabled===true 才算开启', () => {
    expect(readAssetIndexEnabled(undefined)).toBe(false)
    expect(readAssetIndexEnabled({})).toBe(false)
    expect(readAssetIndexEnabled({ assetIndex: null })).toBe(false)
    expect(readAssetIndexEnabled({ assetIndex: { enabled: 'true' } })).toBe(false)
    expect(readAssetIndexEnabled({ assetIndex: { enabled: true } })).toBe(true)
  })

  it('merge 保留 language / webServerEnabled / reference.* / assetIndex 兄弟键', () => {
    const before = {
      language: 'en-US',
      webServerEnabled: true,
      reference: { graphDepth: 2, index: { lastRunAt: '2026-12-28T00:00:00.000Z' } },
      assetIndex: { enabled: false, extra: 1 },
    }
    const merged = mergeAssetIndexEnabled(before, true)
    expect(merged).toEqual({
      language: 'en-US',
      webServerEnabled: true,
      reference: { graphDepth: 2, index: { lastRunAt: '2026-12-28T00:00:00.000Z' } },
      assetIndex: { enabled: true, extra: 1 },
    })
    expect(before.assetIndex.enabled).toBe(false)
    expect(mergeAssetIndexEnabled(null, false)).toEqual({ assetIndex: { enabled: false } })
  })
})

describe('parseAssetIndexStatus', () => {
  it('合法形状被规范化；非法 state 返回 null', () => {
    expect(parseAssetIndexStatus({ enabled: true, state: 'ready', assetCount: 12.9, builtAt: '2026-12-29T01:02:03.000Z' }))
      .toMatchObject({ enabled: true, state: 'ready', assetCount: 12, builtAt: '2026-12-29T01:02:03.000Z' })
    expect(parseAssetIndexStatus({
      state: 'ready',
      sourceCommit: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
      sourceBranch: 'main',
      sourceFetchedAt: '2026-12-29T01:02:03.000Z',
      sourceMode: 'remote-ref',
      dirtyWorktreeCount: 3,
    })).toMatchObject({
      sourceCommit: 'abcdef0123456789abcdef0123456789abcdef01',
      sourceBranch: 'main',
      sourceFetchedAt: '2026-12-29T01:02:03.000Z',
      sourceMode: 'remote-ref',
      dirtyWorktreeCount: 3,
    })
    expect(parseAssetIndexStatus({ state: 'weird' })).toBeNull()
    expect(parseAssetIndexStatus(null)).toBeNull()
    expect(parseAssetIndexStatus({ state: 'ready', assetCount: -5, builtAt: 'nope' }))
      .toMatchObject({ assetCount: 0, builtAt: null })
  })
})

describe('状态行与进度', () => {
  it('未构建 / 构建中 / 已就绪 / 失败 四态文案', () => {
    expect(assetIndexStatusLine(t, null)).toBe('索引状态不可用')
    expect(assetIndexStatusLine(t, status({ state: 'idle', enabled: false }))).toBe('未构建')
    expect(assetIndexStatusLine(t, status({ state: 'building', processed: 1200, total: 6000 })))
      .toBe('构建中 · 已处理 1,200 / 6,000')
    expect(assetIndexStatusLine(t, status({ state: 'building', processed: 40, total: 0 })))
      .toBe('构建中 · 已处理 40')

    // 时间按本地时区展示：用本地构造的 Date，断言不依赖测试机时区
    const ready = status({ state: 'ready', assetCount: 6000, builtAt: new Date(2026, 11, 29, 1, 2, 3).toISOString() })
    expect(assetIndexStatusLine(t, ready)).toBe('已就绪 · 6,000 个资产 · 2026-12-29 01:02')
    expect(assetIndexStatusLine(t, status({ state: 'ready', assetCount: 0 }))).toBe('已就绪 · 0 个资产')

    expect(assetIndexStatusLine(t, status({ state: 'failed', errorCode: 'corrupt' }))).toBe('失败 · 索引文件损坏，请重新构建')
    expect(assetIndexStatusLine(t, status({ state: 'failed', errorCode: 'build-failed', errorDetail: 'ENOSPC' })))
      .toBe('失败 · 构建失败')
  })

  it('未知错误码退化到技术细节，再退化到通用文案', () => {
    expect(assetIndexErrorText(t, status({ state: 'failed', errorCode: 'boom', errorDetail: 'stack' }))).toBe('stack')
    expect(assetIndexErrorText(t, status({ state: 'failed', errorCode: 'boom' }))).toBe('未知错误')
  })

  it('进度百分比只用真实 processed/total', () => {
    expect(assetIndexProgressPercent(null)).toBe(0)
    expect(assetIndexProgressPercent(status({ state: 'ready', assetCount: 10 }))).toBe(0)
    expect(assetIndexProgressPercent(status({ state: 'building', processed: 0, total: 0 }))).toBe(0)
    expect(assetIndexProgressPercent(status({ state: 'building', processed: 1, total: 3 }))).toBe(33)
    expect(assetIndexProgressPercent(status({ state: 'building', processed: 9, total: 3 }))).toBe(100)
  })

  it('远端 commit、local-head、worktree 三种数据源与 dirty 提示均可见', () => {
    const sha = 'abcdef0123456789abcdef0123456789abcdef01'
    const remote = status({
      state: 'ready',
      assetCount: 3,
      sourceCommit: sha,
      sourceBranch: 'ocean-assets',
      sourceFetchedAt: new Date(2026, 11, 29, 3, 4, 5).toISOString(),
      sourceMode: 'remote-ref',
    })
    expect(assetIndexStatusLine(t, remote)).toContain('基于 abcdef0 · ocean-assets · 同步 2026-12-29 03:04')
    expect(assetIndexDirtyLine(t, status({ ...remote, dirtyWorktreeCount: 3 })))
      .toBe('工作树有 3 处未提交改动，未进入索引')

    const local = status({ state: 'ready', sourceCommit: sha, sourceBranch: 'main', sourceMode: 'local-head' })
    expect(assetIndexSourceLine(t, local)).toBe('基于 abcdef0 · main · 未同步远端（使用本地 HEAD）')

    const worktree = status({ state: 'ready', sourceMode: 'worktree', dirtyWorktreeCount: 2 })
    expect(assetIndexSourceLine(t, worktree)).toBe('使用工作树（资产仓库不可用，未同步远端）')
    expect(assetIndexDirtyLine(t, worktree)).toBe('资产仓库不可用，工作树改动已包含在索引中')
  })

  it('时间格式化输出 yyyy-mm-dd hh:mm，非法值返回 null', () => {
    expect(formatIndexTimestamp('2026-12-29T01:02:03.000Z')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(formatIndexTimestamp(null)).toBeNull()
    expect(formatIndexTimestamp('nope')).toBeNull()
  })
})
