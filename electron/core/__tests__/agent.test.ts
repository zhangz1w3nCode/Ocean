import { describe, expect, it, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseDocument } from 'yaml'
import * as agent from '../agent'

let root: string

function setSide(dirRoot: string, side: 'pi' | 'claude' | 'codex') {
  fs.mkdirSync(path.join(dirRoot, '.ocean'), { recursive: true })
  fs.writeFileSync(
    path.join(dirRoot, '.ocean', 'asset-root.json'),
    JSON.stringify({ assetRoot: side }),
    'utf-8',
  )
}

// 目录不再随 side 变化，side 只影响读写的字段归属
function agentsDir(dirRoot: string) {
  return path.join(dirRoot, '.ocean', 'agents')
}

function writeAgent(dirRoot: string, name: string, raw: string) {
  const d = agentsDir(dirRoot)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, `${name}.md`), raw, 'utf-8')
}

function readAgent(dirRoot: string, name: string) {
  return fs.readFileSync(path.join(agentsDir(dirRoot), `${name}.md`), 'utf-8')
}

// 按 frontmatter 实际键值断言：「不该出现 model 键」这类要求用字符串包含判断会误判
function readFm(dirRoot: string, name: string): Record<string, any> {
  const raw = readAgent(dirRoot, name)
  const m = raw.match(/^---\n([\s\S]*?)\n---\n/)
  if (!m) throw new Error('frontmatter 缺失')
  return (parseDocument(m[1]).toJS() ?? {}) as Record<string, any>
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-agent-'))
})

describe('create', () => {
  it('pi 侧生成嵌套 pi 块，不生成 claude 块', () => {
    setSide(root, 'pi')
    agent.create(root, 'demo', 'body text', {
      description: '描述',
      model: 'Alibaba/qwen3.6-flash',
      inheritSkills: true,
    })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('name: demo')
    expect(raw).toContain('description: 描述')
    expect(raw).toContain('pi:')
    expect(raw).toContain('model: Alibaba/qwen3.6-flash')
    expect(raw).toContain('inheritSkills: true')
    expect(raw).not.toContain('claude:')
    expect(raw).toContain('body text')
  })

  it('codex 侧生成嵌套 codex 块，model 直接写模型名，不写 pi/claude 专有字段', () => {
    setSide(root, 'codex')
    agent.create(root, 'demo', 'body text', {
      description: '描述',
      model: 'gpt-5.2-codex',
      inheritSkills: true,
      systemPromptMode: 'replace',
      tools: 'read, bash',
      color: 'green',
    })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('codex:')
    expect(raw).toContain('model: gpt-5.2-codex')
    expect(raw).not.toContain('pi:')
    expect(raw).not.toContain('claude:')
    expect(raw).not.toContain('color:')
    expect(raw).not.toContain('systemPromptMode')
    expect(raw).not.toContain('inheritProjectContext')
    expect(raw).not.toContain('inheritSkills')
    expect(raw).not.toContain('tools:')
    expect(raw).toContain('body text')
  })

  it('codex 侧不传 model：codex 块不出现 model 键（无默认模型）', () => {
    setSide(root, 'codex')
    agent.create(root, 'demo', 'body text', { description: '描述' })

    const fm = readFm(root, 'demo')
    expect(fm.codex).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(fm.codex, 'model')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(fm.codex, 'color')).toBe(false)
    expect(readAgent(root, 'demo')).not.toContain('haiku')
  })

  it('claude 侧生成嵌套 claude 块，model 缺省 haiku 且 color 默认 blue', () => {
    setSide(root, 'claude')
    agent.create(root, 'demo', 'body text', { description: '描述' })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('claude:')
    expect(raw).toContain('model: haiku')
    expect(raw).toContain('color: blue')
    expect(raw).not.toContain('pi:')
  })

  it('claude 侧显式传入 model 时不被缺省值盖掉', () => {
    setSide(root, 'claude')
    agent.create(root, 'demo', 'body text', { description: '描述', model: 'opus' })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('claude:')
    expect(readFm(root, 'demo').claude.model).toBe('opus')
    expect(raw).not.toContain('haiku')
  })

  it('pi 侧不传 model：pi 块不出现 model 键（pi 没有默认模型，不能把 haiku 写进去）', () => {
    // 回归点：create 曾经对两侧统一 own.model = opts?.model || 'haiku'，把 haiku 写进 pi 侧的 md
    setSide(root, 'pi')
    agent.create(root, 'demo', 'body text', { description: '描述' })

    const fm = readFm(root, 'demo')
    expect(fm.name).toBe('demo')
    expect(fm.pi).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(fm.pi, 'model')).toBe(false)
    expect(readAgent(root, 'demo')).not.toContain('haiku')
    expect(readAgent(root, 'demo')).not.toContain('claude:')
  })

  it('缺省值按项目资产来源（currentSide）判定：同一份入参 claude 侧得 haiku、pi/codex 侧无 model', () => {
    // 两个回归点都堵住：曾经两侧统一兜底 haiku（污染 pi），也曾经两侧统一「有值才写」（claude 侧丢模型标识）
    for (const side of ['pi', 'claude', 'codex'] as const) {
      const dirRoot = fs.mkdtempSync(path.join(os.tmpdir(), `ocean-agent-${side}-`))
      setSide(dirRoot, side)
      agent.create(dirRoot, 'demo', 'body text', { description: '描述' })

      const block = readFm(dirRoot, 'demo')[side]
      expect(Object.prototype.hasOwnProperty.call(block, 'model')).toBe(side === 'claude')
      expect(block.model).toBe(side === 'claude' ? 'haiku' : undefined)
      fs.rmSync(dirRoot, { recursive: true, force: true })
    }
  })

  it('纯空白的 model 等同未提供：pi 侧不写该字段，claude 侧取缺省 haiku', () => {
    setSide(root, 'pi')
    agent.create(root, 'demo', 'body', { model: '   ' })
    expect(Object.prototype.hasOwnProperty.call(readFm(root, 'demo').pi, 'model')).toBe(false)

    const claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-agent-claude-blank-'))
    setSide(claudeRoot, 'claude')
    agent.create(claudeRoot, 'demo', 'body', { model: '   ' })
    expect(readFm(claudeRoot, 'demo').claude.model).toBe('haiku')
    fs.rmSync(claudeRoot, { recursive: true, force: true })

    const codexRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-agent-codex-blank-'))
    setSide(codexRoot, 'codex')
    agent.create(codexRoot, 'demo', 'body', { model: '   ' })
    expect(Object.prototype.hasOwnProperty.call(readFm(codexRoot, 'demo').codex, 'model')).toBe(false)
    fs.rmSync(codexRoot, { recursive: true, force: true })
  })

  it('同名文件已存在时抛错', () => {
    setSide(root, 'pi')
    agent.create(root, 'demo', 'body', {})
    expect(() => agent.create(root, 'demo', 'body', {})).toThrow('智能体已存在: demo')
  })
})

describe('update', () => {
  const nestedPi = [
    '---',
    'name: demo',
    'description: 原描述',
    'pi:',
    '  model: Alibaba/old',
    '  color: blue',
    '  fallbackModels:',
    '    - Alibaba/glm-5.2-fast-preview',
    '    - Alibaba/glm-5.1',
    '  inheritSkills: true',
    'claude:',
    '  model: sonnet',
    '  tools: Read, Grep',
    'codex:',
    '  model: gpt-5.1-codex',
    '  fallbackModels:',
    '    - gpt-5.0-codex',
    '  inheritSkills: true',
    '  color: purple',
    '---',
    '',
    'old body',
    '',
  ].join('\n')

  it('pi 侧更新只改 pi 块，claude 块原样保留', () => {
    setSide(root, 'pi')
    writeAgent(root, 'demo', nestedPi)

    agent.update(root, 'demo', 'new body', { model: 'Alibaba/new', description: '新描述' })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('model: Alibaba/new')
    expect(raw).toContain('description: 新描述')
    expect(raw).toContain('model: sonnet')
    expect(raw).toContain('tools: Read, Grep')
    expect(raw).toContain('model: gpt-5.1-codex')
    expect(raw).toContain('- gpt-5.0-codex')
    expect(raw).toContain('new body')
  })

  it('claude 侧更新只改 claude 块，pi 块原样保留', () => {
    setSide(root, 'claude')
    writeAgent(root, 'demo', nestedPi)

    agent.update(root, 'demo', 'body claude', { model: 'opus' })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('model: opus')
    expect(raw).toContain('model: Alibaba/old')
    expect(raw).toContain('inheritSkills: true')
    expect(raw).toContain('model: gpt-5.1-codex')
  })

  it('codex 侧更新只改 codex 块，pi/claude 块与未知字段保留', () => {
    setSide(root, 'codex')
    writeAgent(root, 'demo', nestedPi)

    agent.update(root, 'demo', 'body codex', { model: 'gpt-5.2-codex' })

    const fm = readFm(root, 'demo')
    expect(fm.codex.model).toBe('gpt-5.2-codex')
    expect(fm.codex.fallbackModels).toEqual(['gpt-5.0-codex'])
    expect(fm.codex.inheritSkills).toBe(true)
    expect(fm.codex.color).toBe('purple')
    expect(fm.pi.model).toBe('Alibaba/old')
    expect(fm.claude.model).toBe('sonnet')
    expect(readAgent(root, 'demo')).toContain('body codex')
  })

  it('model 传空串/纯空白视为未提供：不覆盖已有值（嵌套与扁平均适用）', () => {
    setSide(root, 'pi')
    writeAgent(root, 'demo', nestedPi)
    agent.update(root, 'demo', null, { model: '' })
    agent.update(root, 'demo', null, { model: '  ' })
    expect(readFm(root, 'demo').pi.model).toBe('Alibaba/old')

    const flatRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-agent-flat-'))
    setSide(flatRoot, 'pi')
    writeAgent(flatRoot, 'demo', [
      '---',
      'name: demo',
      'description: d',
      'model: Alibaba/old',
      '---',
      '',
      'old body',
      '',
    ].join('\n'))
    agent.update(flatRoot, 'demo', null, { model: '' })
    expect(readFm(flatRoot, 'demo').model).toBe('Alibaba/old')
    fs.rmSync(flatRoot, { recursive: true, force: true })
  })

  it('claude 侧 update 传空串/纯空白：不覆盖已有的 model（缺省 haiku 只在 create 给）', () => {
    setSide(root, 'claude')
    writeAgent(root, 'demo', nestedPi)

    agent.update(root, 'demo', null, { model: '' })
    agent.update(root, 'demo', null, { model: '  ' })

    const fm = readFm(root, 'demo')
    expect(fm.claude.model).toBe('sonnet')
    expect(fm.claude.tools).toBe('Read, Grep')
    expect(fm.pi.model).toBe('Alibaba/old')
    expect(readAgent(root, 'demo')).not.toContain('haiku')
  })

  it('claude 侧 update 不传 model：同样保留原值，不补写缺省 haiku', () => {
    setSide(root, 'claude')
    writeAgent(root, 'demo', nestedPi)

    agent.update(root, 'demo', null, { description: '新描述' })

    const fm = readFm(root, 'demo')
    expect(fm.claude.model).toBe('sonnet')
    expect(fm.description).toBe('新描述')
    expect(readAgent(root, 'demo')).not.toContain('haiku')
  })

  it('fallbackModels 数组在更新后完整保留（回归：旧扁平解析会丢失数组）', () => {
    setSide(root, 'pi')
    writeAgent(root, 'demo', nestedPi)

    agent.update(root, 'demo', 'body', { model: 'Alibaba/new' })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('- Alibaba/glm-5.2-fast-preview')
    expect(raw).toContain('- Alibaba/glm-5.1')
  })

  it('扁平存量文件在 pi 侧更新后仍保持扁平结构', () => {
    setSide(root, 'pi')
    writeAgent(root, 'demo', [
      '---',
      'name: demo',
      'description: d',
      'model: Alibaba/old',
      'color: blue',
      '---',
      '',
      'old body',
      '',
    ].join('\n'))

    agent.update(root, 'demo', 'new body', { model: 'Alibaba/new' })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('model: Alibaba/new')
    expect(raw).not.toContain('pi:')
    expect(raw).toContain('new body')
  })

  it('扁平存量文件在 claude 侧更新不污染 pi 字段', () => {
    setSide(root, 'claude')
    writeAgent(root, 'demo', [
      '---',
      'name: demo',
      'description: d',
      'model: Alibaba/old',
      'color: blue',
      '---',
      '',
      'old body',
      '',
    ].join('\n'))

    agent.update(root, 'demo', 'body2', { model: 'opus' })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('model: Alibaba/old')
    expect(raw).not.toContain('model: opus')
    expect(raw).toContain('body2')
  })

  it('扁平存量文件在 codex 侧按 pi-like 更新，仍保持扁平结构', () => {
    setSide(root, 'codex')
    writeAgent(root, 'demo', [
      '---',
      'name: demo',
      'description: d',
      'model: gpt-5.1-codex',
      'color: blue',
      '---',
      '',
      'old body',
      '',
    ].join('\n'))

    agent.update(root, 'demo', 'new body', { model: 'gpt-5.2-codex' })

    const raw = readAgent(root, 'demo')
    expect(raw).toContain('model: gpt-5.2-codex')
    expect(raw).not.toContain('pi:')
    expect(raw).not.toContain('claude:')
    expect(raw).not.toContain('codex:')
    expect(raw).toContain('new body')
  })
})

describe('readComposed', () => {
  const nested = [
    '---',
    'name: demo',
    'description: 描述',
    'pi:',
    '  model: Alibaba/x',
    '  inheritSkills: true',
    'claude:',
    '  model: sonnet',
    '  tools: Read',
    'codex:',
    '  model: gpt-5.2-codex',
    '  fallbackModels:',
    '    - gpt-5.1-codex',
    '---',
    '',
    'body here',
    '',
  ].join('\n')

  it('pi 侧只暴露共用字段与 pi 块', () => {
    setSide(root, 'pi')
    writeAgent(root, 'demo', nested)

    const c = agent.readComposed(root, 'demo')
    expect(c.nested).toBe(true)
    expect(c.shared.name).toBe('demo')
    expect(c.shared.description).toBe('描述')
    expect(c.own.model).toBe('Alibaba/x')
    expect(c.own.inheritSkills).toBe(true)
    expect(c.own.tools).toBeUndefined()
    expect(c.body.trim()).toBe('body here')
  })

  it('claude 侧只暴露共用字段与 claude 块', () => {
    setSide(root, 'claude')
    writeAgent(root, 'demo', nested)

    const c = agent.readComposed(root, 'demo')
    expect(c.own.model).toBe('sonnet')
    expect(c.own.tools).toBe('Read')
    expect(c.own.inheritSkills).toBeUndefined()
  })

  it('codex 侧只暴露共用字段与 codex 块', () => {
    setSide(root, 'codex')
    writeAgent(root, 'demo', nested)

    const c = agent.readComposed(root, 'demo')
    expect(c.nested).toBe(true)
    expect(c.own.model).toBe('gpt-5.2-codex')
    expect(c.own.fallbackModels).toEqual(['gpt-5.1-codex'])
    expect(c.own.tools).toBeUndefined()
  })

  it('扁平存量文件在 pi 侧完整暴露专有字段', () => {
    setSide(root, 'pi')
    writeAgent(root, 'demo', [
      '---',
      'name: demo',
      'description: d',
      'model: Alibaba/x',
      'color: blue',
      '---',
      '',
      'flat body',
      '',
    ].join('\n'))

    const c = agent.readComposed(root, 'demo')
    expect(c.nested).toBe(false)
    expect(c.shared.name).toBe('demo')
    expect(c.shared.description).toBe('d')
    expect(c.own.model).toBe('Alibaba/x')
    expect(c.own.color).toBe('blue')
    expect(c.body.trim()).toBe('flat body')
  })

  it('扁平存量文件在 claude 侧不暴露 pi 侧专有字段', () => {
    setSide(root, 'claude')
    writeAgent(root, 'demo', [
      '---',
      'name: demo',
      'description: d',
      'model: Alibaba/x',
      'color: blue',
      '---',
      '',
      'flat body',
      '',
    ].join('\n'))

    const c = agent.readComposed(root, 'demo')
    expect(c.nested).toBe(false)
    expect(c.shared.name).toBe('demo')
    expect(c.shared.description).toBe('d')
    expect(c.own).toEqual({})
    expect(c.body.trim()).toBe('flat body')
  })

  it('扁平存量文件在 codex 侧按 pi-like 完整暴露专有字段', () => {
    setSide(root, 'codex')
    writeAgent(root, 'demo', [
      '---',
      'name: demo',
      'description: d',
      'model: gpt-5.2-codex',
      'color: blue',
      '---',
      '',
      'flat body',
      '',
    ].join('\n'))

    const c = agent.readComposed(root, 'demo')
    expect(c.nested).toBe(false)
    expect(c.own.model).toBe('gpt-5.2-codex')
    expect(c.own.color).toBe('blue')
  })

  it('无 frontmatter 时 body 为全文', () => {
    setSide(root, 'pi')
    writeAgent(root, 'demo', 'just text')

    const c = agent.readComposed(root, 'demo')
    expect(c.shared).toEqual({})
    expect(c.own).toEqual({})
    expect(c.body).toBe('just text')
  })
})

describe('read → update 往返稳定性', () => {
  it('用 readComposed 的 body 原样 update 多次，文件内容逐字节不变（CLI 往返回归）', () => {
    setSide(root, 'pi')
    agent.create(root, 'demo', '正文', { description: 'd' })
    const first = agent.read(root, 'demo')

    for (let i = 0; i < 4; i++) {
      const view = agent.readComposed(root, 'demo')
      agent.update(root, 'demo', view.body, {})
    }

    // 首尾换行归一化后，往返不应累积空行
    expect(agent.read(root, 'demo')).toBe(first)
  })

  it('create 传入带前导/尾随换行的正文，落盘仍只有标准分隔', () => {
    setSide(root, 'pi')
    agent.create(root, 'demo', '\n\n正文\n\n', { description: 'd' })
    expect(agent.read(root, 'demo')).toMatch(/---\n\n正文\n$/)
  })

  it('normalizeBody 削掉首尾换行但不动中间空行', () => {
    expect(agent.normalizeBody('\n\nA\n\nB\n\n')).toBe('A\n\nB')
  })
})
