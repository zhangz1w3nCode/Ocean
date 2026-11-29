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