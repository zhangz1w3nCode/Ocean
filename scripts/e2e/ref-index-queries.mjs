#!/usr/bin/env node
// 引用/图谱/影响面 读索引 E2E：真实 Electron + /tmp 沙盒 + 临时 userData + 独立端口。
// 断言桌面 reference-in/out/graph/impact 走 index、关闭索引回落 scan；截图 zh 图谱页与
// 有边/无边/悬空三种详情引用两栏；最后用 bun CLI 产物跑 reference in/out/impact 与 domain search。
import { spawn, spawnSync, execSync } from 'node:child_process'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-ref-index/e2e'
const PROJECT = path.join(BASE, 'project')
const OCEAN = path.join(PROJECT, '.ocean')
const USER = path.join(BASE, 'userdata')
const SHOTS = path.join(WT, 'assets', 'screenshots')
const RESULT = path.join(BASE, 'result.json')
const CLI_BIN = path.join(WT, 'electron', 'dist', 'cli', 'ocean')
const VITE_PORT = 5301
const CDP_PORT = 9361
const APP_URL = `http://127.0.0.1:${VITE_PORT}`

const req = (m) => createRequire(`${WT}/package.json`)(m)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sh = (cmd, allow = false) => {
  try { return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() } catch (e) { if (allow) return ''; throw e }
}
const portPids = (port) => sh(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`, true).split('\n').filter(Boolean)
const portBusy = (port) => portPids(port).length > 0
const write = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content, 'utf8') }

const checks = []
const failures = []
const record = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) failures.push({ name, detail }) }

let vite = null
let app = null
let sess = null
let msgId = 0
const pending = new Map()

class Session {
  constructor(ws) {
    this.ws = ws
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.id && pending.has(message.id)) { pending.get(message.id)(message.result ?? message.error); pending.delete(message.id) }
    }
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++msgId
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)) }, 180000)
      pending.set(id, (r) => { clearTimeout(timer); resolve(r) })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r?.result?.value
  }
}

async function waitHttp(url, timeout = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeout) { try { if ((await fetch(url)).ok) return true } catch {} await sleep(300) }
  return false
}
async function waitPortFree(port, timeout = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeout) { if (!portBusy(port)) return true; await sleep(200) }
  return false
}
async function discover(timeout = 90000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()
      const page = pages.find((p) => p.type === 'page' && p.url.includes(String(VITE_PORT)))
      if (page) return page
    } catch {}
    await sleep(400)
  }
  return null
}
async function waitFor(expression, timeout = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeout) { try { if (await sess.eval(`!!(${expression})`)) return true } catch {} await sleep(200) }
  return false
}
const clickByText = (text) => sess.eval(`(() => {
  const node = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})
  if (!node) return false
  node.click(); return true
})()`)
async function screenshot(name) {
  const shot = await sess.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(shot.data, 'base64'))
  return path.join(SHOTS, name)
}

// ---- fixture ----
const { renderReferenceFrontmatter } = req(path.join(WT, 'electron/dist/core/reference.js'))
const { buildAssetIndex, resolveAssetIndexDbPath } = req(path.join(WT, 'electron/dist/core/asset-index.js'))
const doc = (name, refs, extra = '') =>
  renderReferenceFrontmatter(`---\nname: ${name}\ndescription: ${name} 简介\n${extra}---\n\n# ${name}\n\n正文 ${name}\n`, refs)
const R = (type, name, relation) => ({ type, name, ...(relation ? { relation } : {}) })

function buildFixture() {
  fs.rmSync(PROJECT, { recursive: true, force: true })
  write(path.join(OCEAN, 'asset-root.json'), JSON.stringify({ assetRoot: 'claude' }))
  // rich：入向 = k1 引用它；出向 = 它引用 skills/base
  write(path.join(OCEAN, 'agents', 'rich-agent.md'), doc('rich-agent', [R('skills', 'base', 'uses')], 'claude:\n  model: sonnet\n'))
  write(path.join(OCEAN, 'skills', 'base', 'SKILL.md'), doc('base', []))
  write(path.join(OCEAN, 'knowledges', 'backend', 'k1.md'), doc('k1', [R('agents', 'rich-agent')]))
  // 无边
  write(path.join(OCEAN, 'agents', 'lonely-agent.md'), doc('lonely-agent', []))
  // 悬空
  write(path.join(OCEAN, 'agents', 'dangling-agent.md'), doc('dangling-agent', [R('nodes', 'missing-node')]))
  write(path.join(OCEAN, 'nodes', 'plain-node.md'), doc('plain-node', []))
  // 语言
  write(path.join(OCEAN, 'setting', 'general.json'), JSON.stringify({ language: 'zh-CN' }))
}

function buildIndexAndEnable() {
  const real = fs.realpathSync(PROJECT)
  const dbPath = resolveAssetIndexDbPath(USER, real)
  const built = buildAssetIndex({ root: PROJECT, dbPath })
  write(path.join(OCEAN, 'setting', 'index.json'), JSON.stringify({
    enabled: true,
    autoSync: { enabled: false, intervalMinutes: 15 },
    lastSync: { branch: null, commit: null, syncedAt: null, mode: null },
  }))
  return { dbPath, built }
}

function enableIndexFlag() {
  write(path.join(OCEAN, 'setting', 'index.json'), JSON.stringify({
    enabled: true,
    autoSync: { enabled: false, intervalMinutes: 15 },
    lastSync: { branch: null, commit: null, syncedAt: null, mode: null },
  }))
}

function writeAppConfig() {
  const projectId = crypto.createHash('md5').update(PROJECT).digest('hex').slice(0, 16)
  write(path.join(USER, 'flow-editor-config.json'), JSON.stringify({
    recentProjects: [{ id: projectId, name: 'Ref Index E2E', path: PROJECT, lastOpenedAt: '2026-12-30T00:00:00.000Z' }],
    lastProjectPath: PROJECT,
    lastLanguage: 'zh-CN',
    maxRecentProjects: 10,
    assetRoot: 'claude',
  }, null, 2))
}

async function launchApp() {
  if (!await waitPortFree(CDP_PORT)) throw new Error('CDP port busy before launch')
  const log = fs.openSync(path.join(BASE, 'electron.log'), 'a')
  app = spawn(path.join(WT, 'node_modules/.bin/electron'), [
    'electron/launch.cjs', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${USER}`,
  ], { cwd: WT, detached: true, stdio: ['ignore', log, log], env: { ...process.env, VITE_DEV_SERVER_URL: APP_URL } })
  const page = await discover()
  if (!page) throw new Error('no CDP page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  sess = new Session(ws)
  await sess.send('Runtime.enable')
  await sess.send('Page.enable')
  if (!await waitFor(`document.querySelector('aside')`, 60000)) throw new Error('app shell not ready')
  // 预热点：默认页是智能体，等列表把三张卡片渲染出来，避免后续切页时抓到空列表
  await waitFor(`[...document.querySelectorAll('h3')].some((h) => h.textContent.trim() === 'rich-agent')`, 40000)
}
async function stopApp() {
  try { sess?.ws?.close() } catch {}
  sess = null
  if (app) { try { process.kill(-app.pid, 'SIGTERM') } catch {}; app = null; await sleep(800) }
  if (portBusy(CDP_PORT)) sh(`pkill -9 -f "remote-debugging-port=${CDP_PORT}"`, true)
  if (!await waitPortFree(CDP_PORT)) throw new Error('CDP port did not free')
}
async function stopVite() {
  if (vite) { try { process.kill(-vite.pid, 'SIGTERM') } catch {}; vite = null; await sleep(500) }
  if (portBusy(VITE_PORT)) sh(`pkill -9 -f "vite.js --port ${VITE_PORT}"`, true)
}

async function openAgentDetail(name) {
  const sel = JSON.stringify(name)
  // 回到智能体页；首屏数据可能还在加载，最多重试 10 次，每次 8s
  let found = false
  for (let attempt = 0; attempt < 10 && !found; attempt += 1) {
    await clickByText('智能体')
    found = await waitFor(`[...document.querySelectorAll('h3')].some((h) => h.textContent.trim() === ${sel})`, 8000)
  }
  if (!found) return false
  const clicked = await sess.eval(`(() => {
    const h = [...document.querySelectorAll('h3')].find((x) => x.textContent.trim() === ${sel})
    if (!h) return false
    h.click(); return true
  })()`)
  if (!clicked) return false
  const ok = await waitFor(`document.body.innerText.includes('引用关系') && !document.body.innerText.includes('正在加载引用关系')`, 30000)
  // 把引用面板滚到滚动容器顶部，保证两栏及其行都进视口
  await sess.eval(`(() => {
    const t = [...document.querySelectorAll('h3')].find((e) => e.textContent.trim() === '引用关系')
    if (t) t.scrollIntoView({ block: 'start' })
    return !!t
  })()`)
  await sleep(500)
  return ok
}
async function closeModal() {
  await sess.eval(`(() => {
    const e = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    document.dispatchEvent(e()); window.dispatchEvent(e())
  })()`)
  await waitFor(`!document.body.innerText.includes('引用关系')`, 8000)
}

function cli(args) {
  const r = spawnSync(CLI_BIN, ['--root', PROJECT, ...args], {
    cwd: PROJECT, encoding: 'utf-8', env: { ...process.env, OCEAN_USER_DATA: USER, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const sourceOf = (s) => (/source: (index|scan)/.exec(s) || [])[1] || '(none)'

async function main() {
  for (const p of [VITE_PORT, CDP_PORT]) if (portBusy(p)) throw new Error(`port ${p} busy`)
  fs.rmSync(BASE, { recursive: true, force: true })
  buildFixture()
  const { built } = buildIndexAndEnable()
  writeAppConfig()
  record('索引已构建（assets>0）', built.assetCount > 0, { assetCount: built.assetCount, edgeCount: built.edgeCount })

  const viteLog = fs.openSync(path.join(BASE, 'vite.log'), 'a')
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: WT, detached: true, stdio: ['ignore', viteLog, viteLog],
  })
  if (!await waitHttp(`${APP_URL}/`)) throw new Error('vite failed')
  await launchApp()

  // ---- 1) 桌面 IPC 走索引 + 数据正确 ----
  const inRich = await sess.eval(`window.electronAPI.referenceIn('agents','rich-agent')`)
  const outRich = await sess.eval(`window.electronAPI.referenceOut('agents','rich-agent')`)
  const graph = await sess.eval(`window.electronAPI.referenceGraph()`)
  const impact = await sess.eval(`window.electronAPI.referenceImpact('skills','base')`)
  record('reference-in 走 index', inRich?.source === 'index', inRich)
  record('reference-in 结果 = k1', inRich?.data?.some((n) => n.kind === 'knowledges' && n.name === 'backend/k1'), inRich?.data)
  record('reference-out 走 index', outRich?.source === 'index', outRich)
  record('reference-out 结果 = skills/base（含 relation uses）', outRich?.data?.some((n) => n.kind === 'skills' && n.name === 'base' && n.relation === 'uses'), outRich?.data)
  record('reference-graph 走 index 且有 missing 节点', graph?.source === 'index' && graph?.data?.nodes?.some((n) => n.name === 'missing-node' && n.missing === true), { source: graph?.source, nodes: graph?.data?.nodes?.length, edges: graph?.data?.edges?.length })
  record('reference-impact 走 index', impact?.source === 'index' && impact?.data?.count >= 1, impact)

  // ---- 2) 关闭索引回落 scan ----
  write(path.join(OCEAN, 'setting', 'index.json'), JSON.stringify({ enabled: false }))
  const inFallback = await sess.eval(`window.electronAPI.referenceIn('agents','rich-agent')`)
  record('关闭索引后顶用回落 scan', inFallback?.source === 'scan', inFallback)
  record('回落 scan 与 index 结果集合一致', JSON.stringify(inFallback?.data) === JSON.stringify(inRich?.data), { scan: inFallback?.data, index: inRich?.data })
  enableIndexFlag() // 只把开关写回 enabled，不重建，避免干扰页面

  // ---- 3) 截图：图谱页 + 详情三种引用面板 ----
  await clickByText('资产')
  await waitFor(`document.querySelector('canvas')`, 20000)
  await sleep(2500)
  const graphShot = await screenshot('ref-index-graph-zh.png')
  record('图谱页截图', fs.existsSync(graphShot), graphShot)

  const richShot = await openAgentDetail('rich-agent')
  const richShotPath = await screenshot('ref-index-detail-rich-zh.png')
  record('rich-agent 详情引用两栏（有边）截图', richShot && fs.existsSync(richShotPath), richShotPath)
  await closeModal()

  const lonely = await openAgentDetail('lonely-agent')
  const lonelyShot = await screenshot('ref-index-detail-empty-zh.png')
  record('lonely-agent 详情引用两栏（无边）截图', lonely && fs.existsSync(lonelyShot), lonelyShot)
  await closeModal()

  const dangling = await openAgentDetail('dangling-agent')
  const danglingShot = await screenshot('ref-index-detail-dangling-zh.png')
  record('dangling-agent 详情引用两栏（悬空）截图', dangling && fs.existsSync(danglingShot), danglingShot)
  await closeModal()

  await stopApp()
  await stopVite()

  // ---- 4) CLI 四个命令（bun 产物 + 同一 index.sqlite）----
  const cliCases = [
    ['reference', 'in', 'agents/rich-agent', '--json'],
    ['reference', 'out', 'agents/rich-agent', '--json'],
    ['reference', 'impact', 'skills/base', '--depth', '2', '--json'],
    ['knowledge', 'domain', 'search', 'back', '--json'],
  ]
  const cliResults = {}
  for (const args of cliCases) {
    const r = cli(args)
    cliResults[args.join(' ')] = { code: r.code, source: sourceOf(r.stderr), stdout: r.stdout.slice(0, 400) }
    record(`CLI ${args.join(' ')} 走 index`, r.code === 0 && sourceOf(r.stderr) === 'index', { code: r.code, source: sourceOf(r.stderr) })
  }
  record('CLI domain search 匹配 backend', cliResults['knowledge domain search back --json']?.stdout.includes('backend'), cliResults['knowledge domain search back --json'])

  write(RESULT, JSON.stringify({ ok: failures.length === 0, checks, failures, cliResults, screenshots: { graphShot, richShotPath, lonelyShot, danglingShot } }, null, 2))
  console.log(JSON.stringify({ ok: failures.length === 0, checks: checks.length, failures: failures.length, result: RESULT }, null, 2))
  if (failures.length) process.exitCode = 1
}

try {
  await main()
} catch (error) {
  write(RESULT, JSON.stringify({ ok: false, error: String(error?.stack || error), checks, failures }, null, 2))
  console.error(String(error?.stack || error))
  await stopApp().catch(() => {})
  await stopVite().catch(() => {})
  process.exitCode = 1
}
