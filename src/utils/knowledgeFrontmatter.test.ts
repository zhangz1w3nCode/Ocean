import { describe, expect, it } from 'vitest'
import { stripKnowledgeStatusLine } from './knowledgeFrontmatter'

describe('stripKnowledgeStatusLine（知识目录保存时的惰性清理）', () => {
  it('删除 status 行，其余字段与注释逐字保留', () => {
    const before = [
      '---',
      'name: foo',
      'domain: entities',
      '# 保留注释',
      'status: pending',
      'reviewStatus: approved',
      '---',
      '',
    ].join('\n')
    const after = stripKnowledgeStatusLine(before)
    expect(after).not.toMatch(/^status:/m)
    expect(after).toContain('name: foo')
    expect(after).toContain('domain: entities')
    expect(after).toContain('# 保留注释')
    expect(after).toContain('reviewStatus: approved')
    expect(after.startsWith('---\n')).toBe(true)
    expect(after.endsWith('---\n')).toBe(true)
  })

  it('没有 status 行时返回原文（不做任何改动）', () => {
    const raw = '---\nname: foo\nreviewStatus: approved\n---\n\n正文 status: pending\n'
    expect(stripKnowledgeStatusLine(raw)).toBe(raw)
  })

  it('缩进的 status 不是 frontmatter 顶层 key，不被误删', () => {
    const raw = '---\nname: foo\npi:\n  status: pending\n---\n\n正文\n'
    expect(stripKnowledgeStatusLine(raw)).toBe(raw)
  })

  it('无 frontmatter 时原样返回', () => {
    expect(stripKnowledgeStatusLine('')).toBe('')
    expect(stripKnowledgeStatusLine('正文\nstatus: pending\n')).toBe('正文\nstatus: pending\n')
  })

  it('带 frontmatter 的文件只清理 YAML 头内部，正文里的 status 行不受影响', () => {
    const raw = '---\nname: foo\nstatus: pending\n---\n\n正文\nstatus: pending\n'
    expect(stripKnowledgeStatusLine(raw)).toBe('---\nname: foo\n---\n\n正文\nstatus: pending\n')
  })
})