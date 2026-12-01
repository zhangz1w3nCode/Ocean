import { describe, expect, it } from 'vitest'
import type { KnowledgeFile } from '../types'
import { filterKnowledgeFiles } from './knowledgeFilters'

function knowledge(overrides: Partial<KnowledgeFile> & { name: string }): KnowledgeFile {
  return {
    id: overrides.name,
    type: 'knowledge',
    summary: '',
    content: '',
    tags: [],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

describe('filterKnowledgeFiles（桌面知识列表唯一的过滤函数）', () => {
  it('线上知识全部可见：带旧 status: pending 的存量文件不再被过滤', () => {
    const legacy = { ...knowledge({ name: 'legacy' }), status: 'pending' } as unknown as KnowledgeFile
    const fresh = knowledge({ name: 'fresh' })
    expect(filterKnowledgeFiles([legacy, fresh], '').map((k) => k.name)).toEqual(['legacy', 'fresh'])
  })

  it('只排除全局索引 INDEX.md，与审核状态无关', () => {
    const index = { ...knowledge({ name: 'INDEX' }), status: 'validated' } as unknown as KnowledgeFile
    const item = knowledge({ name: 'item' })
    expect(filterKnowledgeFiles([index, item], '').map((k) => k.name)).toEqual(['item'])
  })

  it('只按搜索词匹配 name/summary/content/category/tags', () => {
    const files = [
      knowledge({ name: 'alpha', summary: '摘要' }),
      knowledge({ name: 'beta', content: '正文含关键词' }),
      knowledge({ name: 'gamma', category: 'backend/api' }),
      knowledge({ name: 'delta', tags: ['tag-关键词'] }),
      knowledge({ name: 'epsilon' }),
    ]
    expect(filterKnowledgeFiles(files, '关键词').map((k) => k.name)).toEqual(['beta', 'delta'])
    expect(filterKnowledgeFiles(files, 'backend').map((k) => k.name)).toEqual(['gamma'])
    expect(filterKnowledgeFiles(files, 'alpha').map((k) => k.name)).toEqual(['alpha'])
    expect(filterKnowledgeFiles(files, '摘要').map((k) => k.name)).toEqual(['alpha'])
  })

  it('空搜索词返回除 INDEX 外的全部知识', () => {
    const files = [
      knowledge({ name: 'a' }),
      knowledge({ name: 'b', summary: 'x' }),
    ]
    expect(filterKnowledgeFiles(files, '').map((k) => k.name)).toEqual(['a', 'b'])
  })
})