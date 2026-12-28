import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const tmp = mkdtempSync(join(tmpdir(), 'ocean-launch-i18n-'))
process.env.OCEAN_USER_DATA = join(tmp, 'user-data')
process.env.HOME = tmp
process.env.OCEAN_NO_DIALOG = '1'

const req = createRequire(import.meta.url)
const actualCliInstall = req('./cli-install.cjs') as {
  installCli: (options: Record<string, unknown>) => { success: boolean; error?: string }
  checkCliInstalled: (options: Record<string, unknown>) => Promise<Record<string, unknown>>
}
const stub = req('./server/electron-stub.cjs') as {
  app: unknown
  BrowserWindow: unknown
  ipcMain: unknown
  dialog: { showOpenDialog: (window: unknown, options: Record<string, unknown>) => Promise<unknown> }
  handlers: Map<string, (...args: unknown[]) => unknown>
  buildChooseFolderPrompt: (options: Record<string, unknown>) => string
  pushEmitter: { on: (event: string, listener: (payload: any) => void) => void; removeListener: (event: string, listener: (payload: any) => void) => void }
  ready: Promise<void>
}

const userDataDir = join(tmp, 'user-data')
const enProject = join(tmp, 'project-en')
const zhProject = join(tmp, 'project-zh')
const defaultProject = join(tmp, 'project-default')
const missingBinary = join(tmp, 'missing', 'ocean')
const installDir = join(tmp, 'install-target')
const malformedCli = join(tmp, 'bin', 'ocean')

for (const [project, language] of [[enProject, 'en-US'], [zhProject, 'zh-CN']] as const) {
  const settingsFile = join(project, '.ocean', 'setting', 'general.json')
  mkdirSync(dirname(settingsFile), { recursive: true })
  writeFileSync(settingsFile, JSON.stringify({ language }), 'utf-8')
}
mkdirSync(defaultProject, { recursive: true })
mkdirSync(userDataDir, { recursive: true })
mkdirSync(dirname(malformedCli), { recursive: true })
writeFileSync(malformedCli, '#!/bin/sh\nprintf "not json"\n', 'utf-8')
chmodSync(malformedCli, 0o755)
// 故意留下旧项目：项目选择页清空当前项目后，handler 不能继续读这个值来解析语言。
writeFileSync(
  join(userDataDir, 'flow-editor-config.json'),
  JSON.stringify({ lastProjectPath: enProject }),
  'utf-8',
)

const cliCalls: Array<{ kind: 'install' | 'check'; options: Record<string, unknown> }> = []
let lastOpenDialogOptions: Record<string, unknown> | null = null
stub.dialog.showOpenDialog = async (_window, options) => {
  lastOpenDialogOptions = options
  return { canceled: true, filePaths: [] }
}

const cliInstallBridge = {
  installCli: (options: Record<string, unknown>) => {
    cliCalls.push({ kind: 'install', options })
    // 保留 handler 传入的 lang，改用一个确定不存在且无副作用的二进制触发真实失败分支。
    return actualCliInstall.installCli({
      ...options,
      binaryPath: missingBinary,
      candidateDirs: [installDir],
      usePathLookup: false,
    })
  },
  checkCliInstalled: async (options: Record<string, unknown>) => {
    cliCalls.push({ kind: 'check', options })
    return actualCliInstall.checkCliInstalled({
      ...options,
      binaryPath: undefined,
      candidatePaths: [malformedCli],
      usePathLookup: false,
    })
  },
}

const Module = req('node:module') as any
const originalLoad = Module._load
Module._load = function (request: string, parent: { filename?: string }, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: stub.app,
      BrowserWindow: stub.BrowserWindow,
      ipcMain: stub.ipcMain,
      dialog: stub.dialog,
    }
  }
  if (request === './cli-install.cjs' && parent.filename?.endsWith('/electron/launch.cjs')) {
    return cliInstallBridge
  }
  return originalLoad.call(this, request, parent, isMain)
}

req('./launch.cjs')
Module._load = originalLoad

const handlers = stub.handlers
const call = (channel: string, ...args: unknown[]) => {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`missing handler: ${channel}`)
  return handler(null, ...args) as Promise<any>
}

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true })
})

describe('CLI IPC handler 语言接线', () => {
  it('尚无当前项目时忽略 appConfig.lastProjectPath，open-folder-dialog 使用中文', async () => {
    await call('open-folder-dialog')
    expect(lastOpenDialogOptions).toMatchObject({ title: '选择项目文件夹' })
  })

  it('英文项目下 install-cli 的真实失败路径返回英文 error', async () => {
    expect(await call('set-project-path', enProject)).toMatchObject({ success: true })
    const result = await call('install-cli')

    expect(result.success).toBe(false)
    expect(result.error).toContain('CLI binary not found')
    expect(result.error).toContain('Run build:cli first')
    expect(result.error).not.toMatch(/[\u3400-\u9fff]/)
    expect(cliCalls.at(-1)).toMatchObject({ kind: 'install', options: { lang: 'en-US' } })
  })

  it('中文项目下 install-cli 的真实失败路径返回中文 error', async () => {
    expect(await call('set-project-path', zhProject)).toMatchObject({ success: true })
    const result = await call('install-cli')

    expect(result.success).toBe(false)
    expect(result.error).toContain('CLI 二进制未找到')
    expect(result.error).toContain('请先运行 build:cli')
    expect(cliCalls.at(-1)).toMatchObject({ kind: 'install', options: { lang: 'zh-CN' } })
  })

  it('项目未配置 language 时 install-cli 回落中文 error', async () => {
    expect(await call('set-project-path', defaultProject)).toMatchObject({ success: true })
    const result = await call('install-cli')

    expect(result.success).toBe(false)
    expect(result.error).toContain('CLI 二进制未找到')
    expect(cliCalls.at(-1)).toMatchObject({ kind: 'install', options: { lang: 'zh-CN' } })
  })

  it('check-cli-installed 按当前项目传递语言并本地化 probe 失败文案', async () => {
    for (const [project, language, expectedError] of [
      [enProject, 'en-US', '--version --json output is not valid JSON'],
      [zhProject, 'zh-CN', '--version --json 输出不是合法 JSON'],
      [defaultProject, 'zh-CN', '--version --json 输出不是合法 JSON'],
    ] as const) {
      expect(await call('set-project-path', project)).toMatchObject({ success: true })
      const result = await call('check-cli-installed')
      expect(result.error).toBe(expectedError)
      expect(cliCalls.at(-1)).toMatchObject({ kind: 'check', options: { lang: language } })
    }
  })

  it('项目选择页清空当前项目后，open-folder-dialog 不再沿用旧项目语言', async () => {
    expect(await call('set-project-path', enProject)).toMatchObject({ success: true })
    await call('open-folder-dialog')
    expect(lastOpenDialogOptions).toMatchObject({ title: 'Select Project Folder' })

    expect(await call('set-project-path', null)).toEqual({ success: true })
    await call('open-folder-dialog')
    expect(lastOpenDialogOptions).toMatchObject({ title: '选择项目文件夹' })
  })

  it('无当前项目但已记住 lastLanguage=en-US 时，open-folder-dialog 使用英文', async () => {
    const configFile = join(userDataDir, 'flow-editor-config.json')
    const original = readFileSync(configFile, 'utf-8')
    try {
      writeFileSync(configFile, JSON.stringify({ lastProjectPath: enProject, lastLanguage: 'en-US' }), 'utf-8')
      expect(await call('set-project-path', null)).toEqual({ success: true })
      await call('open-folder-dialog')
      expect(lastOpenDialogOptions).toMatchObject({ title: 'Select Project Folder' })
    } finally {
      writeFileSync(configFile, original, 'utf-8')
    }
  })
})

describe('主进程语言缓存（P2-1：每个 IPC 不再同步读 general.json）', () => {
  const gs = req('./server/generalSettings.cjs') as { readGeneralSettings: (p: string) => unknown }
  const realRead = gs.readGeneralSettings
  let reads = 0

  beforeAll(() => {
    gs.readGeneralSettings = (p: string) => { reads++; return realRead(p) }
  })
  afterAll(() => {
    gs.readGeneralSettings = realRead
  })

  it('同一项目连续 50 次 IPC 最多只读一次 general.json', async () => {
    expect(await call('set-project-path', enProject)).toMatchObject({ success: true })
    reads = 0
    for (let i = 0; i < 50; i++) await call('get-app-version')
    expect(reads).toBeLessThanOrEqual(1)
  })

  it('切换项目使缓存失效：en → zh → en 语言随之切换', async () => {
    await call('set-project-path', enProject)
    await call('open-folder-dialog')
    expect(lastOpenDialogOptions).toMatchObject({ title: 'Select Project Folder' })

    await call('set-project-path', zhProject)
    await call('open-folder-dialog')
    expect(lastOpenDialogOptions).toMatchObject({ title: '选择项目文件夹' })

    await call('set-project-path', enProject)
    await call('open-folder-dialog')
    expect(lastOpenDialogOptions).toMatchObject({ title: 'Select Project Folder' })
  })

  it('保存通用设置（语言变更）使缓存失效', async () => {
    await call('set-project-path', zhProject)
    await call('open-folder-dialog')
    expect(lastOpenDialogOptions).toMatchObject({ title: '选择项目文件夹' })
    try {
      await call('save-general-settings', { language: 'en-US' })
      await call('open-folder-dialog')
      expect(lastOpenDialogOptions).toMatchObject({ title: 'Select Project Folder' })
    } finally {
      await call('save-general-settings', { language: 'zh-CN' })
    }
  })
})

describe('Agent Loop 推送事件本地化（P2-2：webContents.send 绕过 ipcMain.handle）', () => {
  const captureAgentLoopEvents = async (project: string) => {
    await stub.ready
    await Promise.resolve()
    await call('set-project-path', project)
    const events: any[] = []
    const listener = ({ channel, payload }: { channel: string; payload: any }) => {
      if (channel === 'agent-loop-event') events.push(payload)
    }
    stub.pushEmitter.on('push', listener)
    try {
      // timeout:-1 → 循环首轮立即抛「执行超时」，稳定走 error + agent_end 推送分支
      await call('run-agent-loop', {
        provider: {}, model: 'm', tools: [], maxIterations: 1, timeout: -1, projectPath: project, task: 't',
      })
    } finally {
      stub.pushEmitter.removeListener('push', listener)
    }
    return events
  }

  it('en 项目：推送的 error 与 agent_end.result 走同一字典（英文）', async () => {
    const events = await captureAgentLoopEvents(enProject)
    expect(events.find((e) => e.type === 'error')?.data.error).toBe('Execution timed out')
    expect(events.find((e) => e.type === 'agent_end')?.data.result).toBe('Execution timed out')
  })

  it('zh 项目：推送保持中文原文', async () => {
    const events = await captureAgentLoopEvents(zhProject)
    expect(events.find((e) => e.type === 'error')?.data.error).toBe('执行超时')
  })
})
