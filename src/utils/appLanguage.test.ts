// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig } from '../types'
import { loadAppConfig, rememberLastLanguage, resolveStartupLanguage } from './storage'
import { noteLanguageChanged } from './languageIntent'

// 冷启动语言裁决：项目语言 > AppConfig.lastLanguage > zh-CN。
// 关键点是把「项目没有语言记录」与「项目明确选了 zh-CN」区分开。

const baseConfig = (over: Partial<AppConfig> = {}): AppConfig => ({
  recentProjects: [],
  lastProjectPath: null,
  maxRecentProjects: 10,
  ...over,
})

let savedConfigs: AppConfig[]
let projectSettings: Record<string, { success: boolean; settings?: { language?: string } }>

beforeEach(() => {
  savedConfigs = []
  projectSettings = {}
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    loadAppConfig: vi.fn(async () => ({ success: true, config: baseConfig() })),
    saveAppConfig: vi.fn(async (config: AppConfig) => {
      savedConfigs.push(config)
      return { success: true }
    }),
    loadGeneralSettings: vi.fn(async (projectPath: string) =>
      projectSettings[projectPath] ?? { success: false }),
  }
})

describe('冷启动语言（AppConfig.lastLanguage）', () => {
  it('无项目且无 lastLanguage：回落 zh-CN', async () => {
    expect(await resolveStartupLanguage(baseConfig())).toBe('zh-CN')
  })

  it('无项目但有 lastLanguage：按记录（en-US）', async () => {
    expect(await resolveStartupLanguage(baseConfig({ lastLanguage: 'en-US' }))).toBe('en-US')
  })

  it('lastLanguage 非法：回落 zh-CN', async () => {
    expect(await resolveStartupLanguage(baseConfig({ lastLanguage: 'xx-YY' as never }))).toBe('zh-CN')
  })

  it('有项目且项目有语言记录：项目优先于 lastLanguage', async () => {
    projectSettings['/tmp/p'] = { success: true, settings: { language: 'zh-CN' } }
    expect(await resolveStartupLanguage(baseConfig({ lastProjectPath: '/tmp/p', lastLanguage: 'en-US' }))).toBe('zh-CN')
    projectSettings['/tmp/q'] = { success: true, settings: { language: 'en-US' } }
    expect(await resolveStartupLanguage(baseConfig({ lastProjectPath: '/tmp/q', lastLanguage: 'zh-CN' }))).toBe('en-US')
  })

  it('有项目但项目没有语言记录（旧 general.json / 文件缺失）：用 lastLanguage', async () => {
    projectSettings['/tmp/legacy'] = { success: true, settings: {} }
    expect(await resolveStartupLanguage(baseConfig({ lastProjectPath: '/tmp/legacy', lastLanguage: 'en-US' }))).toBe('en-US')
    expect(await resolveStartupLanguage(baseConfig({ lastProjectPath: '/tmp/missing', lastLanguage: 'en-US' }))).toBe('en-US')
  })

  it('旧 general.json 里非法 language 值同样视为无记录', async () => {
    projectSettings['/tmp/bad'] = { success: true, settings: { language: 'klingon' } }
    expect(await resolveStartupLanguage(baseConfig({ lastProjectPath: '/tmp/bad', lastLanguage: 'en-US' }))).toBe('en-US')
    expect(await resolveStartupLanguage(baseConfig({ lastProjectPath: '/tmp/bad' }))).toBe('zh-CN')
  })
})

describe('rememberLastLanguage', () => {
  it('读-合并-写：保留其它字段，只更新 lastLanguage', async () => {
    ;(window as unknown as { electronAPI: { loadAppConfig: unknown } }).electronAPI.loadAppConfig = vi.fn(async () => ({
      success: true,
      config: baseConfig({
        lastProjectPath: '/tmp/p',
        sidebarNavOrder: ['agents', 'workflows'],
        assetRoot: 'pi',
      }),
    }))

    await rememberLastLanguage('en-US')
    expect(savedConfigs).toHaveLength(1)
    expect(savedConfigs[0]).toMatchObject({
      lastLanguage: 'en-US',
      lastProjectPath: '/tmp/p',
      sidebarNavOrder: ['agents', 'workflows'],
      assetRoot: 'pi',
    })
  })

  it('与当前值相同不写盘；非法值按 zh-CN 记录', async () => {
    ;(window as unknown as { electronAPI: { loadAppConfig: unknown } }).electronAPI.loadAppConfig = vi.fn(async () => ({
      success: true,
      config: baseConfig({ lastLanguage: 'en-US' }),
    }))
    await rememberLastLanguage('en-US')
    expect(savedConfigs).toHaveLength(0)

    await rememberLastLanguage('xx-YY' as never)
    expect(savedConfigs).toHaveLength(1)
    expect(savedConfigs[0].lastLanguage).toBe('zh-CN')
  })

  it('加载/保存失败不抛错（语言切换不能因配置写失败而中断）', async () => {
    ;(window as unknown as { electronAPI: { saveAppConfig: unknown } }).electronAPI.saveAppConfig = vi.fn(async () => ({ success: false }))
    await expect(rememberLastLanguage('en-US')).resolves.toBeUndefined()
  })
})

describe('loadAppConfig：旧配置没有 lastLanguage', () => {
  it('解析后 lastLanguage 为 undefined，其它字段不受影响', async () => {
    const config = await loadAppConfig()
    expect(config.lastLanguage).toBeUndefined()
    expect(config.lastProjectPath).toBeNull()
  })
})

// P2 回归：lastLanguage 并发写必须串行且后发优先，且不能让旧写入覆盖新值。
describe('rememberLastLanguage：并发/快速切换竞态', () => {
  it('快速切换 en → zh：只落盘最后一次（旧写入被下一次语言变化作废）', async () => {
    const first = rememberLastLanguage('en-US')
    // 模拟第二次 changeAppLanguage（LanguageSettingRow）推进语言代号。
    noteLanguageChanged()
    const second = rememberLastLanguage('zh-CN')
    await Promise.all([first, second])

    expect(savedConfigs.map((config) => config.lastLanguage)).toEqual(['zh-CN'])
  })

  it('读盘期间切到更新的语言：旧语言放弃写入，不覆盖新值', async () => {
    let resolveLoad: ((value: unknown) => void) | null = null
    const slowLoad = new Promise((resolve) => { resolveLoad = resolve })
    ;(window as unknown as { electronAPI: { loadAppConfig: unknown } }).electronAPI.loadAppConfig =
      vi.fn(() => slowLoad)

    const writing = rememberLastLanguage('en-US')
    // 让写盘任务进入 loadAppConfig 的 await。
    await Promise.resolve()
    // 模拟切项目：changeAppLanguage 推进代号。
    noteLanguageChanged()
    resolveLoad!({ success: true, config: baseConfig() })
    await writing

    expect(savedConfigs).toHaveLength(0)
  })

  it('排队期间没有新的语言变化时，按发起顺序串行落盘', async () => {
    const first = rememberLastLanguage('en-US')
    const second = rememberLastLanguage('zh-CN')
    await Promise.all([first, second])

    // 第二次读到第一次写过的 en，再写 zh：最终值正确，且没有互相覆盖成旧值。
    expect(savedConfigs.map((config) => config.lastLanguage)).toEqual(['en-US', 'zh-CN'])
  })
})
