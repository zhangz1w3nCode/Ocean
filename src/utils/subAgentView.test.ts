import { describe, expect, it } from 'vitest'
import { parseDocument } from 'yaml'
import { composeAgentView, buildSubAgentMarkdown } from './subAgentView'

describe('composeAgentView', () => {
  const nested = {
    name: 'demo',
    description: '描述',
    pi: { model: 'Alibaba/x', inheritSkills: true },
    claude: { model: 'sonnet', tools: 'Read' },
  }

  it('pi 侧返回共用字段与 pi 块', () => {
    const v = composeAgentView(nested, 'pi')
    expect(v.nested).toBe(true)
    expect(v.shared).toEqual({ name: 'demo', description: '描述' })
    expect(v.own).toEqual({ model: 'Alibaba/x', inheritSkills: true })
  })

  it('claude 侧返回共用字段与 claude 块', () => {
    const v = composeAgentView(nested, 'claude')
    expect(v.own).toEqual({ model: 'sonnet', tools: 'Read' })
  })

  it('扁平存量在 pi 侧暴露专有字段', () => {
    const flat = { name: 'demo', description: 'd', model: 'Alibaba/x', color: 'blue' }
    const v = composeAgentView(flat, 'pi')
    expect(v.nested).toBe(false)
    expect(v.shared).toEqual({ name: 'demo', description: 'd' })
    expect(v.own).toEqual({ model: 'Alibaba/x', color: 'blue' })
  })

  it('扁平存量在 claude 侧不暴露专有字段（读写对称）', () => {
    const flat = { name: 'demo', description: 'd', model: 'Alibaba/x', color: 'blue' }
    const v = composeAgentView(flat, 'claude')
    expect(v.nested).toBe(false)
    expect(v.shared).toEqual({ name: 'demo', description: 'd' })
    expect(v.own).toEqual({})
  })
})

describe('buildSubAgentMarkdown', () => {
  const baseDoc = {
    name: 'demo',
    description: '描述',
    pi: {
      model: 'Alibaba/old',
      fallbackModels: ['Alibaba/glm-5.2-fast-preview', 'Alibaba/glm-5.1'],
      inheritSkills: true,
    },
    claude: { model: 'sonnet', tools: 'Read' },
  }

  function parseFm(md: string): Record<string, any> {
    const m = md.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
    if (!m) throw new Error('invalid markdown')
    return parseDocument(m[1]).toJS() as Record<string, any>
  }

  it('pi 侧写入只改 pi 块，claude 块保留', () => {
    const md = buildSubAgentMarkdown(
      baseDoc,
      'pi',
      { name: 'demo', description: '新描述', own: { model: 'Alibaba/new' } },
      'new body',
    )
    const fm = parseFm(md)
    expect(fm.pi.model).toBe('Alibaba/new')
    expect(fm.pi.inheritSkills).toBe(true)
    expect(fm.pi.fallbackModels).toEqual(['Alibaba/glm-5.2-fast-preview', 'Alibaba/glm-5.1'])
    expect(fm.claude).toEqual({ model: 'sonnet', tools: 'Read' })
    expect(fm.description).toBe('新描述')
    expect(md).toContain('new body')
  })

  it('claude 侧写入只改 claude 块，pi 块保留', () => {
    const md = buildSubAgentMarkdown(
      baseDoc,
      'claude',
      { name: 'demo', description: '描述', own: { model: 'opus' } },
      'body',
    )
    const fm = parseFm(md)
    expect(fm.claude.model).toBe('opus')
    expect(fm.pi.model).toBe('Alibaba/old')
    expect(fm.pi.fallbackModels).toHaveLength(2)
  })

  it('扁平存量在 pi 侧写回后仍保持扁平', () => {
    const flat = { name: 'demo', description: 'd', model: 'Alibaba/old', color: 'blue' }
    const md = buildSubAgentMarkdown(flat, 'pi', { name: 'demo', description: 'd', own: { model: 'Alibaba/new' } }, 'b')
    const fm = parseFm(md)
    expect(fm.model).toBe('Alibaba/new')
    expect(fm.pi).toBeUndefined()
    expect(fm.claude).toBeUndefined()
  })

  it('扁平存量在 claude 侧写回不污染 pi 字段', () => {
    const flat = { name: 'demo', description: 'd', model: 'Alibaba/old', color: 'blue' }
    const md = buildSubAgentMarkdown(flat, 'claude', { name: 'demo', description: 'd', own: { model: 'opus' } }, 'b')
    const fm = parseFm(md)
    expect(fm.model).toBe('Alibaba/old')
    expect(fm.pi).toBeUndefined()
  })
})
