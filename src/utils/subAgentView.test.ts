import { describe, expect, it } from 'vitest'
import { parseDocument } from 'yaml'
import { assetRootToSide, composeAgentView, buildSubAgentMarkdown, generateSubAgentMarkdown } from './subAgentView'

describe('assetRootToSide', () => {
  it('三种来源映射到对应侧', () => {
    expect(assetRootToSide('pi')).toBe('pi')
    expect(assetRootToSide('claude')).toBe('claude')
    expect(assetRootToSide('codex')).toBe('codex')
  })
})

describe('composeAgentView', () => {
  const nested = {
    name: 'demo',
    description: '描述',
    pi: { model: 'Alibaba/x', inheritSkills: true },
    claude: { model: 'sonnet', tools: 'Read' },
    codex: { model: 'gpt-5.2-codex', fallbackModels: ['gpt-5.1-codex'] },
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

  it('codex 侧返回共用字段与 codex 块', () => {
    const v = composeAgentView(nested, 'codex')
    expect(v.nested).toBe(true)
    expect(v.shared).toEqual({ name: 'demo', description: '描述' })
    expect(v.own).toEqual({ model: 'gpt-5.2-codex', fallbackModels: ['gpt-5.1-codex'] })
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

  it('扁平存量在 codex 侧按 pi-like 暴露专有字段', () => {
    const flat = { name: 'demo', description: 'd', model: 'gpt-5.2-codex', color: 'blue' }
    const v = composeAgentView(flat, 'codex')
    expect(v.nested).toBe(false)
    expect(v.own).toEqual({ model: 'gpt-5.2-codex', color: 'blue' })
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
    codex: { model: 'gpt-5.2-codex', fallbackModels: ['gpt-5.1-codex'] },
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
    expect(fm.codex).toEqual({ model: 'gpt-5.2-codex', fallbackModels: ['gpt-5.1-codex'] })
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
    expect(fm.codex).toEqual({ model: 'gpt-5.2-codex', fallbackModels: ['gpt-5.1-codex'] })
  })

  it('codex 侧写入只改 codex 块，pi/claude 块保留', () => {
    const md = buildSubAgentMarkdown(
      baseDoc,
      'codex',
      { name: 'demo', description: '描述', own: { model: 'gpt-5.2-codex-mini' } },
      'body',
    )
    const fm = parseFm(md)
    expect(fm.codex.model).toBe('gpt-5.2-codex-mini')
    expect(fm.codex.fallbackModels).toEqual(['gpt-5.1-codex'])
    expect(fm.pi.model).toBe('Alibaba/old')
    expect(fm.claude).toEqual({ model: 'sonnet', tools: 'Read' })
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

  it('扁平存量在 codex 侧写回后仍保持扁平', () => {
    const flat = { name: 'demo', description: 'd', model: 'gpt-5.1-codex', color: 'blue' }
    const md = buildSubAgentMarkdown(flat, 'codex', { name: 'demo', description: 'd', own: { model: 'gpt-5.2-codex' } }, 'b')
    const fm = parseFm(md)
    expect(fm.model).toBe('gpt-5.2-codex')
    expect(fm.pi).toBeUndefined()
    expect(fm.claude).toBeUndefined()
    expect(fm.codex).toBeUndefined()

  })

  it('嵌套文档写入时保留未知顶层键', () => {
    const withExtra = { ...baseDoc, version: 2 }
    const md = buildSubAgentMarkdown(
      withExtra,
      'pi',
      { name: 'demo', description: '描述', own: { model: 'Alibaba/new' } },
      'body',
    )
    const fm = parseFm(md)
    expect(fm.version).toBe(2)
    expect(fm.pi.model).toBe('Alibaba/new')
    expect(fm.claude).toEqual({ model: 'sonnet', tools: 'Read' })
  })
})

describe('generateSubAgentMarkdown', () => {
  const edited = { name: 'demo', description: '描述', model: 'Alibaba/x', color: 'red' }

  function parseFm(md: string): Record<string, any> {
    const m = md.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
    if (!m) throw new Error('invalid markdown')
    return parseDocument(m[1]).toJS() as Record<string, any>
  }

  function bodyOf(md: string): string {
    const m = md.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
    if (!m) throw new Error('invalid markdown')
    return m[2]
  }

  it('claude 侧新建：生成 claude 块且含 model 与 color', () => {
    const md = generateSubAgentMarkdown(edited, undefined, '正文', 'claude')
    const fm = parseFm(md)
    expect(fm.claude).toBeDefined()
    expect(fm.claude.model).toBe('Alibaba/x')
    expect(fm.claude.color).toBe('red')
    expect(fm.pi).toBeUndefined()
  })

  it('pi 侧新建：生成 pi 块且含 model，不写 color', () => {
    const md = generateSubAgentMarkdown(edited, undefined, '正文', 'pi')
    const fm = parseFm(md)
    expect(fm.pi).toBeDefined()
    expect(fm.pi.model).toBe('Alibaba/x')
    expect(fm.pi.color).toBeUndefined()
    expect(fm.claude).toBeUndefined()
  })

  it('pi 侧新建不填模型：pi 块不出现 model 键（不再拿 haiku 兜底）', () => {
    const blank = { ...edited, model: '' }
    const fm = parseFm(generateSubAgentMarkdown(blank, undefined, '正文', 'pi'))
    expect(fm.pi).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(fm.pi, 'model')).toBe(false)
    expect(JSON.stringify(fm)).not.toContain('haiku')

    const whitespace = { ...edited, model: '   ' }
    const fm2 = parseFm(generateSubAgentMarkdown(whitespace, undefined, '正文', 'pi'))
    expect(Object.prototype.hasOwnProperty.call(fm2.pi, 'model')).toBe(false)
  })

  it('已有 model 时传空值等同未提供：保留原值不覆盖', () => {
    const raw = { name: 'demo', description: '描述', pi: { model: 'Alibaba/old' } }
    const fm = parseFm(generateSubAgentMarkdown({ ...edited, model: '' }, raw, '正文', 'pi'))
    expect(fm.pi.model).toBe('Alibaba/old')
  })

  it('空对象基座等同于新建', () => {
    const md = generateSubAgentMarkdown(edited, {}, '正文', 'claude')
    const fm = parseFm(md)
    expect(fm.claude).toBeDefined()
    expect(fm.claude.model).toBe('Alibaba/x')
  })

  it('空行往返稳定：body 以换行开头时反复保存不累积空行', () => {
    const raw = {
      name: 'demo',
      description: '描述',
      pi: { model: 'Alibaba/old' },
    }
    const md1 = generateSubAgentMarkdown(edited, raw, '\n正文', 'pi')
    const body1 = bodyOf(md1)
    const md2 = generateSubAgentMarkdown(edited, raw, body1, 'pi')

    expect(md2).toBe(md1)
    expect(bodyOf(md1)).toBe('\n正文')
    expect(md1).not.toContain('---\n\n\n')
  })

  it('扁平存量 + claude 侧：不写入任何侧专有字段', () => {
    const flat = { name: 'demo', description: '旧描述', model: 'Alibaba/old', color: 'blue' }
    const md = generateSubAgentMarkdown(edited, flat, '正文', 'claude')
    const fm = parseFm(md)

    expect(fm.model).toBe('Alibaba/old')
    expect(fm.color).toBe('blue')
    expect(fm.description).toBe('描述')
    expect(fm.pi).toBeUndefined()
    expect(fm.claude).toBeUndefined()
  })

  it('嵌套文档 + claude 侧：pi 块原样保留（含数组字段）', () => {
    const raw = {
      name: 'demo',
      description: '描述',
      pi: {
        model: 'Alibaba/old',
        fallbackModels: ['Alibaba/glm-5.2-fast-preview', 'Alibaba/glm-5.1'],
        inheritSkills: true,
      },
      claude: { model: 'sonnet', tools: 'Read' },
    }
    const md = generateSubAgentMarkdown(edited, raw, '正文', 'claude')
    const fm = parseFm(md)

    expect(fm.pi).toEqual({
      model: 'Alibaba/old',
      fallbackModels: ['Alibaba/glm-5.2-fast-preview', 'Alibaba/glm-5.1'],
      inheritSkills: true,
    })
    expect(fm.claude.model).toBe('Alibaba/x')
    expect(fm.claude.tools).toBe('Read')
  })

  it('codex 侧新建：生成 codex 块，model 直接写模型名，不写 color', () => {
    const codexEdited = { ...edited, model: 'gpt-5.2-codex' }
    const md = generateSubAgentMarkdown(codexEdited, undefined, '正文', 'codex')
    const fm = parseFm(md)

    expect(fm.codex).toBeDefined()
    expect(fm.codex.model).toBe('gpt-5.2-codex')
    expect(fm.codex.color).toBeUndefined()
    expect(fm.pi).toBeUndefined()
    expect(fm.claude).toBeUndefined()
  })

  it('codex 侧新建不填模型：codex 块不出现 model 键，也不拿 haiku 兜底', () => {
    const fm = parseFm(generateSubAgentMarkdown({ ...edited, model: '' }, undefined, '正文', 'codex'))
    expect(fm.codex).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(fm.codex, 'model')).toBe(false)
    expect(JSON.stringify(fm)).not.toContain('haiku')
  })

  it('codex 侧更新不污染 pi/claude 块，并保留 codex 的未知字段', () => {
    const raw = {
      name: 'demo',
      description: '描述',
      pi: { model: 'Alibaba/old' },
      claude: { model: 'sonnet', color: 'blue' },
      codex: { model: 'gpt-5.1-codex', fallbackModels: ['gpt-5.0-codex'], inheritSkills: true },
    }
    const fm = parseFm(generateSubAgentMarkdown({ ...edited, model: 'gpt-5.2-codex' }, raw, '正文', 'codex'))

    expect(fm.codex.model).toBe('gpt-5.2-codex')
    expect(fm.codex.fallbackModels).toEqual(['gpt-5.0-codex'])
    expect(fm.codex.inheritSkills).toBe(true)
    expect(fm.pi).toEqual({ model: 'Alibaba/old' })
    expect(fm.claude).toEqual({ model: 'sonnet', color: 'blue' })
  })

  it('扁平存量 + codex 侧：写回扁平模型字段，不生成侧块', () => {
    const flat = { name: 'demo', description: '旧描述', model: 'gpt-5.1-codex', color: 'blue' }
    const fm = parseFm(generateSubAgentMarkdown({ ...edited, model: 'gpt-5.2-codex' }, flat, '正文', 'codex'))

    expect(fm.model).toBe('gpt-5.2-codex')
    expect(fm.color).toBe('blue')
    expect(fm.pi).toBeUndefined()
    expect(fm.claude).toBeUndefined()
    expect(fm.codex).toBeUndefined()
  })

  it('嵌套 codex 存量颜色不被 GUI 覆盖', () => {
    const raw = {
      name: 'demo',
      description: '描述',
      codex: { model: 'gpt-5.1-codex', color: 'green' },
    }
    const fm = parseFm(generateSubAgentMarkdown({ ...edited, model: 'gpt-5.2-codex', color: 'red' }, raw, '正文', 'codex'))

    expect(fm.codex.model).toBe('gpt-5.2-codex')
    expect(fm.codex.color).toBe('green')
  })

  it('混合顶层 color 且无 codex 块时，不生成 codex.color', () => {
    const raw = {
      name: 'demo',
      description: '描述',
      color: 'purple',
      pi: { model: 'Alibaba/old' },
      claude: { model: 'sonnet' },
    }
    const fm = parseFm(generateSubAgentMarkdown({ ...edited, model: 'gpt-5.2-codex', color: 'red' }, raw, '正文', 'codex'))

    expect(fm.codex).toEqual({ model: 'gpt-5.2-codex' })
    expect(fm.color).toBe('purple')
  })
})
