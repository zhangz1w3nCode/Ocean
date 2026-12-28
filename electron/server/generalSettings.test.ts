import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const requireCjs = createRequire(import.meta.url)
const generalSettings = requireCjs('./generalSettings.cjs') as {
  getGeneralSettingsPath: (projectPath: string) => string
  readGeneralSettings: (projectPath: string) => Record<string, unknown>
  updateGeneralSettings: (projectPath: string, patch: Record<string, unknown>) => Record<string, unknown>
}

const tempProjects: string[] = []
const makeProject = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-general-settings-'))
  tempProjects.push(dir)
  return dir
}

const writeCurrent = (projectPath: string, value: unknown) => {
  const file = generalSettings.getGeneralSettingsPath(projectPath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf-8')
  return file
}

afterEach(() => {
  for (const dir of tempProjects.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('general.json read-merge-write', () => {
  it('缺失文件返回空对象且不创建文件', () => {
    const project = makeProject()
    expect(generalSettings.readGeneralSettings(project)).toEqual({})
    expect(fs.existsSync(generalSettings.getGeneralSettingsPath(project))).toBe(false)
  })

  it('只写 language 时保留 webServerEnabled、reference.graphDepth 和未知键，并保持 2 空格缩进', () => {
    const project = makeProject()
    const existing = {
      webServerEnabled: true,
      reference: { graphDepth: 3, keep: 'nested-unknown' },
      customTopLevel: { a: 1 },
      unknownScalar: 'keep-me',
    }
    const file = writeCurrent(project, existing)

    const merged = generalSettings.updateGeneralSettings(project, { language: 'en-US' })
    const expected = { ...existing, language: 'en-US' }
    expect(merged).toEqual(expected)
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual(expected)
    expect(fs.readFileSync(file, 'utf-8')).toBe(JSON.stringify(expected, null, 2))
  })

  it('嵌套 patch 只改目标字段，不覆盖 reference 下其它未知键', () => {
    const project = makeProject()
    writeCurrent(project, {
      webServerEnabled: false,
      reference: { graphDepth: 2, keep: 'keep-me' },
      unknown: 42,
    })

    generalSettings.updateGeneralSettings(project, { reference: { graphDepth: 6 } })
    expect(generalSettings.readGeneralSettings(project)).toEqual({
      webServerEnabled: false,
      reference: { graphDepth: 6, keep: 'keep-me' },
      unknown: 42,
    })
  })

  it('非法 JSON / 非对象根节点按空对象处理，不抛错', () => {
    const project = makeProject()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const file = generalSettings.getGeneralSettingsPath(project)
    fs.mkdirSync(path.dirname(file), { recursive: true })

    fs.writeFileSync(file, '{not-json', 'utf-8')
    expect(generalSettings.readGeneralSettings(project)).toEqual({})

    fs.writeFileSync(file, '[]', 'utf-8')
    expect(generalSettings.readGeneralSettings(project)).toEqual({})

    fs.writeFileSync(file, 'null', 'utf-8')
    expect(generalSettings.readGeneralSettings(project)).toEqual({})
    expect(errorSpy).toHaveBeenCalled()
  })

  it('目录不存在时 update 会创建 .ocean/setting 并落盘', () => {
    const project = makeProject()
    const file = generalSettings.getGeneralSettingsPath(project)
    expect(fs.existsSync(path.dirname(file))).toBe(false)

    generalSettings.updateGeneralSettings(project, { language: 'zh-CN' })
    expect(fs.existsSync(file)).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual({ language: 'zh-CN' })
  })
})
