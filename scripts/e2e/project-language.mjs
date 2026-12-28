#!/usr/bin/env node
// 项目级语言 E2E：真实 Electron + /tmp 临时项目/临时 userData。
// 覆盖：A 切换 English 写入 general.json 且保留其它键；重启仍英文；切 B 中文；回 A 英文。
// 另覆盖行为修正：进入项目选择页保持当前语言（en 下显示 Open Folder / Recent Projects 英文，选 B 后随 B 变中文）。
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-i18n-review/project-language-e2e'
const VITE_PORT = 5293
const CDP_PORT = 9353
const APP_URL = `http://127.0.0.1:${VITE_PORT}`
const PROJ_A = path.join(BASE, 'project-a')
const PROJ_B = path.join(BASE, 'project-b')
const USER = path.join(BASE, 'userdata')
const OUT = path.join(BASE, 'result.json')
const REAL_CONFIG = path.join(process.env.HOME, 'Library/Application Support/ocean/flow-editor-config.json')
const CLI_ROOT = path.join(process.env.HOME, '.ocean/cli-root')
const A_SETTINGS = path.join(PROJ_A, '.ocean', 'setting', 'general.json')
const B_SETTINGS = path.join(PROJ_B, '.ocean', 'setting', 'general.json')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sh = (cmd, allow = false) => {
  try { return execSync(cmd, { encoding: 'utf8' }).trim() } catch (error) { if (allow) return ''; throw error }
}
const sha = (file) => fs.existsSync(file) ? sh(`shasum -a 256 "${file}"`).split(/\s+/)[0] : 'MISSING'
const portPids = (port) => sh(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`, true).split('\n').filter(Boolean)
const portBusy = (port) => portPids(port).length > 0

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
}

function writeResult(payload) {
  fs.mkdirSync(BASE, { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify({ checks, failures, ...payload }, null, 2))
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

const state = () => sess.eval(`(() => ({
  lang: document.documentElement.lang,
  hasSidebar: !!document.querySelector('aside'),
  bodyText: (document.body.innerText || '').slice(0, 1200)
}))()`)

async function clickByText(text) {
  return sess.eval(`(() => {
    const node = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === ${JSON.stringify(text)})
    if (!node) return false
    node.click()
    return true
  })()`)
}

async function clickProjectCard(projectPath) {
  return sess.eval(`(() => {
    const node = [...document.querySelectorAll('button')].find((button) => button.textContent.includes(${JSON.stringify(projectPath)}))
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
    cwd: WT, detached: true, stdio: ['ignore', electronLog, electronLog],
    env: { ...process.env, VITE_DEV_SERVER_URL: APP_URL },
  })
  const page = await discover()
  if (!page) throw new Error('no CDP page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  sess = new Session(ws)
  await sess.send('Runtime.enable')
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

async function switchToProject(projectPath) {
  const before = await state()
  const switchText = before.lang === 'en-US' ? 'Switch Project' : '切换项目'
  record('切换项目按钮存在', await clickByText(switchText), { switchText })
  if (!await waitFor(`!document.querySelector('aside')`, 20000)) throw new Error('project selection page not shown')
  // 行为修正：进入项目选择页保持切换前的界面语言（不再被强制回 zh-CN）。
  if (!await waitFor(`document.documentElement.lang === ${JSON.stringify(before.lang)}`, 20000)) {
    throw new Error(`project selection language changed from ${before.lang} to ${(await state()).lang}`)
  }
  const selection = await state()
  record('项目选择页保持切换前语言', selection.lang === before.lang, { before: before.lang, after: selection.lang })
  if (before.lang === 'en-US') {
    const pageText = await sess.eval(`document.body.innerText`)
    record('项目选择页英文文案 Open Folder', pageText.includes('Open Folder'), { head: pageText.slice(0, 400) })
    record('项目选择页英文文案 Recent Projects', pageText.includes('Recent Projects'), { head: pageText.slice(0, 400) })
  }
  record('项目卡片可见', await clickProjectCard(projectPath), { projectPath })
  if (!await waitFor(`document.querySelector('aside')`, 30000)) throw new Error(`project ${projectPath} did not open`)
}

try {
  fs.rmSync(BASE, { recursive: true, force: true })
  fs.mkdirSync(path.join(PROJ_A, '.ocean', 'setting'), { recursive: true })
  fs.mkdirSync(path.join(PROJ_B, '.ocean'), { recursive: true })
  fs.mkdirSync(USER, { recursive: true })
  if (portBusy(VITE_PORT) || portBusy(CDP_PORT)) throw new Error('ports busy')

  const beforeA = {
    webServerEnabled: true,
    reference: { graphDepth: 3, note: 'keep-nested' },
    customKey: 'keep-me',
  }
  fs.writeFileSync(A_SETTINGS, JSON.stringify(beforeA, null, 2))
  const beforeAText = fs.readFileSync(A_SETTINGS, 'utf8')
  const idA = crypto.createHash('md5').update(PROJ_A).digest('hex').slice(0, 16)
  const idB = crypto.createHash('md5').update(PROJ_B).digest('hex').slice(0, 16)
  fs.writeFileSync(path.join(USER, 'flow-editor-config.json'), JSON.stringify({
    recentProjects: [
      { id: idA, name: 'Project A', path: PROJ_A, lastOpenedAt: '2026-12-28T00:00:00.000Z' },
      { id: idB, name: 'Project B', path: PROJ_B, lastOpenedAt: '2026-12-28T00:00:00.000Z' },
    ],
    lastProjectPath: PROJ_A,
    maxRecentProjects: 10,
    sidebarNavOrder: ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings'],
    assetRoot: 'claude',
  }, null, 2))

  const realBefore = sha(REAL_CONFIG)
  const cliBefore = fs.existsSync(CLI_ROOT) ? fs.readFileSync(CLI_ROOT, 'utf8') : null

  const viteLog = fs.openSync(path.join(BASE, 'vite.log'), 'a')
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: WT, detached: true, stdio: ['ignore', viteLog, viteLog],
  })
  if (!await waitHttp(`${APP_URL}/`)) throw new Error('vite failed')

  // 第一次启动：A 没有 language，应默认中文。
  await launchApp()
  const first = await state()
  record('首次启动 A（无 language）为 zh-CN', first.lang === 'zh-CN', first)

  // 进入 设置 > 通用，点 English。
  record('设置入口存在', await clickByText('设置'), {})
  if (!await waitFor(`[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '通用')`)) throw new Error('general tab missing')
  record('通用页入口存在', await clickByText('通用'), {})
  if (!await waitFor(`!!document.querySelector('[role=radiogroup]')`)) throw new Error('language radiogroup missing')
  record('English 选项存在', await clickByText('English'), {})
  if (!await waitFor(`document.documentElement.lang === 'en-US'`, 20000)) throw new Error('language did not switch to en-US')
  await sleep(600)

  const afterSwitchA = JSON.parse(fs.readFileSync(A_SETTINGS, 'utf8'))
  const afterSwitchAText = fs.readFileSync(A_SETTINGS, 'utf8')
  record('A general.json language=en-US', afterSwitchA.language === 'en-US', afterSwitchA)
  record('A general.json 保留 webServerEnabled/reference/未知键', afterSwitchA.webServerEnabled === true && afterSwitchA.reference?.graphDepth === 3 && afterSwitchA.reference?.note === 'keep-nested' && afterSwitchA.customKey === 'keep-me', afterSwitchA)
  record('A general.json 仍为 2 空格缩进', afterSwitchAText === JSON.stringify(afterSwitchA, null, 2), { text: afterSwitchAText })
  record('项目 B 未被创建 general.json', !fs.existsSync(B_SETTINGS), { bSettings: B_SETTINGS })

  // 重启：A 仍应英文。
  await stopApp()
  await launchApp()
  if (!await waitFor(`document.documentElement.lang === 'en-US'`, 30000)) throw new Error('restart did not restore en-US')
  const second = await state()
  record('重启后 A 仍为 en-US', second.lang === 'en-US', second)

  // 切 B：B 无 language，应中文；且不得创建 B 的 general.json。
  await switchToProject(PROJ_B)
  if (!await waitFor(`document.documentElement.lang === 'zh-CN'`, 30000)) throw new Error('project B did not use zh-CN')
  const bState = await state()
  record('项目 B（无 language）为 zh-CN', bState.lang === 'zh-CN', bState)
  record('仅打开 B 不会写 general.json', !fs.existsSync(B_SETTINGS), { bSettings: B_SETTINGS })

  // 回 A：仍应英文。
  await switchToProject(PROJ_A)
  if (!await waitFor(`document.documentElement.lang === 'en-US'`, 30000)) throw new Error('project A did not restore en-US')
  const backAState = await state()
  record('回到 A 后仍为 en-US', backAState.lang === 'en-US', backAState)

  const finalA = JSON.parse(fs.readFileSync(A_SETTINGS, 'utf8'))
  record('回 A 后 general.json 未被破坏', finalA.language === 'en-US' && finalA.webServerEnabled === true && finalA.reference?.graphDepth === 3 && finalA.customKey === 'keep-me', finalA)

  const realAfter = sha(REAL_CONFIG)
  record('真实 userData 配置未被修改', realBefore === realAfter, { realBefore, realAfter })
  if (cliBefore !== null && fs.existsSync(CLI_ROOT)) fs.writeFileSync(CLI_ROOT, cliBefore)

  const summary = {
    ok: failures.length === 0,
    beforeA: JSON.parse(beforeAText),
    afterSwitchA,
    afterSwitchAText,
    projectBGeneralExists: fs.existsSync(B_SETTINGS),
    firstLanguage: first.lang,
    restartLanguage: second.lang,
    projectBLanguage: bState.lang,
    backToALanguage: backAState.lang,
    finalA,
  }
  writeResult(summary)
  if (failures.length) {
    console.error(JSON.stringify({ ok: false, failures }, null, 2))
    process.exitCode = 1
  } else {
    console.log(JSON.stringify({ ok: true, checks: checks.length, languages: {
      first: first.lang, restart: second.lang, projectB: bState.lang, backToA: backAState.lang,
    } }, null, 2))
  }
} catch (error) {
  writeResult({ ok: false, fatal: error.stack || String(error) })
  console.error(error.stack || String(error))
  process.exitCode = 1
} finally {
  try { await stopApp() } catch {}
  if (vite) { try { process.kill(-vite.pid, 'SIGTERM') } catch {} }
  if (portBusy(CDP_PORT)) sh(`pkill -9 -f "remote-debugging-port=${CDP_PORT}"`, true)
}
