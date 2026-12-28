#!/usr/bin/env node
// 主进程错误文案本地化 E2E：真实 Electron + 临时项目 + 临时 userData。
//
// 覆盖：
//  1. 真实 IPC（renderer → preload → ipcMain wrapper）四类失败：
//     - 读取不存在的工作流实例（core throw → IPC error）
//     - 保存非法资产名（asset-write 失败 + 中文片段拼接）
//     - 资产同步前置校验（review-sync gate）
//     - CLI 安装失败（#148 已有的 tMain 路径，回归保护）
//  2. 真实 toast：设置页点「Install CLI」，检查 toast 文案。
//  3. en 项目全英文、zh 项目中文原文不变；两张截图存档。
//
// 端口避开已占用段（519x / 539x / 9xxx）。
// 前置：pnpm build && pnpm build:electron（脚本会检查 dist 存在）
// E2E 封闭性：CLI 安装失败路径通过 OCEAN_TEST_CLI_SANDBOX=1 显式注入（不依赖 electron/dist/cli/ocean
// 是否存在，也不读写宿主真实 HOME / PATH / /usr/local/bin），因此「有 CLI / 无 CLI」两种环境结果一致。
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-i18n-review/error-messages-e2e'
const VITE_PORT = 5417
const CDP_PORT = 9417
const APP_URL = `http://127.0.0.1:${VITE_PORT}`
const PROJ_EN = path.join(BASE, 'project-en')
const PROJ_ZH = path.join(BASE, 'project-zh')
const USER = path.join(BASE, 'userdata')
const HOME_DIR = path.join(BASE, 'home')
const OUT = path.join(BASE, 'result.json')
const SHOTS = path.join(WT, 'scripts', 'e2e', 'screenshots', 'error-messages')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sh = (cmd, allow = false) => {
  try { return execSync(cmd, { encoding: 'utf8' }).trim() } catch (error) { if (allow) return ''; throw error }
}
const portPids = (port) => sh(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`, true).split('\n').filter(Boolean)
const portBusy = (port) => portPids(port).length > 0
const CJK = /[\u3400-\u9fff]/

let vite = null
let app = null
let sess = null
let msgId = 0
const pending = new Map()
const checks = []
const failures = []

function record(name, ok, detail) {
  checks.push({ name, ok, detail })
  if (!ok) failures.push({ name, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` :: ${JSON.stringify(detail)}`}`)
}

function writeResult(extra = {}) {
  fs.mkdirSync(BASE, { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify({ checks, failures, ...extra }, null, 2))
}

class Session {
  constructor(ws) {
    this.ws = ws
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.id && pending.has(message.id)) {
        pending.get(message.id)(message.result ?? message.error)
        pending.delete(message.id)
      }
    }
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++msgId
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)) }, 20000)
      pending.set(id, (result) => { clearTimeout(timer); resolve(result) })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result?.result?.value
  }
  async screenshot(file) {
    // 用 jpeg 控制体积（PR 里要贴图，两张总大小压在 250KB 以内）
    const shot = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'))
  }
}

async function waitHttp(url, timeout = 60000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try { if ((await fetch(url)).ok) return true } catch {}
    await sleep(300)
  }
  return false
}

async function waitPortFree(port, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (!portBusy(port)) return true
    await sleep(200)
  }
  return false
}

async function discover(timeout = 90000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()
      const page = pages.find((item) => item.type === 'page' && item.url.includes(String(VITE_PORT)))
      if (page) return page
    } catch {}
    await sleep(400)
  }
  return null
}

async function waitFor(expression, timeout = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await sess.eval(`!!(${expression})`)) return true
    await sleep(200)
  }
  return false
}

async function clickByText(candidates) {
  const list = Array.isArray(candidates) ? candidates : [candidates]
  return sess.eval(`(() => {
    const wanted = ${JSON.stringify(list)}
    const node = [...document.querySelectorAll('button')].find((button) => wanted.some((w) => button.textContent.trim() === w))
    if (!node) return false
    node.click()
    return true
  })()`)
}

async function launchApp() {
  if (!await waitPortFree(CDP_PORT)) throw new Error('CDP port still busy before launch')
  const electronLog = fs.openSync(path.join(BASE, `electron-${Date.now()}.log`), 'a')
  app = spawn(path.join(WT, 'node_modules/.bin/electron'), [
    'electron/launch.cjs',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${USER}`,
  ], {
    cwd: WT,
    detached: true,
    stdio: ['ignore', electronLog, electronLog],
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: APP_URL,
      // 封闭性：无论宿主是否已 build:cli / 是否装过 ocean CLI，都稳定走「CLI 缺失」失败路径。
      // （launch.cjs 仅在非打包态识别该开关：注入不存在的 binaryPath + 关闭 shell/PATH 探测）
      OCEAN_TEST_CLI_SANDBOX: '1',
      HOME: HOME_DIR,
    },
  })
  const page = await discover()
  if (!page) throw new Error('no CDP page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  sess = new Session(ws)
  await sess.send('Runtime.enable')
  await sess.send('Page.enable')
  if (!await waitFor(`document.querySelector('aside')`, 45000)) throw new Error('app shell not ready')
}

async function stopApp() {
  try { sess?.ws?.close() } catch {}
  sess = null
  if (app) {
    try { process.kill(-app.pid, 'SIGTERM') } catch {}
    app = null
    await sleep(800)
  }
  if (portBusy(CDP_PORT)) sh(`pkill -9 -f "remote-debugging-port=${CDP_PORT}"`, true)
  if (!await waitPortFree(CDP_PORT)) throw new Error('CDP port did not free')
}

async function switchToProject(projectPath, lang) {
  const switchTexts = lang === 'en-US' ? ['Switch Project', '切换项目'] : ['切换项目', 'Switch Project']
  if (!await clickByText(switchTexts)) throw new Error(`switch project button missing (${lang})`)
  if (!await waitFor(`!document.querySelector('aside')`, 20000)) throw new Error('project selection page not shown')
  const clicked = await sess.eval(`(() => {
    const node = [...document.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(projectPath)}))
    if (!node) return false
    node.click()
    return true
  })()`)
  if (!clicked) throw new Error(`project card missing: ${projectPath}`)
  if (!await waitFor(`document.querySelector('aside')`, 30000)) throw new Error(`project did not open: ${projectPath}`)
  await sleep(600)
}

// 真实 IPC 失败路径：全部经 preload → ipcMain wrapper
const ipcProbe = `(async () => {
  const api = window.electronAPI
  const out = {}
  out.instance = await api.readInstanceDetail('ghost-workflow', 'ghost-instance')
  out.invalidAsset = await api.saveNodeFile('', '')
  out.syncPlan = await api.reviewSyncPlan()
  out.installCli = await api.installCli()
  return {
    instance: out.instance && out.instance.error,
    invalidAsset: out.invalidAsset && out.invalidAsset.error,
    syncPlan: out.syncPlan && (out.syncPlan.error || out.syncPlan.syncError),
    installCli: out.installCli && out.installCli.error,
    successFlags: {
      instance: out.instance && out.instance.success,
      invalidAsset: out.invalidAsset && out.invalidAsset.success,
      syncPlan: out.syncPlan && out.syncPlan.success,
      installCli: out.installCli && out.installCli.success,
    },
  }
})()`

async function collectIpcProbe(label, expectEnglish) {
  const result = await sess.eval(ipcProbe)
  const fields = ['instance', 'invalidAsset', 'syncPlan', 'installCli']
  for (const field of fields) {
    const value = result?.[field]
    const okString = typeof value === 'string' && value.length > 0
    const hasCjk = okString && CJK.test(value)
    record(`${label} ${field} 文案可读`, okString, { value })
    if (expectEnglish) {
      record(`${label} ${field} 全英文`, okString && !hasCjk, { value })
    } else if (field === 'instance') {
      // launch.cjs:725 的 'Instance not found' 是本 PR 之前就硬编码成英文的文案，
      // 这里只确认它没被改动（不是中文，也不应该被"翻回去"）。
      record(`${label} ${field} 维持既有硬编码英文`, value === 'Instance not found', { value })
    } else {
      record(`${label} ${field} 保持中文`, okString && hasCjk, { value })
    }
  }
  record(`${label} success 标志保持 false`, Object.values(result?.successFlags || {}).every((v) => v === false), result?.successFlags)
  return result
}

async function triggerInstallToast(lang, shotFile) {
  const settingsLabels = lang === 'en-US' ? ['Settings'] : ['设置']
  const generalLabels = lang === 'en-US' ? ['General'] : ['通用']
  const installLabels = lang === 'en-US' ? ['Install CLI', 'Reinstall CLI'] : ['安装 CLI', '重新安装 CLI', '安装']
  const opened = await clickByText(settingsLabels)
  record(`${lang} 设置入口`, opened, { settingsLabels })
  if (!opened) return null
  if (!await waitFor(`[...document.querySelectorAll('button')].some((b) => ${JSON.stringify(generalLabels)}.includes(b.textContent.trim()))`)) {
    record(`${lang} 通用页入口`, false, { generalLabels })
    return null
  }
  record(`${lang} 通用页入口`, await clickByText(generalLabels), { generalLabels })
  // CLI 状态探测是异步的，等按钮出现
  const buttonReady = await waitFor(`[...document.querySelectorAll('button')].some((b) => ${JSON.stringify(installLabels)}.includes(b.textContent.trim()))`, 20000)
  if (!buttonReady) {
    record(`${lang} Install CLI 按钮可见`, false, { installLabels })
    return null
  }
  record(`${lang} Install CLI 按钮可见`, await clickByText(installLabels), { installLabels })
  const toastReady = await waitFor(`[...document.querySelectorAll('p')].some((p) => /failed|失败/i.test(p.textContent || ''))`, 20000)
  const toastText = await sess.eval(`(() => {
    const items = [...document.querySelectorAll('p')].map((p) => p.textContent || '').filter((text) => /failed|失败/i.test(text))
    return items[items.length - 1] || ''
  })()`)
  record(`${lang} toast 出现`, toastReady && toastText.length > 0, { toastText })
  if (shotFile && toastReady) await sess.screenshot(shotFile)
  return toastText
}

try {
  fs.rmSync(BASE, { recursive: true, force: true })
  for (const [dir, lang] of [[PROJ_EN, 'en-US'], [PROJ_ZH, 'zh-CN']]) {
    fs.mkdirSync(path.join(dir, '.ocean', 'setting'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.ocean', 'setting', 'general.json'), JSON.stringify({ language: lang }, null, 2))
  }
  fs.mkdirSync(USER, { recursive: true })
  fs.mkdirSync(HOME_DIR, { recursive: true })
  if (portBusy(VITE_PORT) || portBusy(CDP_PORT)) throw new Error('ports busy')
  for (const rel of ['dist/index.html', 'electron/dist/core/workflow.js', 'electron/dist/source/desktop/task.js']) {
    if (!fs.existsSync(path.join(WT, rel))) throw new Error(`missing build artifact: ${rel}（先跑 pnpm build && pnpm build:electron）`)
  }
  const id = (p) => crypto.createHash('md5').update(p).digest('hex').slice(0, 16)
  fs.writeFileSync(path.join(USER, 'flow-editor-config.json'), JSON.stringify({
    recentProjects: [
      { id: id(PROJ_EN), name: 'Project EN', path: PROJ_EN, lastOpenedAt: '2026-12-28T00:00:00.000Z' },
      { id: id(PROJ_ZH), name: 'Project ZH', path: PROJ_ZH, lastOpenedAt: '2026-12-28T00:00:00.000Z' },
    ],
    lastProjectPath: PROJ_EN,
    maxRecentProjects: 10,
    sidebarNavOrder: ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings'],
    assetRoot: 'claude',
  }, null, 2))

  const viteLog = fs.openSync(path.join(BASE, 'vite.log'), 'a')
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: WT, detached: true, stdio: ['ignore', viteLog, viteLog],
  })
  if (!await waitHttp(`${APP_URL}/`)) throw new Error('vite failed')

  await launchApp()
  const lang0 = await sess.eval('document.documentElement.lang')
  record('启动进入 en 项目', lang0 === 'en-US', { lang0 })

  const enProbe = await collectIpcProbe('en', true)
  const enToast = await triggerInstallToast('en-US', path.join(SHOTS, 'en-install-toast.jpg'))
  if (enToast) record('en toast 全英文', !CJK.test(enToast), { enToast })

  await switchToProject(PROJ_ZH, 'en-US')
  const langZh = await sess.eval('document.documentElement.lang')
  record('切换到 zh 项目', langZh === 'zh-CN', { langZh })
  const zhProbe = await collectIpcProbe('zh', false)
  const zhToast = await triggerInstallToast('zh-CN', path.join(SHOTS, 'zh-install-toast.jpg'))
  if (zhToast) record('zh toast 保持中文', CJK.test(zhToast), { zhToast })

  record('en/zh 同一失败路径文案确实不同', enProbe.invalidAsset !== zhProbe.invalidAsset, {
    en: enProbe.invalidAsset, zh: zhProbe.invalidAsset,
  })

  writeResult({ enProbe, zhProbe, enToast, zhToast, screenshots: SHOTS })
  console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过；截图：${SHOTS}`)
  if (failures.length) process.exitCode = 1
} catch (error) {
  record('E2E 执行未抛异常', false, { error: String(error && error.stack || error) })
  writeResult()
  process.exitCode = 1
} finally {
  try { await stopApp() } catch (error) { console.error('stopApp failed:', error) }
  try { if (vite) process.kill(-vite.pid, 'SIGTERM') } catch {}
}
