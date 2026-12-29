#!/usr/bin/env node
// 自我进化 GUI 交互 E2E（真实 Electron + CDP）：
//   1) Review 页点开一条 pending 条目 → 详情/diff 弹层出现（DOM 变化，且无 console error）；
//   2) Settings 页切换页签（LLM → Agentic）→ 右侧内容 DOM 变化（且无 console error）。
//
// 前置条件（不满足则 SKIP 并退出 0）：
//   - 已 build：dist/index.html + electron/dist/core/workflow.js + electron/dist/source/desktop/task.js；
//   - node_modules 里有 electron；
//   - 有图形环境（macOS，或 Linux 下设置了 DISPLAY）。
// 全流程在 /tmp 沙盒里跑，不碰真实项目；端口先查后换。
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-evolve-gui-e2e'
const PROJECT = path.join(BASE, 'project')
const USER = path.join(BASE, 'userdata')
const HOME_DIR = path.join(BASE, 'home')
const OUT = path.join(BASE, 'result.json')
const SHOTS = path.join(BASE, 'screenshots')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sh = (cmd, allow = false) => {
  try { return execSync(cmd, { encoding: 'utf8' }).trim() } catch (e) { if (allow) return ''; throw e }
}
const portPids = (port) => sh(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`, true).split('\n').filter(Boolean)
const portBusy = (port) => portPids(port).length > 0
async function findFreePort(start) {
  for (let p = start; p < start + 200; p++) {
    if (portBusy(p)) continue
    const free = await new Promise((resolve) => {
      const srv = net.createServer()
      srv.once('error', () => resolve(false))
      srv.once('listening', () => srv.close(() => resolve(true)))
      srv.listen(p, '127.0.0.1')
    })
    if (free) return p
  }
  throw new Error('no free port')
}

let vite = null
let app = null
let sess = null
let CDP_PORT = 0
let msgId = 0
const pending = new Map()
const checks = []
const failures = []
let consoleErrors = []
let collecting = false

function record(name, ok, detail) {
  checks.push({ name, ok, detail })
  if (!ok) failures.push({ name, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` :: ${JSON.stringify(detail)}`}`)
}
function writeResult(extra = {}) {
  fs.mkdirSync(BASE, { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify({ checks, failures, consoleErrors, ...extra }, null, 2))
}

class Session {
  constructor(ws) {
    this.ws = ws
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.id && pending.has(message.id)) {
        pending.get(message.id)(message.result ?? message.error)
        pending.delete(message.id)
        return
      }
      this.#onEvent(message)
    }
  }
  #onEvent(message) {
    if (!collecting) return
    if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      const text = (message.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
      consoleErrors.push({ kind: 'console.error', text })
    } else if (message.method === 'Runtime.exceptionThrown') {
      const d = message.params?.exceptionDetails
      consoleErrors.push({ kind: 'exception', text: d?.exception?.description || d?.text || 'exception' })
    } else if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') {
      consoleErrors.push({ kind: 'log.error', text: message.params.entry.text })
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
async function discover(cdpPort, vitePort, timeout = 90000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()
      const page = pages.find((item) => item.type === 'page' && item.url.includes(String(vitePort)))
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
    const nodes = [...document.querySelectorAll('button,[role=button],a')]
    const node = nodes.find((b) => wanted.some((w) => (b.textContent || '').trim() === w))
      || nodes.find((b) => wanted.some((w) => (b.textContent || '').includes(w)))
    if (!node) return false
    node.click()
    return true
  })()`)
}

async function launchApp(vitePort, cdpPort) {
  if (!await waitPortFree(cdpPort)) throw new Error('CDP port still busy before launch')
  const electronLog = fs.openSync(path.join(BASE, `electron-${Date.now()}.log`), 'a')
  app = spawn(path.join(WT, 'node_modules/.bin/electron'), [
    'electron/launch.cjs',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${USER}`,
  ], {
    cwd: WT,
    detached: true,
    stdio: ['ignore', electronLog, electronLog],
    env: { ...process.env, VITE_DEV_SERVER_URL: `http://127.0.0.1:${vitePort}`, OCEAN_TEST_CLI_SANDBOX: '1', HOME: HOME_DIR },
  })
  const page = await discover(cdpPort, vitePort)
  if (!page) throw new Error('no CDP page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  sess = new Session(ws)
  await sess.send('Runtime.enable')
  await sess.send('Page.enable')
  await sess.send('Log.enable')
  if (!await waitFor(`document.querySelector('aside')`, 45000)) throw new Error('app shell not ready')
}

async function stopApp(cdpPort) {
  try { sess?.ws?.close() } catch {}
  sess = null
  if (app) { try { process.kill(-app.pid, 'SIGTERM') } catch {}; app = null; await sleep(800) }
  if (portBusy(cdpPort)) sh(`pkill -9 -f "remote-debugging-port=${cdpPort}"`, true)
  await waitPortFree(cdpPort)
}

function preconditions() {
  const missing = []
  for (const rel of ['dist/index.html', 'electron/dist/core/workflow.js', 'electron/dist/source/desktop/task.js', 'node_modules/.bin/electron']) {
    if (!fs.existsSync(path.join(WT, rel))) missing.push(rel)
  }
  if (missing.length) return { ok: false, reason: `缺少构建产物/依赖: ${missing.join(', ')}（先跑 pnpm build && pnpm build:electron）` }
  if (process.platform !== 'darwin' && !process.env.DISPLAY) return { ok: false, reason: '无图形环境（Linux 需 DISPLAY）' }
  return { ok: true }
}

async function bundleSeedWorker(cdpPortUnused) {
  const { build } = await import('esbuild')
  const out = path.join(BASE, 'seed-review-entry.cjs')
  fs.mkdirSync(BASE, { recursive: true })
  await build({ entryPoints: [path.join(WT, 'scripts', 'e2e', 'seed-review-entry.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' })
  return out
}

async function main() {
  const pre = preconditions()
  if (!pre.ok) {
    console.log(`SKIP evolve-gui-interactions: ${pre.reason}`)
    writeResult({ skipped: true, reason: pre.reason })
    return
  }
  const NAME = 'E2E待审节点'
  const vitePort = await findFreePort(5417)
  const cdpPort = await findFreePort(9417)
  CDP_PORT = cdpPort
  console.log(`ports: vite=${vitePort} cdp=${cdpPort}`)

  // 用唯一沙盒目录，避免旧数据干扰（不删除宿主真实文件）
  fs.rmSync(BASE, { recursive: true, force: true })
  fs.mkdirSync(PROJECT, { recursive: true })
  fs.mkdirSync(path.join(PROJECT, '.ocean', 'setting'), { recursive: true })
  fs.writeFileSync(path.join(PROJECT, '.ocean', 'setting', 'general.json'), JSON.stringify({ language: 'en-US' }, null, 2))
  fs.mkdirSync(USER, { recursive: true })
  fs.mkdirSync(HOME_DIR, { recursive: true })

  // 真实 initReviewGit + enqueue 种子
  const seedCjs = await bundleSeedWorker()
  const seedOut = sh(`node ${JSON.stringify(seedCjs)} ${JSON.stringify(PROJECT)} ${JSON.stringify(NAME)}`)
  const seed = JSON.parse(seedOut)
  record('种子：开启托管 + 投递 pending 条目', seed.init?.success === true && seed.res?.queued === true, seed)

  const id = (p) => crypto.createHash('md5').update(p).digest('hex').slice(0, 16)
  fs.writeFileSync(path.join(USER, 'flow-editor-config.json'), JSON.stringify({
    recentProjects: [{ id: id(PROJECT), name: 'Evolve E2E', path: PROJECT, lastOpenedAt: '2026-12-29T00:00:00.000Z' }],
    lastProjectPath: PROJECT,
    maxRecentProjects: 10,
    sidebarNavOrder: ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings'],
    assetRoot: 'claude',
  }, null, 2))

  const viteLog = fs.openSync(path.join(BASE, 'vite.log'), 'a')
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], {
    cwd: WT, detached: true, stdio: ['ignore', viteLog, viteLog],
  })
  if (!await waitHttp(`http://127.0.0.1:${vitePort}/`)) throw new Error('vite failed')
  await launchApp(vitePort, cdpPort)

  // —— 交互开始，开始统计 console error ——
  consoleErrors = []
  collecting = true

  // 1) Review：点开 pending 条目 → 详情弹层出现
  record('进入 Review 页', await clickByText(['Review', '审核']), {})
  const cardReady = await waitFor(`[...document.querySelectorAll('h3')].some((h) => (h.textContent||'').trim() === ${JSON.stringify(NAME)})`, 30000)
  record('Review 列表出现 pending 卡片', cardReady, { name: NAME })
  const overlayBefore = await sess.eval(`document.querySelectorAll('[class*="fixed"][class*="inset-0"]').length`)
  const clicked = cardReady && await sess.eval(`(() => {
    const h = [...document.querySelectorAll('h3')].find((x) => (x.textContent||'').trim() === ${JSON.stringify(NAME)})
    if (!h) return false
    h.click()
    return true
  })()`)
  record('点击 pending 条目', clicked === true, { clicked })
  const modalReady = await waitFor(`[...document.querySelectorAll('h2')].some((h) => (h.textContent||'').trim() === ${JSON.stringify(NAME)})`, 20000)
  const overlayAfter = await sess.eval(`document.querySelectorAll('[class*="fixed"][class*="inset-0"]').length`)
  record('打开详情弹层（DOM 变化：弹层 h2 + overlay 增加）', modalReady && overlayAfter > overlayBefore, { overlayBefore, overlayAfter, modalReady })
  await sess.screenshot(path.join(SHOTS, 'review-detail.jpg'))

  // 2) Settings：切换页签 LLM → Agentic，右侧内容 DOM 变化
  record('进入 Settings 页', await clickByText(['Settings', '设置']), {})
  const settingsReady = await waitFor(`[...document.querySelectorAll('button')].some((b) => ['LLM','Agentic'].includes((b.textContent||'').trim()))`, 20000)
  record('Settings 侧栏页签可见', settingsReady, {})
  const bodyBefore = await sess.eval(`document.body.innerText`)
  const switched = settingsReady && await clickByText(['Agentic'])
  record('切换到 Agentic 页签', switched === true, { switched })
  let bodyChanged = false
  const t0 = Date.now()
  while (Date.now() - t0 < 15000) {
    const now = await sess.eval(`document.body.innerText`)
    if (now && now !== bodyBefore) { bodyChanged = true; break }
    await sleep(200)
  }
  record('切换页签后右侧内容 DOM 变化', bodyChanged, { bodyLenBefore: bodyBefore?.length })
  await sess.screenshot(path.join(SHOTS, 'settings-agentic.jpg'))

  // 3) 交互期 console error 必须为 0
  collecting = false
  record('交互期 console error 为 0', consoleErrors.length === 0, { consoleErrors })

  writeResult({ skipped: false, shots: SHOTS })
  console.log(`\n结果：${checks.length - failures.length}/${checks.length} 通过；consoleErrors=${consoleErrors.length}；截图：${SHOTS}`)
  if (failures.length) process.exitCode = 1
}

try {
  await main()
} catch (error) {
  record('E2E 执行未抛异常', false, { error: String(error && error.stack || error) })
  writeResult({ error: String(error) })
  process.exitCode = 1
} finally {
  collecting = false
  try { if (CDP_PORT) await stopApp(CDP_PORT) } catch {}
  try { if (vite) process.kill(-vite.pid, 'SIGTERM') } catch {}
}
