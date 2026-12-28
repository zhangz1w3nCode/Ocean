import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const requireCjs = createRequire(import.meta.url)

type Dict = Record<string, unknown>
type ResolveOpts = {
  explicitLang?: unknown
  appConfig?: { lastProjectPath?: string; lastLanguage?: unknown } | null
  readGeneralSettings?: (projectPath: string) => Dict
}

const i18n = requireCjs('./i18n.cjs') as {
  DEFAULT_LANGUAGE: string
  SUPPORTED_LANGUAGES: string[]
  dictionaries: Record<string, Dict>
  isSupportedLanguage: (value: unknown) => boolean
  normalizeLanguage: (value: unknown) => string
  tMain: (key: string, lang?: unknown, params?: Record<string, unknown>) => string
  resolveLanguage: (opts?: ResolveOpts) => string
}

const generalSettings = requireCjs('./server/generalSettings.cjs') as {
  getGeneralSettingsPath: (projectPath: string) => string
  readGeneralSettings: (projectPath: string) => Dict
}

const dialogOptions = requireCjs('./dialogOptions.cjs') as {
  buildOpenFolderDialogOptions: (lang: string) => Record<string, unknown>
}

const flattenLeafPaths = (node: unknown, prefix = ''): string[] => {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return []
  const out: string[] = []
  for (const [key, value] of Object.entries(node as Dict)) {
    const next = prefix ? `${prefix}.${key}` : key
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      out.push(...flattenLeafPaths(value, next))
    } else {
      out.push(next)
    }
  }
  return out.sort()
}

const collectLeafValues = (node: unknown, acc: unknown[] = []): unknown[] => {
  if (node !== null && typeof node === 'object' && !Array.isArray(node)) {
    for (const value of Object.values(node as Dict)) collectLeafValues(value, acc)
  } else {
    acc.push(node)
  }
  return acc
}

describe('主进程字典完整性', () => {
  it('zh-CN / en-US 的 key 完全对称', () => {
    const zhKeys = flattenLeafPaths(i18n.dictionaries['zh-CN'])
    const enKeys = flattenLeafPaths(i18n.dictionaries['en-US'])
    expect(zhKeys.length).toBeGreaterThan(0)
    expect(enKeys).toEqual(zhKeys)
  })

  it('所有叶子值都是非空字符串', () => {
    for (const lang of i18n.SUPPORTED_LANGUAGES) {
      const values = collectLeafValues(i18n.dictionaries[lang])
      expect(values.length).toBeGreaterThan(0)
      for (const value of values) {
        expect(typeof value).toBe('string')
        expect((value as string).trim().length).toBeGreaterThan(0)
      }
    }
  })
})

describe('tMain', () => {
  it('按语言查表', () => {
    expect(i18n.tMain('dialog.openProjectFolder.title', 'zh-CN')).toBe('选择项目文件夹')
    expect(i18n.tMain('dialog.openProjectFolder.title', 'en-US')).toBe('Select Project Folder')
  })

  it('按 {{param}} 插值', () => {
    expect(i18n.tMain('prompts.invalidAssetSource', 'en-US', { value: 'x' })).toBe('Invalid asset source: x')
    expect(i18n.tMain('cli.install.skipWrite', 'zh-CN', { target: '/usr/bin/ocean', error: 'EACCES' }))
      .toBe('写入 /usr/bin/ocean 失败: EACCES')
  })

  it('单花括号字面量不当成占位符', () => {
    expect(i18n.tMain('prompts.centerMustBeObject', 'en-US')).toBe('center must be a { kind, name } object')
    expect(i18n.tMain('prompts.centerMustBeObject', 'zh-CN')).toBe('center 必须是 { kind, name } 对象')
  })

  it('缺 key 时返回 key 本身便于排查', () => {
    expect(i18n.tMain('does.not.exist', 'en-US')).toBe('does.not.exist')
  })

  it('非法/缺失语言回落 zh-CN', () => {
    expect(i18n.normalizeLanguage('fr')).toBe('zh-CN')
    expect(i18n.normalizeLanguage(undefined)).toBe('zh-CN')
    expect(i18n.tMain('dialog.openProjectFolder.title', 'fr')).toBe('选择项目文件夹')
  })
})

describe('resolveLanguage', () => {
  it('显式合法语言优先于项目文件', () => {
    expect(i18n.resolveLanguage({
      explicitLang: 'en-US',
      appConfig: { lastProjectPath: '/p' },
      readGeneralSettings: () => ({ language: 'zh-CN' }),
    })).toBe('en-US')
  })

  it('显式非法值继续走项目文件', () => {
    expect(i18n.resolveLanguage({
      explicitLang: 'fr',
      appConfig: { lastProjectPath: '/p' },
      readGeneralSettings: () => ({ language: 'en-US' }),
    })).toBe('en-US')
  })

  it('读取项目 general.json 的语言', () => {
    expect(i18n.resolveLanguage({
      appConfig: { lastProjectPath: '/p' },
      readGeneralSettings: () => ({ language: 'en-US' }),
    })).toBe('en-US')
  })

  it('缺省、无项目或项目无 language 时回落 zh-CN', () => {
    expect(i18n.resolveLanguage()).toBe('zh-CN')
    expect(i18n.resolveLanguage({ appConfig: null })).toBe('zh-CN')
    expect(i18n.resolveLanguage({ appConfig: {} })).toBe('zh-CN')
    expect(i18n.resolveLanguage({ appConfig: { lastProjectPath: '/p' }, readGeneralSettings: () => ({}) })).toBe('zh-CN')
  })

  it('项目 language 非法时回落 zh-CN', () => {
    expect(i18n.resolveLanguage({
      appConfig: { lastProjectPath: '/p' },
      readGeneralSettings: () => ({ language: 'fr' }),
    })).toBe('zh-CN')
  })

  it('readGeneralSettings 抛错时回落 zh-CN', () => {
    expect(i18n.resolveLanguage({
      appConfig: { lastProjectPath: '/p' },
      readGeneralSettings: () => { throw new Error('boom') },
    })).toBe('zh-CN')
  })

  it('无项目时回落 appConfig.lastLanguage（与渲染层冷启动一致）', () => {
    expect(i18n.resolveLanguage({ appConfig: { lastLanguage: 'en-US' } })).toBe('en-US')
    expect(i18n.resolveLanguage({ appConfig: { lastLanguage: 'fr' } })).toBe('zh-CN')
  })

  it('项目没有 language 记录时用 appConfig.lastLanguage', () => {
    expect(i18n.resolveLanguage({
      appConfig: { lastProjectPath: '/p', lastLanguage: 'en-US' },
      readGeneralSettings: () => ({}),
    })).toBe('en-US')
  })

  it('项目 language 优先于 appConfig.lastLanguage', () => {
    expect(i18n.resolveLanguage({
      appConfig: { lastProjectPath: '/p', lastLanguage: 'zh-CN' },
      readGeneralSettings: () => ({ language: 'en-US' }),
    })).toBe('en-US')
  })

  it('无项目冷启动：lastLanguage=en-US 时原生对话框参数为英文', () => {
    const lang = i18n.resolveLanguage({ appConfig: { lastLanguage: 'en-US' } })
    expect(dialogOptions.buildOpenFolderDialogOptions(lang)).toMatchObject({
      title: 'Select Project Folder',
      buttonLabel: 'Select',
    })
  })

  it('真实 general.json 损坏时回落 zh-CN，合法语言时读取成功', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-main-i18n-'))
    try {
      const file = generalSettings.getGeneralSettingsPath(dir)
      fs.mkdirSync(path.dirname(file), { recursive: true })

      fs.writeFileSync(file, '{ this is not json', 'utf-8')
      expect(i18n.resolveLanguage({
        appConfig: { lastProjectPath: dir },
        readGeneralSettings: generalSettings.readGeneralSettings,
      })).toBe('zh-CN')

      fs.writeFileSync(file, JSON.stringify({ language: 'en-US' }), 'utf-8')
      expect(i18n.resolveLanguage({
        appConfig: { lastProjectPath: dir },
        readGeneralSettings: generalSettings.readGeneralSettings,
      })).toBe('en-US')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
