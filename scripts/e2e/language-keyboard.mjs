#!/usr/bin/env node
// 真实 Electron + Chromium CDP 键盘回归：连续两轮 ArrowRight -> ArrowLeft -> Home -> End。
// 断言每一步后焦点仍停在选中的 radio 上，且一次按键只触发一次 saveGeneralSettings。
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-i18n-review/keyboard-e2e-fixed'
const VITE_PORT = 5291
const CDP_PORT = 9351
const APP_URL = `http://127.0.0.1:${VITE_PORT}`
const PROJ = path.join(BASE, 'project')
const USER = path.join(BASE, 'userdata')
const OUT = path.join(BASE, 'result.json')
const REAL_CONFIG = path.join(process.env.HOME, 'Library/Application Support/ocean/flow-editor-config.json')
const CLI_ROOT = path.join(process.env.HOME, '.ocean/cli-root')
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

async function waitFor(expression, timeout = 20000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await sess.eval(`!!(${expression})`)) return true
    await sleep(200)
  }
  return false
}

async function key(keyName, code, vk) {
  await sess.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
  await sleep(40)
  await sess.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
}

const state = () => sess.eval(`(() => {
  const active = document.activeElement
  const selected = document.querySelector('[role=radio][aria-checked=true]')
  const group = document.querySelector('[role=radiogroup]')
  return {
    lang: document.documentElement.lang,
    activeTag: active?.tagName || null,
    activeText: (active?.textContent || '').trim(),
    activeRole: active?.getAttribute?.('role') || null,
    activeChecked: active?.getAttribute?.('aria-checked') ?? null,
    selected: selected?.textContent?.trim() || null,
    busy: group?.getAttribute('aria-busy') || null,
    radios: [...document.querySelectorAll('[role=radio]')].map((node) => ({
      text: node.textContent.trim(),
      checked: node.getAttribute('aria-checked'),
      disabled: node.disabled,
      ariaDisabled: node.getAttribute('aria-disabled'),
      tabIndex: node.tabIndex,
    })),
    saveCalls: window.__saveCalls,
    cliCalls: window.__cliCalls,
    skillCalls: window.__skillCalls,
  }
})()`)

async function waitStable(expectedLanguage, expectedSelected, expectedSaves) {
  const started = Date.now()
  while (Date.now() - started < 15000) {
    const snapshot = await state()
    if (snapshot.lang === expectedLanguage && snapshot.selected === expectedSelected &&
        snapshot.busy === null && snapshot.saveCalls === expectedSaves) return snapshot
    await sleep(150)
  }
  return state()
}

try {
  fs.rmSync(BASE, { recursive: true, force: true })
  fs.mkdirSync(USER, { recursive: true })
  fs.mkdirSync(path.join(PROJ, '.ocean'), { recursive: true })
  if (portBusy(VITE_PORT) || portBusy(CDP_PORT)) throw new Error('ports busy')

  const projectId = crypto.createHash('md5').update(PROJ).digest('hex').slice(0, 16)
  fs.writeFileSync(path.join(USER, 'flow-editor-config.json'), JSON.stringify({
    recentProjects: [{ id: projectId, name: path.basename(PROJ), path: PROJ, lastOpenedAt: '2026-12-28T00:00:00.000Z' }],
    lastProjectPath: PROJ,
    maxRecentProjects: 10,
    sidebarNavOrder: ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings'],
    assetRoot: 'claude',
  }, null, 2))
  fs.mkdirSync(path.join(PROJ, '.ocean', 'setting'), { recursive: true })
  fs.writeFileSync(path.join(PROJ, '.ocean', 'setting', 'general.json'), JSON.stringify({
    webServerEnabled: true,
    reference: { graphDepth: 3 },
    unknownKey: 'keep-me',
  }, null, 2))

  const realBefore = sha(REAL_CONFIG)
  const cliBefore = fs.existsSync(CLI_ROOT) ? fs.readFileSync(CLI_ROOT, 'utf8') : null

  const viteLog = fs.openSync(path.join(BASE, 'vite.log'), 'a')
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: WT, detached: true, stdio: ['ignore', viteLog, viteLog],
  })
  if (!await waitHttp(`${APP_URL}/`)) throw new Error('vite failed')

  const electronLog = fs.openSync(path.join(BASE, 'electron.log'), 'a')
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

  if (!await waitFor(`document.querySelector('aside button')`, 40000)) throw new Error('app shell not ready')
  if (!await waitFor(`[...document.querySelectorAll('aside button')].some((button) => button.textContent.trim() === '设置')`)) throw new Error('settings nav missing')
  await sess.eval(`([...document.querySelectorAll('aside button')].find((button) => button.textContent.trim() === '设置')).click()`)
  if (!await waitFor(`[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '通用')`)) throw new Error('general tab missing')
  await sess.eval(`([...document.querySelectorAll('button')].find((button) => button.textContent.trim() === '通用')).click()`)
  if (!await waitFor(`!!document.querySelector('[role=radiogroup]')`)) throw new Error('language radiogroup missing')
  await sleep(800)

  // 语言切换前包住三个 IPC：保存调用用于验证「一次按键一次提交」，
  // CLI/skill 探测调用用于验证 P2-1（换语言不得重新探测）。
  await sess.eval(`(() => {
    window.__saveCalls = 0
    window.__cliCalls = 0
    window.__skillCalls = 0
    const originalSave = window.electronAPI.saveGeneralSettings
    const originalCheckCli = window.electronAPI.checkCliInstalled
    const originalLoadSkill = window.electronAPI.loadSkillFile
    window.electronAPI.saveGeneralSettings = (...args) => { window.__saveCalls += 1; return originalSave(...args) }
    window.electronAPI.checkCliInstalled = (...args) => { window.__cliCalls += 1; return originalCheckCli(...args) }
    window.electronAPI.loadSkillFile = (...args) => { window.__skillCalls += 1; return originalLoadSkill(...args) }
  })()`)
  await sleep(1200)

  const initial = await state()
  record('初始语言为中文且选中中文', initial.lang === 'zh-CN' && initial.selected === '中文', initial)

  await sess.eval(`document.querySelector('[role=radio][aria-checked=true]').focus()`)
  await sleep(150)

  const sequence = [
    ['ArrowRight', 'ArrowRight', 39, 'en-US', 'English'],
    ['ArrowLeft', 'ArrowLeft', 37, 'zh-CN', '中文'],
    ['Home', 'Home', 36, 'zh-CN', '中文'],
    ['End', 'End', 35, 'en-US', 'English'],
    ['ArrowRight', 'ArrowRight', 39, 'zh-CN', '中文'],
    ['ArrowLeft', 'ArrowLeft', 37, 'en-US', 'English'],
    ['Home', 'Home', 36, 'zh-CN', '中文'],
    ['End', 'End', 35, 'en-US', 'English'],
  ]

  let expectedSaves = 0
  const steps = []
  for (let index = 0; index < sequence.length; index += 1) {
    const [keyName, code, vk, expectedLanguage, expectedSelected] = sequence[index]
    const before = await state()
    await key(keyName, code, vk)
    if (expectedLanguage !== before.lang) expectedSaves += 1
    const after = await waitStable(expectedLanguage, expectedSelected, expectedSaves)
    steps.push({ round: index < 4 ? 1 : 2, key: keyName, before, after })

    record(`第${index < 4 ? 1 : 2}轮 ${keyName}: 语言=${expectedLanguage}`, after.lang === expectedLanguage, after)
    record(`第${index < 4 ? 1 : 2}轮 ${keyName}: 焦点仍在选中的 ${expectedSelected}`, after.activeRole === 'radio' && after.activeChecked === 'true' && after.activeText === expectedSelected && after.selected === expectedSelected, after)
    record(`第${index < 4 ? 1 : 2}轮 ${keyName}: 原生 disabled=false`, after.radios.every((radio) => radio.disabled === false), after.radios)
    record(`第${index < 4 ? 1 : 2}轮 ${keyName}: 一次按键一次保存`, after.saveCalls === expectedSaves, { expectedSaves, actual: after.saveCalls })
  }

  const generalPath = path.join(PROJ, '.ocean', 'setting', 'general.json')
  const config = JSON.parse(fs.readFileSync(generalPath, 'utf8'))
  record('general.json 落盘语言为最终 en-US', config.language === 'en-US', { configLanguage: config.language })
  record('general.json 其它键未被删除', config.webServerEnabled === true && config.reference?.graphDepth === 3 && config.unknownKey === 'keep-me', config)
  const realAfter = sha(REAL_CONFIG)
  record('真实 userData 配置未被修改', realBefore === realAfter, { realBefore, realAfter })
  if (cliBefore !== null && fs.existsSync(CLI_ROOT)) fs.writeFileSync(CLI_ROOT, cliBefore)

  const final = await state()
  record('切换语言未重复触发 CLI/skill 探测', final.cliCalls === initial.cliCalls && final.skillCalls === initial.skillCalls, {
    initial: { cli: initial.cliCalls, skill: initial.skillCalls },
    final: { cli: final.cliCalls, skill: final.skillCalls },
  })
  writeResult({ ok: failures.length === 0, initial, steps, final, configLanguage: config.language, realConfigUnchanged: realBefore === realAfter })
  if (failures.length) {
    console.error(JSON.stringify({ ok: false, failures }, null, 2))
    process.exitCode = 1
  } else {
    console.log(JSON.stringify({ ok: true, checks: checks.length, steps: steps.length, finalLanguage: final.lang }, null, 2))
  }
} catch (error) {
  writeResult({ ok: false, fatal: error.stack || String(error) })
  console.error(error.stack || String(error))
  process.exitCode = 1
} finally {
  try { sess?.ws?.close() } catch {}
  if (app) { try { process.kill(-app.pid, 'SIGTERM') } catch {}; await sleep(800) }
  if (vite) { try { process.kill(-vite.pid, 'SIGTERM') } catch {} }
  if (portBusy(CDP_PORT)) sh(`pkill -9 -f "remote-debugging-port=${CDP_PORT}"`, true)
}
