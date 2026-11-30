import { describe, expect, it } from 'vitest'
import type { ReviewCommitEntry, ReviewEntry } from '../types'
import {
  buildPendingIndex,
  isValidRejectReason,
  entryFileCount,
  filterApprovedCommits,
  filterReviewEntries,
  formatRelativeTime,
  matchesQuery,
  pendingCountOf,
  reviewEntryKey,
} from './reviewFilters'

const entry = (overrides: Partial<ReviewEntry>): ReviewEntry => ({
  kind: 'nodes',
  name: 'n',
  timestamp: '1733901234567',
  status: 'pending',
  primaryRelPath: 'n.md',
  files: [{ relPath: 'n.md', content: '' }],
  source: 'update',
  ...overrides,
})

const commit = (overrides: Partial<ReviewCommitEntry>): ReviewCommitEntry => ({
  hash: 'abc1234',
  date: '2026-12-01T10:00:00+08:00',
  message: 'feat(nodes): n',
  kind: 'nodes',
  name: 'n',
  ...overrides,
})

describe('reviewFilters', () => {
  it('角标索引按 kind/name 聚合待审条数', () => {
    const index = buildPendingIndex([
      entry({ name: '巡检', timestamp: '1000' }),
      entry({ name: '巡检', timestamp: '1001' }),
      entry({ kind: 'knowledges', name: 'entities/foo', timestamp: '1002' }),
    ])
    expect(index).toEqual({ 'nodes/巡检': 2, 'knowledges/entities/foo': 1 })
    expect(pendingCountOf(index, 'nodes', '巡检')).toBe(2)
    expect(pendingCountOf(index, 'nodes', '不存在')).toBe(0)
    expect(reviewEntryKey('knowledge' as never, 'x')).toBe('knowledge/x')
  })

  it('待审按时间戳升序，支持类型与搜索筛选', () => {
    const entries = [
      entry({ name: 'b', timestamp: '2000' }),
      entry({ name: 'a', timestamp: '1000' }),
      entry({ kind: 'skills', name: 'code-review', timestamp: '3000' }),
    ]
    expect(filterReviewEntries(entries).map((e) => e.name)).toEqual(['a', 'b', 'code-review'])
    expect(filterReviewEntries(entries, { type: 'nodes' }).map((e) => e.name)).toEqual(['a', 'b'])
    expect(filterReviewEntries(entries, { query: 'code' }).map((e) => e.name)).toEqual(['code-review'])
    // 中文类型标签也参与搜索
    expect(filterReviewEntries(entries, { query: '技能' }).map((e) => e.name)).toEqual(['code-review'])
    // 拒绝原因参与搜索
    expect(filterReviewEntries(
      [entry({ name: 'x', status: 'rejected', reviewReason: '描述不清' })],
      { query: '描述' },
    )).toHaveLength(1)
  })

  it('已通过按 commit 时间倒序，支持类型与搜索筛选', () => {
    const commits = [
      commit({ hash: 'a1', name: 'old', date: '2026-11-01T10:00:00+08:00' }),
      commit({ hash: 'b2', name: 'new', date: '2026-12-01T10:00:00+08:00' }),
      commit({ hash: 'c3', kind: 'skills', name: 'sk', date: '2026-11-15T10:00:00+08:00' }),
    ]
    expect(filterApprovedCommits(commits).map((c) => c.name)).toEqual(['new', 'sk', 'old'])
    expect(filterApprovedCommits(commits, { type: 'skills' }).map((c) => c.name)).toEqual(['sk'])
    expect(filterApprovedCommits(commits, { query: 'b2' }).map((c) => c.name)).toEqual(['new'])
  })

  it('关键字匹配：空查询恒真、大小写不敏感', () => {
    expect(matchesQuery('', 'anything')).toBe(true)
    expect(matchesQuery('  ', 'anything')).toBe(true)
    expect(matchesQuery('ABC', 'xxabcxx')).toBe(true)
    expect(matchesQuery('abc', 'xxx')).toBe(false)
  })

  it('相对时间按区间给出中文文案，超 30 天显示日期', () => {
    const now = Date.parse('2026-12-01T12:00:00+08:00')
    expect(formatRelativeTime(now - 1000, now)).toBe('刚刚')
    expect(formatRelativeTime(now + 5000, now)).toBe('刚刚')
    expect(formatRelativeTime(now - 5 * 60 * 1000, now)).toBe('5 分钟前')
    expect(formatRelativeTime(now - 3 * 3600 * 1000, now)).toBe('3 小时前')
    expect(formatRelativeTime(now - 2 * 24 * 3600 * 1000, now)).toBe('2 天前')
    expect(formatRelativeTime(Date.parse('2026-01-02T00:00:00+08:00'), now)).toBe('2026/01/02')
    expect(formatRelativeTime('not-a-date', now)).toBe('-')
  })

  it('拒绝原因必须是非空白文本', () => {
    expect(isValidRejectReason('描述不清')).toBe(true)
    expect(isValidRejectReason('  有空格前后  ')).toBe(true)
    expect(isValidRejectReason('')).toBe(false)
    expect(isValidRejectReason('   ')).toBe(false)
    expect(isValidRejectReason('\n\t ')).toBe(false)
    expect(isValidRejectReason(null)).toBe(false)
    expect(isValidRejectReason(undefined)).toBe(false)
  })

  it('变更文件数', () => {
    expect(entryFileCount(entry({ files: [
      { relPath: 'WORKFLOW.md', content: '' },
      { relPath: 'meta-data/flow.json', content: '' },
    ] }))).toBe(2)
  })
})