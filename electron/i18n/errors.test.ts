import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { matchMainErrorMessage, localizeMainErrorMessage } from '../../src/i18n/mainErrorMessages'
import { auditDictionaries, buildZhSnapshot } from '../../scripts/i18n/build-main-error-dictionaries.mjs'
import { collectMainErrorStrings } from '../../scripts/i18n/extract-electron-error-strings.mjs'

const req = createRequire(import.meta.url)
const errors = req('./errors.cjs') as {
  TARGET_LANGUAGE: string
  installIpcErrorLocalization: (ipcMain: unknown, options?: Record<string, unknown>) => boolean
  localizeMessage: (message: string, language: string, options?: { onMissing?: (m: string) => void }) => string
  localizeResult: (result: unknown, language: string, options?: Record<string, unknown>) => unknown
  localizeThrown: (error: unknown, language: string, options?: Record<string, unknown>) => unknown
  localizePushEvent: (event: unknown, language: string, options?: Record<string, unknown>) => unknown
  matchMessage: (message: string) => string | null
  __resetCompiledCache: () => void
}

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const zhSnapshotFile = path.join(REPO_ROOT, 'electron', 'i18n', 'errors', 'zh.json')
const enSnapshotFile = path.join(REPO_ROOT, 'electron', 'i18n', 'errors', 'en.json')

const zhMessages = JSON.parse(readFileSync(zhSnapshotFile, 'utf8')).messages as Record<string, string>
const enMessages = JSON.parse(readFileSync(enSnapshotFile, 'utf8')).messages as Record<string, string>
const fragmentFile = path.join(REPO_ROOT, 'electron', 'i18n', 'errors', 'fragments.json')
const fragments = JSON.parse(readFileSync(fragmentFile, 'utf8')).fragments as Record<string, string>

const PLACEHOLDER = /\{\{(p\d+)\}\}/g
const fillTemplate = (template: string, values: string[]): string => {
  let index = 0
  return template.replace(PLACEHOLDER, () => values[index++ % values.length])
}
const SAMPLE_VALUES = ['示例值', '/tmp/demo', '42', 'other']
const placeholdersOf = (template: string): string[] => [...template.matchAll(PLACEHOLDER)].map((m) => m[1]).sort()

/** 极简 ipcMain 桩：只实现 handle，够验证 wrapper 的注册期拦截。 */
function createFakeIpcMain() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const ipcMain = {
    handlers,
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, listener)
    },
  }
  return ipcMain
}

async function callHandler(ipcMain: ReturnType<typeof createFakeIpcMain>, channel: string, ...args: unknown[]) {
  const handler = ipcMain.handlers.get(channel)
  if (!handler) throw new Error(`missing handler ${channel}`)
  return handler(null, ...args)
}

describe('主进程错误字典完整性', () => {
  it('源码里的每一条中文错误文案都有 en 映射（新增漏网会让本用例失败）', () => {
    const { missing } = auditDictionaries()
    expect(missing.map((key) => `${key} :: ${zhMessages[key] ?? ''}`)).toEqual([])
  })

  it('en 字典没有源码里已不存在的残留 key', () => {
    const { stale } = auditDictionaries()
    expect(stale).toEqual([])
  })

  it('zh.json 快照与源码一致（改源码后必须重新生成）', () => {
    const { messages } = buildZhSnapshot()
    expect(zhMessages).toEqual(messages)
  })

  it('en 映射的参数占位符与中文原文逐一对应', () => {
    for (const [key, zh] of Object.entries(zhMessages)) {
      expect(placeholdersOf(enMessages[key] ?? ''), `占位符不一致：${key}`).toEqual(placeholdersOf(zh))
    }
  })

  it('拼进错误文案的中文片段都有翻译，且片段仍存在于源码中', () => {
    const source = ['electron/core/asset-write.ts', 'electron/core/llm_review.ts', 'electron/core/workflow-package.ts', 'electron/source/desktop/task.ts']
      .map((file) => readFileSync(path.join(REPO_ROOT, file), 'utf8'))
      .join('\n')
    for (const [zh, en] of Object.entries(fragments)) {
      expect(en.trim().length, `片段缺少英文：${zh}`).toBeGreaterThan(0)
      expect(source.includes(zh), `片段已不在源码中，应删除：${zh}`).toBe(true)
    }
  })

  it('整句翻译后不残留中文（ASCII 参数）', () => {
    const leftovers: string[] = []
    for (const [key, zh] of Object.entries(zhMessages)) {
      const translated = errors.localizeMessage(fillTemplate(zh, ['x', '/tmp/a', '42']), 'en-US')
      if (/[\u3400-\u9fff]/.test(translated)) leftovers.push(`${key} -> ${translated}`)
    }
    expect(leftovers).toEqual([])
  })

  it('嵌套参数（中文错误文案 / 片段）也会被翻译', () => {
    expect(errors.localizeMessage('非法资产名: （除知识外的资产名不能包含 /）', 'en-US'))
      .toBe('Invalid asset name: (asset names other than knowledge must not contain /)')
    expect(errors.localizeMessage('处理人必须是字符串', 'en-US')).toBe('assignee must be a string')
    expect(errors.localizeMessage('资产托管仓库不可用，已拒绝写入（不会直写线上）: 尚未开启资产托管', 'en-US'))
      .toBe('Asset hosting repository unavailable; write refused (never bypasses review by writing online): Asset hosting is not enabled yet')
  })

  it('覆盖率：每条文案都能从中文原文翻成 en', () => {
    const failures: string[] = []
    for (const [key, zh] of Object.entries(zhMessages)) {
      const message = fillTemplate(zh, SAMPLE_VALUES)
      const translated = errors.localizeMessage(message, 'en-US')
      if (translated !== fillTemplate(enMessages[key], SAMPLE_VALUES)) failures.push(`${key} :: ${message} -> ${translated}`)
    }
    expect(failures).toEqual([])
  })
})

// P2-3 后续回归：最后一个参数为空/纯空白、且最后一个占位符前的分隔符以空白结尾时，
// 旧线性扫描会先把整串尾部空白裁掉，从而破坏分隔符，导致不命中（真实场景：API 500 + 空 body）。
describe('匹配器：尾部空参/空白分隔符回归（P2-3）', () => {
  const PLACEHOLDER_RE = /\{\{(p\d+)\}\}/g
  const isWhitespace = (c: string): boolean => /\s/.test(c)

  it('真实样例：API 请求失败 + 空 body 在 en 项目翻成英文', () => {
    const real = 'API 请求失败: 500 Internal Server Error\n'
    const expected = 'API request failed: 500 Internal Server Error\n'
    expect(errors.localizeMessage(real, 'en-US')).toBe(expected)
    expect(localizeMainErrorMessage(real, 'en-US')).toBe(expected)
  })

  // 命中面：模板以占位符结尾，且最后一个占位符前的分隔符以空白结尾。
  // 这类模板在“最后参数为空/纯空白”时最容易触发回归；逐条覆盖，防止将来再次退化。
  const trailingSeparatorTemplates = Object.entries(zhMessages).filter(([, template]) => {
    const matches = [...template.matchAll(PLACEHOLDER_RE)]
    if (matches.length === 0) return false
    const last = matches[matches.length - 1]
    if (last.index + last[0].length !== template.length) return false
    const prevEnd = matches.length > 1
      ? matches[matches.length - 2].index + matches[matches.length - 2][0].length
      : 0
    const separator = template.slice(prevEnd, last.index)
    return separator.length > 0 && isWhitespace(separator[separator.length - 1])
  })

  const collectTrailingParamFailures = (lastValue: string, stripLast: boolean): string[] => {
    const failures: string[] = []
    for (const [key, template] of trailingSeparatorTemplates) {
      const count = [...template.matchAll(PLACEHOLDER_RE)].length
      let filled = 0
      const message = template.replace(PLACEHOLDER_RE, () => (++filled === count ? lastValue : 'X'))
      // 期望值：最后一个参数按“去掉尾部空白后的取值”代入，并收敛连续空格（与 interpolate 一致）
      let expectedIdx = 0
      const expectedRaw = enMessages[key].replace(
        PLACEHOLDER_RE,
        () => (++expectedIdx === count ? (stripLast ? '' : lastValue) : 'X'),
      )
      const expected = expectedRaw.replace(/ {2,}/g, ' ')
      const gotCjs = errors.localizeMessage(message, 'en-US')
      const gotTs = localizeMainErrorMessage(message, 'en-US')
      if (gotCjs !== expected) failures.push(`CJS ${key} :: ${JSON.stringify(gotCjs)} != ${JSON.stringify(expected)}`)
      if (gotTs !== expected) failures.push(`TS ${key} :: ${JSON.stringify(gotTs)} != ${JSON.stringify(expected)}`)
    }
    return failures
  }

  it('空字符串参数：所有尾分隔符模板全部命中', () => {
    expect(trailingSeparatorTemplates.length).toBeGreaterThan(0)
    expect(collectTrailingParamFailures('', true)).toEqual([])
  })

  it('纯空白参数（空格/制表/换行/Unicode 空白）：全部命中并去掉尾随空白', () => {
    for (const ws of ['   ', '\t\n', '\u3000']) {
      expect(collectTrailingParamFailures(ws, true), JSON.stringify(ws)).toEqual([])
    }
  })

  it('分隔符尾随空白：代表模板逐字节还原', () => {
    expect(errors.localizeMessage('工作流校验未通过: abc\n草稿已保留: ', 'en-US'))
      .toBe('Workflow validation failed: abc\nThe draft has been kept: ')
    expect(errors.localizeMessage('工作流不存在: abc（没有可派生的已通过版本），请先执行 ocean workflow create ', 'en-US'))
      .toBe('Workflow does not exist: abc (no approved version to derive from); run ocean workflow create first')
  })

  it('参数缺失：缺少尾段时不误配、不抛错、不凭空补出英文尾段', () => {
    const missing = '工作流校验未通过: abc'
    expect(() => errors.localizeMessage(missing, 'en-US')).not.toThrow()
    expect(errors.localizeMessage(missing, 'en-US')).not.toMatch(/draft has been kept/i)
    // 两个参数同时为空（中间参数缺失 + 末参数为空）仍应是合法命中
    expect(errors.localizeMessage('工作流校验未通过: \n草稿已保留: ', 'en-US'))
      .toBe('Workflow validation failed: \nThe draft has been kept: ')
  })

  it('超长参数（>16KB）：直接返回原文，不抛错、不吞消息', () => {
    const huge = 'x'.repeat(17 * 1024)
    const message = `API 请求失败: 500 Internal Server Error\n${huge}`
    expect(message.length).toBeGreaterThan(16 * 1024)
    expect(errors.localizeMessage(message, 'en-US')).toBe(message)
    // 渲染层 DEV 下会对超长中文打完整 onMissing 告警（P3 已知），这里只校验返回值并静音日志
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(localizeMainErrorMessage(message, 'en-US')).toBe(message)
    } finally {
      warn.mockRestore()
    }
  })

  it('#151 基线 250 条 + #152 新增模板在非空示例参数下全部命中', () => {
    let hits = 0
    for (const [key, zh] of Object.entries(zhMessages)) {
      if (errors.localizeMessage(fillTemplate(zh, SAMPLE_VALUES), 'en-US') === fillTemplate(enMessages[key], SAMPLE_VALUES)) hits++
    }
    const total = Object.keys(zhMessages).length
    // #151 定稿基线为 250 条；#152 在其上新增了任务/工作流等错误文案，合并后应 >= 250 且逐条命中。
    expect(total).toBeGreaterThanOrEqual(250)
    expect(hits).toBe(total)
  })
})

describe('匹配器：静态文案 / 模板参数 / 未匹配回落', () => {
  it('静态文案命中', () => {
    expect(errors.localizeMessage('任务名称已存在', 'en-US')).toBe('Task name already exists')
  })

  it('带路径参数的模板命中并保留参数', () => {
    expect(errors.localizeMessage('文件不存在: /tmp/project/nodes/a.md', 'en-US'))
      .toBe('File does not exist: /tmp/project/nodes/a.md')
  })

  it('带文件名与计数的模板命中并保留参数', () => {
    expect(errors.localizeMessage('节点 a (invoke-1) 仅 3 个版本，需至少 2 个版本才能对比', 'en-US'))
      .toBe('Node a (invoke-1) has only 3 versions; at least 2 are required to compare')
  })

  it('多参数模板按原文顺序还原参数', () => {
    expect(errors.localizeMessage('无效的状态: paused，可选: todo, doing, done', 'en-US'))
      .toBe('Invalid status: paused; available: todo, doing, done')
  })

  it('剥掉 String(error) / Electron 调用前缀后再匹配', () => {
    expect(errors.localizeMessage('Error: 未选择项目目录', 'en-US')).toBe('No project selected')
    expect(errors.localizeMessage("Error invoking remote method 'load-task': Error: 任务名称已存在", 'en-US'))
      .toBe('Task name already exists')
  })

  it('未匹配返回原文，不抛错、不吞掉', () => {
    const message = '这条文案还没有进字典'
    expect(errors.localizeMessage(message, 'en-US')).toBe(message)
  })

  it('未匹配且是中文时回调 onMissing（用于 dev console.warn）', () => {
    const onMissing = vi.fn()
    errors.localizeMessage('这条文案还没有进字典', 'en-US', { onMissing })
    expect(onMissing).toHaveBeenCalledWith('这条文案还没有进字典')
  })

  it('英文系统错误（无中文）不会触发 onMissing', () => {
    const onMissing = vi.fn()
    expect(errors.localizeMessage('ENOENT: no such file or directory', 'en-US', { onMissing }))
      .toBe('ENOENT: no such file or directory')
    expect(onMissing).not.toHaveBeenCalled()
  })

  it('zh-CN 原样返回，保证中文项目逐字节不变', () => {
    for (const zh of Object.values(zhMessages)) {
      const message = fillTemplate(zh, SAMPLE_VALUES)
      expect(errors.localizeMessage(message, 'zh-CN')).toBe(message)
      expect(localizeMainErrorMessage(message, 'zh-CN')).toBe(message)
    }
  })
})

describe('匹配算法：主进程 CJS 与渲染层 TS 实现一致', () => {
  it('全部模板在两侧输出相同', () => {
    for (const zh of Object.values(zhMessages)) {
      const message = fillTemplate(zh, SAMPLE_VALUES)
      expect(localizeMainErrorMessage(message, 'en-US')).toBe(errors.localizeMessage(message, 'en-US'))
    }
  })

  it('未匹配/带前缀/空串等边界输入两侧一致', () => {
    const samples = ['', '兜底文案', 'Error: 任务名称已存在', "Error invoking remote method 'x': Error: 未选择项目目录", 'ENOENT: x']
    for (const sample of samples) {
      expect(localizeMainErrorMessage(sample, 'en-US')).toBe(errors.localizeMessage(sample, 'en-US'))
      expect(matchMainErrorMessage(sample)).toBe(errors.matchMessage(sample))
    }
  })
})

describe('ipcMain.handle 统一映射（choke point）', () => {
  const installFake = (getLanguage: () => string) => {
    const ipcMain = createFakeIpcMain()
    const warn = vi.fn()
    const installed = errors.installIpcErrorLocalization(ipcMain, { getLanguage, isDev: true, warn })
    return { ipcMain, warn, installed }
  }

  it('英文项目：error 字段被翻译，其余字段与 success 标志原样保留', async () => {
    const { ipcMain, warn } = installFake(() => 'en-US')
    ipcMain.handle('demo', () => ({ success: false, error: '任务名称已存在', code: 'EEXIST', retryable: true }))
    await expect(callHandler(ipcMain, 'demo')).resolves.toEqual({
      success: false, error: 'Task name already exists', code: 'EEXIST', retryable: true,
    })
    expect(warn).not.toHaveBeenCalled()
  })

  it('中文项目：结果对象原样返回（连对象身份都不变）', async () => {
    const { ipcMain } = installFake(() => 'zh-CN')
    const result = { success: false, error: '任务名称已存在' }
    ipcMain.handle('demo', () => result)
    await expect(callHandler(ipcMain, 'demo')).resolves.toBe(result)
  })

  it('成功结果不做任何改动', async () => {
    const { ipcMain } = installFake(() => 'en-US')
    const result = { success: true, tasks: [{ name: 'a' }] }
    ipcMain.handle('demo', async () => result)
    await expect(callHandler(ipcMain, 'demo')).resolves.toBe(result)
  })

  it('message / syncError / warnings[] 同样被翻译，未匹配项原样保留并告警', async () => {
    const { ipcMain, warn } = installFake(() => 'en-US')
    ipcMain.handle('demo', () => ({
      success: false,
      message: '无法解析的 WikiLink，已进入 unresolved: [[a]]',
      syncError: '托管分支还没有基线提交',
      warnings: ['工作流缺少 WORKFLOW.md，导入后需要重新生成设计文档', '未匹配的一条'],
    }))
    const result = await callHandler(ipcMain, 'demo') as Record<string, unknown>
    expect(result.message).toBe('Unresolvable WikiLink added to unresolved: [[a]]')
    expect(result.syncError).toBe('The hosting branch has no baseline commit yet')
    expect(result.warnings).toEqual([
      'Workflow is missing WORKFLOW.md; the design document must be regenerated after import',
      '未匹配的一条',
    ])
  })

  it('未匹配字段原样透出且只告警一次', async () => {
    const { ipcMain, warn } = installFake(() => 'en-US')
    ipcMain.handle('demo', () => ({ success: false, error: '这是一条没进字典的新错误' }))
    await expect(callHandler(ipcMain, 'demo')).resolves.toEqual({ success: false, error: '这是一条没进字典的新错误' })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('这是一条没进字典的新错误')
  })

  it('handler 抛出的异常：message 就地翻译后原样抛出（仍是 reject + Error 实例）', async () => {
    const { ipcMain } = installFake(() => 'en-US')
    ipcMain.handle('boom', () => { throw new Error('未选择项目目录') })
    await expect(callHandler(ipcMain, 'boom')).rejects.toThrow('No project selected')
  })

  it('handler 返回 undefined / 非对象时保持原值', async () => {
    const { ipcMain } = installFake(() => 'en-US')
    ipcMain.handle('nothing', () => undefined)
    ipcMain.handle('plain', () => 'abc')
    await expect(callHandler(ipcMain, 'nothing')).resolves.toBeUndefined()
    await expect(callHandler(ipcMain, 'plain')).resolves.toBe('abc')
  })

  it('重复安装不会二次包装', () => {
    const { ipcMain, installed } = installFake(() => 'en-US')
    expect(installed).toBe(true)
    expect(errors.installIpcErrorLocalization(ipcMain, { getLanguage: () => 'en-US' })).toBe(false)
  })

  it('语言解析抛错时按中文原样返回，不影响 handler', async () => {
    const { ipcMain } = installFake(() => { throw new Error('no project yet') })
    ipcMain.handle('demo', () => ({ success: false, error: '任务名称已存在' }))
    await expect(callHandler(ipcMain, 'demo')).resolves.toEqual({ success: false, error: '任务名称已存在' })
  })
})

describe('launch.cjs 接线顺序', () => {
  const launchSrc = readFileSync(path.join(REPO_ROOT, 'electron', 'launch.cjs'), 'utf8')

  it('在注册 webServerHost 的 handler 之前安装 choke point', () => {
    const installAt = launchSrc.indexOf('installIpcErrorLocalization(ipcMain')
    const webHostAt = launchSrc.indexOf("require('./server/webServerHost.cjs')")
    expect(installAt).toBeGreaterThan(-1)
    expect(webHostAt).toBeGreaterThan(-1)
    expect(installAt).toBeLessThan(webHostAt)
  })

  it('语言延迟解析到当前项目，而不是启动时固定', () => {
    expect(launchSrc).toContain('getLanguage: () => mainLanguage()')
  })

  // P1 打包回归：build.files 曾漏掉 electron/i18n/**/*.cjs，asar 里缺 errors.cjs，
  // launch.cjs 的 try/catch 静默降级 → 打包版 100 个 handler 全部不翻译。
  // 这里用 electron-builder 真实的 FileMatcher 断言 loader 与 JSON 都进 asar。
  const buildFilter = (patterns: string[]) => {
    const fileMatcherPath = req.resolve('app-builder-lib/out/fileMatcher', {
      paths: [path.dirname(req.resolve('electron-builder'))],
    })
    const { FileMatcher } = req(fileMatcherPath) as {
      FileMatcher: new (from: string, to: string, expand: (p: string) => string, patterns: string[]) => {
        createFilter: () => (file: string, stat: unknown) => boolean
      }
    }
    const filter = new FileMatcher(REPO_ROOT, REPO_ROOT, (p) => p, patterns).createFilter()
    const stat = { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false }
    return (rel: string) => filter(path.join(REPO_ROOT, rel), stat)
  }

  it('打包文件匹配器（FileMatcher）：loader 与字典 JSON 都进 asar', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
    const included = buildFilter(pkg.build.files)
    expect(included('electron/i18n/errors.cjs'), 'errors.cjs 必须在 build.files 内').toBe(true)
    expect(included('electron/i18n/errors/zh.json')).toBe(true)
    expect(included('electron/i18n/errors/en.json')).toBe(true)
    expect(included('electron/i18n/errors/fragments.json')).toBe(true)
    expect(included('electron/i18n.cjs')).toBe(true)
  })

  it('FileMatcher 能识别原始 P1 遗漏：去掉 *.cjs 规则时 loader 被排除', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
    const withoutCjs = pkg.build.files.filter((f: string) => f !== 'electron/i18n/**/*.cjs')
    expect(buildFilter(withoutCjs)('electron/i18n/errors.cjs')).toBe(false)
  })
})

describe('P2-3：多占位符匹配改为线性、无回溯', () => {
  const adversarial = (n: number) =>
    '资产 ' + 'a/'.repeat(n) + ' 在 ' + 'b 在 '.repeat(n) + ' 与 ' + 'c 与 '.repeat(n) + 'ZZZ'

  it('2.4KB 对抗输入 < 20ms 且原样返回（不再 2.5s 回溯）', () => {
    const input = adversarial(240)
    expect(input.length).toBeGreaterThanOrEqual(2400)
    let best = Infinity
    let out = ''
    for (let i = 0; i < 5; i++) {
      const t = process.hrtime.bigint()
      out = errors.localizeMessage(input, 'en-US')
      best = Math.min(best, Number(process.hrtime.bigint() - t) / 1e6)
    }
    expect(out).toBe(input)
    expect(best).toBeLessThan(20)
  })

  it('4 占位符真实模板仍正确命中并还原参数（线性匹配不误伤）', () => {
    const message = '资产 a/b 在 v1 与 v2 两个版本里都不存在（可用 ocean review list --status approved 查看已通过资产）'
    // 模板：资产 {{p1}}/{{p2}} 在 {{p3}} 与 {{p4}} 两个版本里都不存在（...）
    const translated = errors.localizeMessage(message, 'en-US')
    expect(translated).toContain('a')
    expect(translated).toContain('v1')
    expect(translated).toContain('v2')
    expect(translated).not.toMatch(/[\u3400-\u9fff]/)
  })

  it('超过长度上限的输入直接返回原文（有上界，不放大耗时）', () => {
    const huge = '文件不存在: ' + 'x'.repeat(20 * 1024)
    expect(errors.localizeMessage(huge, 'en-US')).toBe(huge)
  })
})

describe('P2-2：推送事件（绕过 ipcMain.handle 的 webContents.send）本地化', () => {
  it('en：error / result 走同一字典，其余字段与结构保留，且不改原对象', () => {
    const event = { type: 'error', data: { error: '执行超时', turn: 3 } }
    const out = errors.localizePushEvent(event, 'en-US') as any
    expect(out).not.toBe(event)
    expect(out.data.error).toBe('Execution timed out')
    expect(out.data.turn).toBe(3)
    expect(event.data.error).toBe('执行超时')
  })

  it('en：agent_end 的失败 result 翻译', () => {
    const out = errors.localizePushEvent({ type: 'agent_end', data: { success: false, result: '用户中止' } }, 'en-US') as any
    expect(out.data.result).toBe('Aborted by user')
  })

  it('en：未命中的自由文本原样保留（模型输出不会被误翻）', () => {
    const out = errors.localizePushEvent({ type: 'agent_end', data: { result: '这是模型的自定义回答' } }, 'en-US') as any
    expect(out.data.result).toBe('这是模型的自定义回答')
  })

  it('zh：原样返回同一对象（中文项目零改动）', () => {
    const event = { type: 'error', data: { error: '执行超时' } }
    expect(errors.localizePushEvent(event, 'zh-CN')).toBe(event)
  })

  it('无 data / 非对象输入安全返回', () => {
    expect(errors.localizePushEvent(null, 'en-US')).toBeNull()
    expect(errors.localizePushEvent({ type: 'x' }, 'en-US')).toEqual({ type: 'x' })
  })
})

// A7 回归：extractor 必须能识别「行注释之后的跨行正则」「=> 后的正则」，
// 否则正则里的引号/反引号会被误当成字符串起点，吞掉后续源码导致错误文案漏抽。
describe('错误文案 extractor：正则字面量识别', () => {
  const extractFromFixture = (source: string): string[] => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ocean-extractor-'))
    try {
      const file = path.join(dir, 'electron', 'core', 'sample.ts')
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, source, 'utf-8')
      return collectMainErrorStrings({ root: dir }).entries.map((entry) => entry.text)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('行注释后的跨行正则不再吞掉后续 error 文案', () => {
    const source = [
      'export function f(v: string) {',
      '  const unsafe =',
      "    // 以 YAML 指示符开头（含空格），或本身就是 '-'/'?'/':' 这类歧义值",
      "    /^[\\s\\-?:,[\\]{}#&*!|>'\"%@`]/.test(v) ||",
      '    /[\\n\\r\\t]/.test(v)',
      "  if (unsafe) return { success: false, error: '这条错误文案应该被抽取' }",
      '  return { success: true }',
      '}',
    ].join('\n')
    expect(extractFromFixture(source)).toContain('这条错误文案应该被抽取')
  })

  it('=> 后与跨行赋值后的正则同样被跳过，后续文案照常抽取', () => {
    const source = [
      'export function f(v: string) {',
      "  const isQuote = (s: string) => /^['\"`]/.test(s)",
      "  if (isQuote(v)) return { success: false, error: '箭头后的正则也要跳过' }",
      '  const re =',
      '    /[`#]/',
      "  if (re.test(v)) return { success: false, error: '跨行正则后仍要抽取' }",
      '  return { success: true }',
      '}',
    ].join('\n')
    const texts = extractFromFixture(source)
    expect(texts).toContain('箭头后的正则也要跳过')
    expect(texts).toContain('跨行正则后仍要抽取')
  })

  it('真实 frontmatter-patch.ts 的正则可以整段跳过（文件尾部探针文案能抽取）', () => {
    // 若正则未被识别，扫描会在该行错位并吞掉文件剩余部分；把探针追加到真实文件结尾，
    // 只有「完整、不错位地扫描到文件末尾」才会抽取到它。
    const source = readFileSync(path.join(REPO_ROOT, 'electron', 'core', 'frontmatter-patch.ts'), 'utf8')
    const dir = mkdtempSync(path.join(tmpdir(), 'ocean-extractor-real-'))
    try {
      const file = path.join(dir, 'electron', 'core', 'frontmatter-patch.ts')
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, source + "\nexport const __probe = { success: false, error: '真实文件尾部探针' }\n", 'utf-8')
      const texts = collectMainErrorStrings({ root: dir }).entries.map((entry) => entry.text)
      expect(texts).toContain('真实文件尾部探针')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
