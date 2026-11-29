import { describe, expect, it, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as agent from '../agent'

let root: string

function setSide(dirRoot: string, side: 'pi' | 'claude') {
  fs.mkdirSync(path.join(dirRoot, '.ocean'), { recursive: true })
  fs.writeFileSync(
    path.join(dirRoot, '.ocean', 'asset-root.json'),
    JSON.stringify({ assetRoot: side }),
    'utf-8',
  )
}

function agentsDir(dirRoot: string, side: 'pi' | 'claude') {
  return path.join(dirRoot, side === 'pi' ? '.pi' : '.claude', 'agents')
}

function writeAgent(dirRoot: string, side: 'pi' | 'claude', name: string, raw: string) {
  const d = agentsDir(dirRoot, side)
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, `${name}.md`), raw, 'utf-8')
}

function readAgent(dirRoot: string, side: 'pi' | 'claude', name: string) {
  return fs.readFileSync(path.join(agentsDir(dirRoot, side), `${name}.md`), 'utf-8')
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

    const raw = readAgent(root, 'pi', 'demo')
    expect(raw).toContain('name: demo')
    expect(raw).toContain('description: 描述')
    expect(raw).toContain('pi:')
    expect(raw).toContain('model: Alibaba/qwen3.6-flash')
    expect(raw).toContain('inheritSkills: true')
    expect(raw).not.toContain('claude:')
    expect(raw).toContain('body text')
  })

  it('claude 侧生成嵌套 claude 块，model 为 haiku 且 color 默认 blue', () => {
    setSide(root, 'claude')
    agent.create(root, 'demo', 'body text', { description: '描述' })

    const raw = readAgent(root, 'claude', 'demo')
    expect(raw).toContain('claude:')
    expect(raw).toContain('model: haiku')
    expect(raw).toContain('color: blue')
    expect(raw).not.toContain('pi:')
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
    '---',
    '',
    'old body',
    '',
  ].join('\n')

  it('pi 侧更新只改 pi 块，claude 块原样保留', () => {
    setSide(root, 'pi')
    writeAgent(root, 'pi', 'demo', nestedPi)

    agent.update(root, 'demo', 'new body', { model: 'Alibaba/new', description: '新描述' })

    const raw = readAgent(root, 'pi', 'demo')
    expect(raw).toContain('model: Alibaba/new')
    expect(raw).toContain('description: 新描述')
    expect(raw).toContain('model: sonnet')
    expect(raw).toContain('tools: Read, Grep')
    expect(raw).toContain('new body')
  })

  it('claude 侧更新只改 claude 块，pi 块原样保留', () => {
    setSide(root, 'claude')
    writeAgent(root, 'claude', 'demo', nestedPi)

    agent.update(root, 'demo', 'body claude', { model: 'opus' })

    const raw = readAgent(root, 'claude', 'demo')
    expect(raw).toContain('model: opus')
    expect(raw).toContain('model: Alibaba/old')
    expect(raw).toContain('inheritSkills: true')
  })

  it('fallbackModels 数组在更新后完整保留（回归：旧扁平解析会丢失数组）', () => {
    setSide(root, 'pi')
    writeAgent(root, 'pi', 'demo', nestedPi)

    agent.update(root, 'demo', 'body', { model: 'Alibaba/new' })

    const raw = readAgent(root, 'pi', 'demo')
    expect(raw).toContain('- Alibaba/glm-5.2-fast-preview')
    expect(raw).toContain('- Alibaba/glm-5.1')
  })

  it('扁平存量文件在 pi 侧更新后仍保持扁平结构', () => {
    setSide(root, 'pi')
    writeAgent(root, 'pi', 'demo', [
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

    const raw = readAgent(root, 'pi', 'demo')
    expect(raw).toContain('model: Alibaba/new')
    expect(raw).not.toContain('pi:')
    expect(raw).toContain('new body')
  })

  it('扁平存量文件在 claude 侧更新不污染 pi 字段', () => {
    setSide(root, 'claude')
    writeAgent(root, 'claude', 'demo', [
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

    const raw = readAgent(root, 'claude', 'demo')
    expect(raw).toContain('model: Alibaba/old')
    expect(raw).not.toContain('model: opus')
    expect(raw).toContain('body2')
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
    '---',
    '',
    'body here',
    '',
  ].join('\n')

  it('pi 侧只暴露共用字段与 pi 块', () => {
    setSide(root, 'pi')
    writeAgent(root, 'pi', 'demo', nested)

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
    writeAgent(root, 'claude', 'demo', nested)

    const c = agent.readComposed(root, 'demo')
    expect(c.own.model).toBe('sonnet')
    expect(c.own.tools).toBe('Read')
    expect(c.own.inheritSkills).toBeUndefined()
  })

  it('扁平存量文件在 pi 侧完整暴露专有字段', () => {
    setSide(root, 'pi')
    writeAgent(root, 'pi', 'demo', [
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
    writeAgent(root, 'claude', 'demo', [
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

  it('无 frontmatter 时 body 为全文', () => {
    setSide(root, 'pi')
    writeAgent(root, 'pi', 'demo', 'just text')

    const c = agent.readComposed(root, 'demo')
    expect(c.shared).toEqual({})
    expect(c.own).toEqual({})
    expect(c.body).toBe('just text')
  })
})
