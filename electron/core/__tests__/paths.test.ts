import { describe, expect, it } from 'vitest'
import * as path from 'node:path'
import { assetDir, resolveAssetRef } from '../paths'

const root = '/proj'

describe('assetDir', () => {
  it('把资产类型映射到 .ocean 下的同名目录', () => {
    expect(assetDir(root, 'knowledges')).toBe(path.join('/proj', '.ocean', 'knowledges'))
    expect(assetDir(root, 'nodes')).toBe(path.join('/proj', '.ocean', 'nodes'))
    expect(assetDir(root, 'workflows')).toBe(path.join('/proj', '.ocean', 'workflows'))
  })

  it('覆盖全部八类资产', () => {
    for (const kind of ['knowledges', 'nodes', 'tasks', 'workflows', 'resources', 'codebases', 'skills', 'agents']) {
      expect(assetDir(root, kind)).toBe(path.join('/proj', '.ocean', kind))
    }
  })

  it('未知类型抛错', () => {
    expect(() => assetDir(root, 'unknown')).toThrow('未知资产类型: unknown')
  })
})

describe('resolveAssetRef', () => {
  it('去点形式映射到 .ocean', () => {
    expect(resolveAssetRef(root, 'nodes/代码审核.md'))
      .toBe(path.join('/proj', '.ocean', 'nodes', '代码审核.md'))
  })

  it('带点形式同样映射（存量兼容）', () => {
    expect(resolveAssetRef(root, '.nodes/代码审核.md'))
      .toBe(path.join('/proj', '.ocean', 'nodes', '代码审核.md'))
  })

  it('嵌套子路径保留', () => {
    expect(resolveAssetRef(root, '.knowledges/ocean/api.md'))
      .toBe(path.join('/proj', '.ocean', 'knowledges', 'ocean', 'api.md'))
  })

  it('技能和工作流目录引用映射到对应资产目录', () => {
    expect(resolveAssetRef(root, 'skills/ocean-cli'))
      .toBe(path.join('/proj', '.ocean', 'skills', 'ocean-cli'))
    expect(resolveAssetRef(root, 'workflows/standard-task-pipeline'))
      .toBe(path.join('/proj', '.ocean', 'workflows', 'standard-task-pipeline'))
  })

  it('非资产路径原样拼接', () => {
    expect(resolveAssetRef(root, 'some/other.md')).toBe(path.join('/proj', 'some', 'other.md'))
    expect(resolveAssetRef(root, './local.md')).toBe(path.join('/proj', './local.md'))
  })

  it('空字符串与单段路径原样拼接', () => {
    expect(resolveAssetRef(root, 'README.md')).toBe(path.join('/proj', 'README.md'))
  })
})

describe('resolveAssetRef 的旧版 .pi/.claude 前缀', () => {
  it('.pi/agents/ 映射到 .ocean/agents/', () => {
    expect(resolveAssetRef(root, '.pi/agents/检索员.md'))
      .toBe(path.join('/proj', '.ocean', 'agents', '检索员.md'))
  })

  it('.claude/agents/ 同样映射', () => {
    expect(resolveAssetRef(root, '.claude/agents/检索员.md'))
      .toBe(path.join('/proj', '.ocean', 'agents', '检索员.md'))
  })

  it('.pi/skills/ 保留子路径', () => {
    expect(resolveAssetRef(root, '.pi/skills/timeline/SKILL.md'))
      .toBe(path.join('/proj', '.ocean', 'skills', 'timeline', 'SKILL.md'))
  })

  it('.claude/skills/ 同样映射', () => {
    expect(resolveAssetRef(root, '.claude/skills/x/SKILL.md'))
      .toBe(path.join('/proj', '.ocean', 'skills', 'x', 'SKILL.md'))
  })

  it('.pi/ 下的非资产目录仍然原样透传', () => {
    expect(resolveAssetRef(root, '.pi/SYSTEM.md')).toBe(path.join('/proj', '.pi', 'SYSTEM.md'))
    expect(resolveAssetRef(root, '.claude/settings.local.json'))
      .toBe(path.join('/proj', '.claude', 'settings.local.json'))
  })
})
