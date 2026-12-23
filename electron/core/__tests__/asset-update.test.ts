import { describe, expect, it, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as node from '../node'
import * as resource from '../resource'
import * as agent from '../agent'
import * as skill from '../skill'
import * as knowledge from '../knowledge'

let root: string

function setSide(dirRoot: string, side: 'pi' | 'claude' | 'codex') {
  fs.mkdirSync(path.join(dirRoot, '.ocean'), { recursive: true })
  fs.writeFileSync(
    path.join(dirRoot, '.ocean', 'asset-root.json'),
    JSON.stringify({ assetRoot: side }),
    'utf-8',
  )
}

function readRaw(...segments: string[]) {
  return fs.readFileSync(path.join(root, '.ocean', ...segments), 'utf-8')
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-asset-update-'))
})

describe('node.update 正文语义', () => {
  it('content 为 null 时保留原正文，只改元信息', () => {
    node.create(root, 'n1', '原始正文', { type: 'business', description: '原描述' })
    node.update(root, 'n1', null, { type: 'decision' })

    const raw = readRaw('nodes', 'n1.md')
    expect(raw).toContain('type: decision')
    expect(raw).toContain('description: 原描述')
    expect(raw).toContain('原始正文')
  })

  it('content 非 null 时整体替换正文', () => {
    node.create(root, 'n1', '原始正文', { type: 'business' })
    node.update(root, 'n1', '新正文', {})

    const raw = readRaw('nodes', 'n1.md')
    expect(raw).toContain('新正文')
    expect(raw).not.toContain('原始正文')
  })

  it('description 传空字符串不覆盖原值', () => {
    node.create(root, 'n1', '正文', { description: '原描述' })
    node.update(root, 'n1', null, { description: '' })
    expect(readRaw('nodes', 'n1.md')).toContain('description: 原描述')
  })
})

describe('resource.update 正文语义', () => {
  it('content 为 null 时保留原正文与 id', () => {
    resource.create(root, 'r1', '资源正文', { type: 'rule', description: '原描述' })
    const idBefore = readRaw('resources', 'r1.md').match(/id: (.*)/)?.[1]

    resource.update(root, 'r1', null, { type: 'doc' })

    const raw = readRaw('resources', 'r1.md')
    expect(raw).toContain('type: doc')
    expect(raw).toContain('description: 原描述')
    expect(raw).toContain('资源正文')
    expect(raw).toContain(`id: ${idBefore}`)
  })

  it('content 非 null 时整体替换正文', () => {
    resource.create(root, 'r1', '资源正文')
    resource.update(root, 'r1', '新资源正文', {})
    expect(readRaw('resources', 'r1.md')).toContain('新资源正文')
  })
})

describe('agent.update 正文与描述语义', () => {
  it('content 为 null 时保留原正文，只改 model', () => {
    setSide(root, 'pi')
    agent.create(root, 'a1', '智能体正文', { description: '原描述', model: 'haiku' })
    agent.update(root, 'a1', null, { model: 'glm-5' })

    const raw = readRaw('agents', 'a1.md')
    expect(raw).toContain('glm-5')
    expect(raw).toContain('智能体正文')
    expect(raw).toContain('description: 原描述')
  })

  it('description 传空字符串不覆盖原值', () => {
    setSide(root, 'pi')
    agent.create(root, 'a1', '正文', { description: '原描述' })
    agent.update(root, 'a1', null, { description: '' })
    expect(readRaw('agents', 'a1.md')).toContain('description: 原描述')
  })

  it('content 非 null 时整体替换正文', () => {
    setSide(root, 'pi')
    agent.create(root, 'a1', '旧正文甲', { description: '原描述' })
    agent.update(root, 'a1', '新正文乙', {})
    const raw = readRaw('agents', 'a1.md')
    expect(raw).toContain('新正文乙')
    expect(raw).not.toContain('旧正文甲')
  })

  it('codex 侧 update 直接写模型名到 codex 块', () => {
    setSide(root, 'codex')
    agent.create(root, 'a1', '正文', { description: '原描述', model: 'gpt-5.1-codex' })
    agent.update(root, 'a1', null, { model: 'gpt-5.2-codex' })

    const raw = readRaw('agents', 'a1.md')
    expect(raw).toContain('codex:')
    expect(raw).toContain('model: gpt-5.2-codex')
    expect(raw).not.toContain('claude:')
    expect(raw).not.toContain('pi:')
  })
})

describe('保留正文的更新是幂等的', () => {
  it('node 连续三次空正文更新后文件逐字节不变', () => {
    node.create(root, 'n1', '正文', { type: 'business', description: '描述' })
    const before = readRaw('nodes', 'n1.md')
    node.update(root, 'n1', null, {})
    node.update(root, 'n1', null, {})
    node.update(root, 'n1', null, {})
    expect(readRaw('nodes', 'n1.md')).toBe(before)
  })

  it('resource 连续三次空正文更新后文件逐字节不变', () => {
    resource.create(root, 'r1', '正文', { type: 'rule' })
    const before = readRaw('resources', 'r1.md')
    resource.update(root, 'r1', null, {})
    resource.update(root, 'r1', null, {})
    resource.update(root, 'r1', null, {})
    expect(readRaw('resources', 'r1.md')).toBe(before)
  })

  it('skill 连续三次空正文更新后文件逐字节不变', () => {
    skill.create(root, 's1', '正文', '描述')
    const before = readRaw('skills', 's1', 'SKILL.md')
    skill.update(root, 's1', null, {})
    skill.update(root, 's1', null, {})
    skill.update(root, 's1', null, {})
    expect(readRaw('skills', 's1', 'SKILL.md')).toBe(before)
  })

  it('agent 连续三次空正文更新后文件逐字节不变', () => {
    setSide(root, 'pi')
    agent.create(root, 'a1', '正文', { description: '描述' })
    const before = readRaw('agents', 'a1.md')
    agent.update(root, 'a1', null, {})
    agent.update(root, 'a1', null, {})
    agent.update(root, 'a1', null, {})
    expect(readRaw('agents', 'a1.md')).toBe(before)
  })
})

describe('skill.update 正文与描述语义', () => {
  it('content 为 null 时保留原正文，description 生效', () => {
    skill.create(root, 's1', '技能正文', '原描述')
    skill.update(root, 's1', null, { description: '新描述' })

    const raw = readRaw('skills', 's1', 'SKILL.md')
    expect(raw).toContain('description: 新描述')
    expect(raw).toContain('技能正文')
  })

  it('description 传空字符串不覆盖原值', () => {
    skill.create(root, 's1', '技能正文', '原描述')
    skill.update(root, 's1', null, { description: '' })
    expect(readRaw('skills', 's1', 'SKILL.md')).toContain('description: 原描述')
  })

  it('content 非 null 时整体替换正文', () => {
    skill.create(root, 's1', '旧正文甲', '原描述')
    skill.update(root, 's1', '新正文乙', {})
    const raw = readRaw('skills', 's1', 'SKILL.md')
    expect(raw).toContain('新正文乙')
    expect(raw).not.toContain('旧正文甲')
  })
})
describe('P1-4 update 是无损字段级补丁（嵌套/块标量/注释/键序）', () => {
  const RICH = [
    '---',
    'name: n1',
    'type: business',
    '# 人工维护的注释',
    'owner:',
    '  team: alpha',
    '  contact: x',
    'description: |',
    '  line1',
    '  line2',
    'custom: keep-me',
    '---',
    '',
    '正文第一行',
    '',
    '正文第二行',
    '',
  ].join('\n')

  function write(relative: string[], content: string) {
    const full = path.join(root, '.ocean', ...relative)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, 'utf-8')
    return full
  }

  it('node.update(name, null, {}) 逐字节不变', () => {
    const full = write(['nodes', 'n1.md'], RICH)
    node.update(root, 'n1', null, {})
    expect(fs.readFileSync(full, 'utf-8')).toBe(RICH)
    // 再跑三次仍然稳定（回归：旧实现每轮都会拍平嵌套 / 丢块标量内容）
    node.update(root, 'n1', null, {})
    node.update(root, 'n1', null, {})
    expect(fs.readFileSync(full, 'utf-8')).toBe(RICH)
  })

  it('node.update 改 type/description 时保留嵌套映射、注释、未知键与键序', () => {
    const full = write(['nodes', 'n1.md'], RICH)
    node.update(root, 'n1', null, { type: 'decision', description: '新描述' })
    const raw = fs.readFileSync(full, 'utf-8')
    expect(raw).toContain('type: decision')
    expect(raw).toContain('description: 新描述')
    expect(raw).toContain('owner:\n  team: alpha\n  contact: x')
    expect(raw).toContain('# 人工维护的注释')
    expect(raw).toContain('custom: keep-me')
    expect(raw).not.toContain('line1')
    // 键序：name 在 type 前，owner 在 description 前，custom 在 description 后
    expect(raw.indexOf('name: n1')).toBeLessThan(raw.indexOf('type: decision'))
    expect(raw.indexOf('owner:')).toBeLessThan(raw.indexOf('description:'))
    expect(raw.indexOf('custom: keep-me')).toBeGreaterThan(raw.indexOf('description:'))
  })

  it('node.update 传新正文时只替换正文，frontmatter 原样保留', () => {
    const full = write(['nodes', 'n1.md'], RICH)
    node.update(root, 'n1', '新正文', {})
    const raw = fs.readFileSync(full, 'utf-8')
    expect(raw).toContain('owner:\n  team: alpha')
    expect(raw).toContain('custom: keep-me')
    expect(raw).toContain('新正文')
    expect(raw).not.toContain('正文第一行')
  })

  it('resource.update 与 skill.update 同样无损', () => {
    const resourceFile = write(['resources', 'r1.md'], RICH)
    resource.update(root, 'r1', null, { type: 'doc' })
    expect(fs.readFileSync(resourceFile, 'utf-8')).toContain('owner:\n  team: alpha')
    expect(fs.readFileSync(resourceFile, 'utf-8')).toContain('type: doc')

    const skillFile = write(['skills', 's1', 'SKILL.md'], RICH)
    skill.update(root, 's1', null, { description: '技能新描述' })
    const skillRaw = fs.readFileSync(skillFile, 'utf-8')
    expect(skillRaw).toContain('description: 技能新描述')
    expect(skillRaw).toContain('owner:\n  team: alpha')
    expect(skillRaw).toContain('# 人工维护的注释')
    expect(skillRaw).toContain('custom: keep-me')
  })

  it('knowledge.update 只改 summary/tags：嵌套与块标量字段原样保留', () => {
    const KNOW = [
      '---',
      'name: foo',
      'domain: entities',
      'summary: 旧摘要',
      'owner:',
      '  team: alpha',
      'notes: |',
      '  line1',
      '  line2',
      'custom: keep-me',
      '---',
      '',
      '正文',
      '',
    ].join('\n')
    const full = write(['knowledges', 'entities', 'foo.md'], KNOW)
    knowledge.update(root, 'entities/foo', '正文', { summary: '新摘要', tags: ['a', 'b'] })
    const raw = fs.readFileSync(full, 'utf-8')
    expect(raw).toContain('summary: 新摘要')
    expect(raw).toContain('tags: [a, b]')
    expect(raw).toContain('owner:\n  team: alpha')
    expect(raw).toContain('notes: |\n  line1\n  line2')
    expect(raw).toContain('custom: keep-me')
    expect(raw).toContain('domain: entities')
  })

  it('knowledge.update 清空 summary 时连带删除历史 description，但不动其它嵌套字段', () => {
    const KNOW = '---\nname: foo\ndomain: entities\nsummary: 旧\ndescription: 历史\nowner:\n  team: alpha\n---\n\n正文\n'
    const full = write(['knowledges', 'entities', 'foo.md'], KNOW)
    knowledge.update(root, 'entities/foo', '正文', { summary: '' })
    const raw = fs.readFileSync(full, 'utf-8')
    expect(raw).not.toContain('summary:')
    expect(raw).not.toContain('description:')
    expect(raw).toContain('owner:\n  team: alpha')
  })
})
