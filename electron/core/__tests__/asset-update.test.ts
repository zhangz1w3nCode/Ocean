import { describe, expect, it, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as node from '../node'
import * as resource from '../resource'
import * as agent from '../agent'
import * as skill from '../skill'

let root: string

function setSide(dirRoot: string, side: 'pi' | 'claude') {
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