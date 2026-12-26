import { describe, expect, it } from 'vitest'
import { mergeNavOrder, type PageType } from './appStore'

const DEFAULTS: PageType[] = ['agents', 'skills', 'knowledges', 'reference-graph', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings']

describe('mergeNavOrder', () => {
  it('新增项按默认位置插入（审核在工作流之后），不是追加到末尾', () => {
    const saved: PageType[] = ['agents', 'skills', 'knowledges', 'workflows', 'tasks', 'codebases', 'resources', 'settings']
    const merged = mergeNavOrder(saved, DEFAULTS)
    expect(merged.indexOf('reference-graph')).toBe(merged.indexOf('knowledges') + 1)
    expect(merged.indexOf('review')).toBe(merged.indexOf('workflows') + 1)
    expect(merged).toHaveLength(DEFAULTS.length)
  })

  it('尊重用户自定义顺序', () => {
    const saved: PageType[] = ['settings', 'review', 'workflows', 'knowledges', 'skills', 'agents', 'tasks', 'codebases', 'resources', 'reference-graph']
    expect(mergeNavOrder(saved, DEFAULTS)).toEqual(saved)
  })

  it('丢弃未知项，补齐全部默认项', () => {
    const saved = ['tasks', 'unknown-page', 'agents'] as unknown as PageType[]
    const merged = mergeNavOrder(saved, DEFAULTS)
    expect(merged).not.toContain('unknown-page' as PageType)
    expect([...merged].sort()).toEqual([...DEFAULTS].sort())
    expect(merged[0]).toBe('tasks')
    expect(merged[1]).toBe('agents')
  })

  it('空保存顺序返回默认顺序', () => {
    expect(mergeNavOrder([], DEFAULTS)).toEqual(DEFAULTS)
  })
})
