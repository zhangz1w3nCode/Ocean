import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReviewFileDiff } from '../types'
import {
  CONTINUOUS_DIFF_MAX_FILES,
  CONTINUOUS_DIFF_MAX_TEXT_BYTES,
  REVIEW_DRAWER_MAX_WIDTH,
  REVIEW_SIDEBAR_DEFAULT_WIDTH,
  REVIEW_SIDEBAR_MAX_WIDTH,
  REVIEW_SIDEBAR_MIN_WIDTH,
  buildReviewFileListRows,
  buildReviewFileTreeRows,
  clampReviewSidebarWidth,
  getContinuousDiffGuard,
  persistReviewFileViewMode,
  persistReviewSidebarWidth,
  readReviewFileViewMode,
  readReviewSidebarWidth,
  reviewDrawerWidth,
  reviewFileStatusBadge,
  utf8ByteLength,
} from './reviewDiffNavigation'

afterEach(() => {
  vi.unstubAllGlobals()
})

const file = (
  path: string,
  overrides: Partial<ReviewFileDiff> = {},
): ReviewFileDiff => ({
  path,
  liveContent: 'old\n',
  snapshotContent: 'new\n',
  status: 'modified',
  adds: 1,
  dels: 1,
  ...overrides,
})

describe('review diff navigation', () => {
  it('List 显示完整路径；Tree 显示层级、目录聚合并可折叠', () => {
    const files = [
      file('SKILL.md', { adds: 2, dels: 1 }),
      file('references/guides/new.md', { status: 'added', adds: 5, dels: 0 }),
      file('references/old.md', { status: 'deleted', adds: 0, dels: 4 }),
      file('scripts/run.mjs', { status: 'unchanged', adds: 0, dels: 0 }),
    ]

    const list = buildReviewFileListRows(files)
    expect(list.map((row) => row.name)).toEqual([
      'references/guides/new.md',
      'references/old.md',
      'scripts/run.mjs',
      'SKILL.md',
    ])

    const tree = buildReviewFileTreeRows(files)
    expect(tree.map((row) => row.kind === 'directory' ? `${row.name}:${row.fileCount}` : row.name)).toEqual([
      'references:2',
      'guides:1',
      'new.md',
      'old.md',
      'scripts:1',
      'run.mjs',
      'SKILL.md',
    ])
    const references = tree.find((row) => row.kind === 'directory' && row.path === 'references')
    expect(references).toMatchObject({ fileCount: 2, adds: 5, dels: 4 })
    const guides = tree.find((row) => row.kind === 'directory' && row.path === 'references/guides')
    expect(guides).toMatchObject({ fileCount: 1, adds: 5, dels: 0 })

    const collapsed = buildReviewFileTreeRows(files, new Set(['references']))
    expect(collapsed.map((row) => row.path)).toEqual([
      'references',
      'scripts',
      'scripts/run.mjs',
      'SKILL.md',
    ])
    expect(collapsed.find((row) => row.path === 'references')).toMatchObject({
      kind: 'directory',
      collapsed: true,
      fileCount: 2,
      adds: 5,
      dels: 4,
    })
  })

  it('状态徽标：A/M/D/R/U/B', () => {
    expect(reviewFileStatusBadge(file('a', { status: 'added' })).code).toBe('A')
    expect(reviewFileStatusBadge(file('m', { status: 'modified' })).code).toBe('M')
    expect(reviewFileStatusBadge(file('d', { status: 'deleted' })).code).toBe('D')
    expect(reviewFileStatusBadge(file('r', { status: 'renamed' })).code).toBe('R')
    expect(reviewFileStatusBadge(file('u', { status: 'unchanged' })).code).toBe('U')
    expect(reviewFileStatusBadge(file('b', { binary: true })).code).toBe('B')
  })

  it('连续 diff 阈值严格大于才退回，并覆盖字节边界', () => {
    const twenty = Array.from({ length: CONTINUOUS_DIFF_MAX_FILES }, (_, i) => file(`f${i}.md`))
    expect(getContinuousDiffGuard(twenty)).toMatchObject({ allowed: true, fileCount: 20 })
    expect(getContinuousDiffGuard([...twenty, file('f20.md')])).toMatchObject({ allowed: false, reason: 'files' })

    expect(utf8ByteLength('a')).toBe(1)
    expect(utf8ByteLength('é')).toBe(2)
    expect(utf8ByteLength('中')).toBe(3)
    expect(utf8ByteLength('😀')).toBe(4)

    const exact = [file('exact.md', {
      liveContent: '',
      snapshotContent: 'a'.repeat(CONTINUOUS_DIFF_MAX_TEXT_BYTES),
    })]
    expect(getContinuousDiffGuard(exact)).toMatchObject({ allowed: true, textBytes: CONTINUOUS_DIFF_MAX_TEXT_BYTES })
    const over = [file('over.md', {
      liveContent: '',
      snapshotContent: 'a'.repeat(CONTINUOUS_DIFF_MAX_TEXT_BYTES + 1),
    })]
    expect(getContinuousDiffGuard(over)).toMatchObject({ allowed: false, reason: 'text' })
  })

  it('Tree/List 视图模式持久化；存储不可用时安全回退 tree', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    })
    expect(readReviewFileViewMode()).toBe('tree')
    persistReviewFileViewMode('list')
    expect(readReviewFileViewMode()).toBe('list')
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
    })
    expect(readReviewFileViewMode()).toBe('tree')
    expect(() => persistReviewFileViewMode('list')).not.toThrow()
  })

  it('左栏宽度默认 220、clamp 160–420、持久化，抽屉宽度封顶 270', () => {
    expect(clampReviewSidebarWidth(undefined)).toBe(REVIEW_SIDEBAR_DEFAULT_WIDTH)
    expect(clampReviewSidebarWidth(100)).toBe(REVIEW_SIDEBAR_MIN_WIDTH)
    expect(clampReviewSidebarWidth(500)).toBe(REVIEW_SIDEBAR_MAX_WIDTH)
    expect(clampReviewSidebarWidth(300.4)).toBe(300)
    expect(reviewDrawerWidth(360)).toBe(REVIEW_DRAWER_MAX_WIDTH)
    expect(reviewDrawerWidth(190)).toBe(190)

    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    })
    expect(readReviewSidebarWidth()).toBe(REVIEW_SIDEBAR_DEFAULT_WIDTH)
    expect(persistReviewSidebarWidth(505)).toBe(REVIEW_SIDEBAR_MAX_WIDTH)
    expect(readReviewSidebarWidth()).toBe(REVIEW_SIDEBAR_MAX_WIDTH)
    expect(persistReviewSidebarWidth(120)).toBe(REVIEW_SIDEBAR_MIN_WIDTH)
    expect(readReviewSidebarWidth()).toBe(REVIEW_SIDEBAR_MIN_WIDTH)
  })
})
