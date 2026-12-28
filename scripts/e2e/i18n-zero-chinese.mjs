#!/usr/bin/env node
// 英文模式「零中文」E2E：真实 Electron + 全新临时项目 + en-US，逐页面扫描 DOM 中文点并截图。
//
// 断言口径（与审计 /tmp/ocean-i18n-zero-chinese/result.md 一致）：
//   - A/B 类 = 产品文案 / 内置内容，目标 0；
//   - C 类 = 语言 endonym（en 下 `中文` 已改为 Chinese (Simplified)）+ 用户数据/路径/项目名，允许保留。
// 本脚本不把用户数据制造出中文（项目名、任务名、节点名都用英文），因此任何 CJK 都按 A/B 处理。
//
// 前置：pnpm build && pnpm build:electron
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-i18n-zero-chinese-e2e'
const VITE_PORT = 5517
const CDP_PORT = 9517
const APP_URL = `http://127.0.0.1:${VITE_PORT}`
const PROJ = path.join(BASE, 'project-en')
const USER_EN = path.join(BASE, 'userdata-en')
const USER_COLD = path.join(BASE, 'userdata-cold')
const USER_ZH = path.join(BASE, 'userdata-zh')
const SHOTS = path.join(BASE, 'screens')
const DIAG = path.join(BASE, 'diagnostics')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sh = (cmd, allow = false) => {
  try { return execSync(cmd, { encoding: 'utf8' }).trim() } catch (error) { if (allow) return ''; throw error }
}
const portPids = (port) => sh(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`, true).split('\n').filter(Boolean)
const portBusy = (port) => portPids(port).length > 0

let vite = null
let app = null
let sess = null
let msgId = 0
const pending = new Map()
const scans = []
const failures = []

function record(name, ok, detail) {
  if (!ok) {
    failures.push({ name, detail })
    console.log(`FAIL ${name} :: ${JSON.stringify(detail).slice(0, 600)}`)
  } else {
    console.log(`PASS ${name}`)
  }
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
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)) }, 30000)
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
    const shot = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 })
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
    try { if (await sess.eval(`!!(${expression})`)) return true } catch {}
    await sleep(200)
  }
  return false
}

async function clickByText(labels, selector = 'button') {
  const list = Array.isArray(labels) ? labels : [labels]
  return sess.eval(`(() => {
    const wanted = ${JSON.stringify(list)}
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})]
    const node = nodes.find((b) => wanted.some((w) => (b.textContent || '').trim() === w))
      || nodes.find((b) => wanted.some((w) => (b.textContent || '').includes(w)))
    if (!node) return false
    node.click()
    return true
  })()`)
}

const DOM_SCAN = `(() => {
  const CJK = /[\\u3400-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]/
  const visible = (el) => {
    if (!el) return false
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  const pathOf = (el) => {
    if (!el || el.nodeType !== 1) return ''
    const parts = []
    let node = el
    while (node && node.nodeType === 1 && parts.length < 6) {
      let part = node.tagName.toLowerCase()
      if (node.id) { parts.unshift(part + '#' + node.id); break }
      const cls = [...node.classList].slice(0, 2).join('.')
      if (cls) part += '.' + cls
      parts.unshift(part)
      node = node.parentElement
    }
    return parts.join(' > ')
  }
  const out = []
  const push = (text, source, el, attr) => {
    const value = String(text || '')
    if (!CJK.test(value)) return
    out.push({
      text: value.trim().slice(0, 300),
      chars: (value.match(/[\\u3400-\\u9fff]/g) || []).length,
      source,
      attr: attr || null,
      tag: el && el.tagName ? el.tagName.toLowerCase() : null,
      selector: pathOf(el),
    })
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  let current
  while ((current = walker.nextNode())) {
    const el = current.parentElement
    if (!el || !visible(el)) continue
    if (el.closest('script,style,noscript')) continue
    push(current.nodeValue, 'textNode', el)
  }
  for (const el of document.querySelectorAll('input,textarea')) {
    if (!visible(el)) continue
    if (el.value) push(el.value, 'value', el)
    if (el.placeholder) push(el.placeholder, 'placeholder', el, 'placeholder')
  }
  for (const el of document.querySelectorAll('[title],[aria-label]')) {
    if (!visible(el)) continue
    const title = el.getAttribute('title')
    const aria = el.getAttribute('aria-label')
    if (title) push(title, 'title', el, 'title')
    if (aria) push(aria, 'aria-label', el, 'aria-label')
  }
  return {
    url: location.href,
    lang: document.documentElement.lang,
    counts: { occurrences: out.length, chars: out.reduce((sum, item) => sum + item.chars, 0) },
    occurrences: out.slice(0, 120),
    bodyText: document.body.innerText.slice(0, 2000),
  }
})()`

async function scan(state, { expectClean = true, shot = true } = {}) {
  await sleep(350)
  const result = await sess.eval(DOM_SCAN)
  const entry = { state, ...result }
  scans.push(entry)
  fs.writeFileSync(path.join(DIAG, `${state}.json`), JSON.stringify(entry, null, 2))
  if (shot) await sess.screenshot(path.join(SHOTS, `${state}.jpg`))
  if (expectClean) {
    record(`${state}: A/B 中文点 = 0`, result.counts.occurrences === 0,
      { counts: result.counts, sample: result.occurrences.slice(0, 5) })
  } else {
    record(`${state}: 中文点 > 0（反向断言）`, result.counts.occurrences > 0, result.counts)
  }
  return result
}

async function nav(label, state, opts) {
  record(`${state}: 打开导航 ${label}`, await clickByText(label), { label })
  await sleep(900)
  return scan(state, opts)
}


async function clickSelector(selector) {
  return sess.eval(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)})
    if (!node) return false
    node.click()
    return true
  })()`)
}

// 设置页左侧二级导航：必须限定在设置侧栏内，否则 'Skills'/'Knowledge' 会命中主侧边栏把页面切走。
async function clickSettingsTab(label) {
  return sess.eval(`(() => {
    const buttons = [...document.querySelectorAll('div.w-52 button')]
    const node = buttons.find((b) => (b.textContent || '').trim() === ${JSON.stringify(label)})
    if (!node) return false
    node.click()
    return true
  })()`)
}

async function pressEscape() {
  await sess.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sess.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(400)
}

async function clickContaining(text, selector = 'button, [role="button"], .cursor-pointer') {
  return sess.eval(`(() => {
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})]
    const node = nodes.find((n) => (n.textContent || '').trim().includes(${JSON.stringify(text)}))
    if (!node) return false
    node.click()
    return true
  })()`)
}

async function launchApp(userDir) {
  if (!await (async () => {
    const started = Date.now()
    while (Date.now() - started < 15000) { if (!portBusy(CDP_PORT)) return true; await sleep(200) }
    return false
  })()) throw new Error('CDP port busy')
  const log = fs.openSync(path.join(BASE, `electron-${path.basename(userDir)}-${Date.now()}.log`), 'a')
  app = spawn(path.join(WT, 'node_modules/.bin/electron'), [
    'electron/launch.cjs',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${userDir}`,
  ], { cwd: WT, detached: true, stdio: ['ignore', log, log], env: { ...process.env, VITE_DEV_SERVER_URL: APP_URL } })
  const page = await discover()
  if (!page) throw new Error('no CDP page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  sess = new Session(ws)
  await sess.send('Runtime.enable')
  await sess.send('Page.enable')
  if (!await waitFor(`document.body`, 45000)) throw new Error('page not ready')
  await sleep(1200)
}

async function stopApp() {
  try { sess?.ws?.close() } catch {}
  sess = null
  if (app) {
    try { process.kill(-app.pid, 'SIGTERM') } catch {}
    app = null
    await sleep(900)
  }
  if (portBusy(CDP_PORT)) sh(`pkill -9 -f "remote-debugging-port=${CDP_PORT}"`, true)
  const started = Date.now()
  while (Date.now() - started < 15000) { if (!portBusy(CDP_PORT)) return; await sleep(200) }
  throw new Error('CDP port did not free')
}

const writeAppConfig = (userDir, config) => {
  fs.mkdirSync(userDir, { recursive: true })
  fs.writeFileSync(path.join(userDir, 'flow-editor-config.json'), JSON.stringify(config, null, 2))
}

const resetProject = () => {
  fs.rmSync(PROJ, { recursive: true, force: true })
  fs.mkdirSync(path.join(PROJ, '.ocean', 'setting'), { recursive: true })
  fs.writeFileSync(path.join(PROJ, '.ocean', 'setting', 'general.json'), JSON.stringify({ language: 'en-US' }, null, 2))
}

// ---- 种子数据：任务（含旧中文 trace）+ 工作流（en-US 生成器产出的 WORKFLOW.md）----
const seedTasks = () => {
  const now = '2026-12-28T00:00:00.000Z'
  const writeTask = (name, status, handler, traceLines, extras = {}) => {
    const dir = path.join(PROJ, '.ocean', 'tasks', name)
    fs.mkdirSync(path.join(dir, 'trace'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'context', 'research'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'TASK.md'), `---\nname: ${name}\nstatus: ${status}\nhandler: ${handler}\nrelated_codebases: []\ntags: []\nrelated_tasks: []\ncreated_at: ${now}\nupdated_at: ${now}\n---\n\nTask body for ${name}.\n`, 'utf-8')
    fs.writeFileSync(path.join(dir, 'trace', 'trace.jsonl'), traceLines.map((line) => JSON.stringify(line)).join('\n') + '\n', 'utf-8')
    fs.writeFileSync(path.join(dir, 'context', 'research', 'background.md'), 'Research background context.\n', 'utf-8')
    for (const [k, v] of Object.entries(extras)) fs.writeFileSync(path.join(dir, k), v, 'utf-8')
  }
  // 旧数据：中文 message + 中文字段标签（验证 en 下按模式映射翻译）
  writeTask('Alpha Task', '已完成', 'Alex', [
    { ts: '2026-12-27T10:00:00.000Z', type: 'task-created', message: '创建任务' },
    { ts: '2026-12-27T10:05:00.000Z', type: 'task-updated', fields: ['处理人'], message: '更新字段：处理人' },
    { ts: '2026-12-27T10:10:00.000Z', type: 'status-changed', from: '等待处理', to: '处理中', message: '状态变更：等待处理 → 处理中' },
    { ts: '2026-12-27T10:20:00.000Z', type: 'context-created', name: 'background', folder: 'research', message: '新增上下文：research/background' },
    { ts: '2026-12-27T10:30:00.000Z', type: 'status-changed', from: '处理中', to: '已完成', message: '状态变更：处理中 → 已完成' },
  ])
  // 新数据：结构化事件（无 message）
  writeTask('Beta Task', '等待处理', 'Bailey', [
    { ts: '2026-12-28T09:00:00.000Z', type: 'task-created' },
    { ts: '2026-12-28T09:10:00.000Z', type: 'task-updated', fields: ['handler', 'tags'] },
  ])
}

const loadGenerator = async () => {
  const { build } = await import('esbuild')
  const os = await import('node:os')
  const { createRequire } = await import('node:module')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-wf-gen-'))
  const bundle = path.join(tmp, 'gen.cjs')
  await build({
    entryPoints: [path.join(WT, 'electron', 'core', 'workflow-md-generator.ts')],
    outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
  })
  const gen = createRequire(import.meta.url)(bundle)
  return { gen, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) }
}

const workflowDefs = () => {
  const node = (id, type, data = {}) => ({ id, type, position: { x: 0, y: 0 }, data })
  const edge = (id, source, target, extra = {}) => ({ id, source, target, ...extra })
  return [
    {
      name: 'release-flow',
      workflow: { id: 'wf-release', name: 'release-flow', description: 'Ship a release', inputs: ['Change list'], outputs: ['Release notes'] },
      nodes: [node('s', 'start', { label: 'Start' }), node('p', 'process', { label: 'Build' }), node('e', 'end', { label: 'End' })],
      edges: [edge('e1', 's', 'p'), edge('e2', 'p', 'e')],
    },
    {
      name: 'branch-demo',
      workflow: { id: 'wf-branch', name: 'branch-demo', description: 'Branch demo' },
      nodes: [
        node('s', 'start', { label: 'Start' }),
        node('d', 'decision', { label: 'Quality gate', condition: 'All tests pass', branches: [
          { id: 'b1', name: 'Pass' }, { id: 'b2', name: '其他', description: 'Enter this branch if none of the above match' },
        ] }),
        node('e', 'end', { label: 'End' }),
      ],
      edges: [edge('e1', 's', 'd'), edge('e2', 'd', 'e', { branchId: 'b1' }), edge('e3', 'd', 'e', { branchId: 'b2' })],
    },
    {
      name: 'invalid-demo',
      workflow: { id: 'wf-invalid', name: 'invalid-demo', description: 'Invalid demo' },
      nodes: [node('s', 'start', { label: 'Start' }), node('p', 'process', { label: 'Isolated step' }), node('e', 'end', { label: 'End' })],
      edges: [edge('e1', 's', 'e')],
    },
  ]
}

const writeWorkflows = async (root, language) => {
  const { gen, cleanup } = await loadGenerator()
  try {
    for (const def of workflowDefs()) {
      const dir = path.join(root, '.ocean', 'workflows', def.name)
      fs.mkdirSync(path.join(dir, 'meta-data'), { recursive: true })
      const graph = { ...def.workflow, nodes: def.nodes, edges: def.edges }
      const md = gen.generateWorkflowMd(graph, def.nodes, def.edges, language)
      fs.writeFileSync(path.join(dir, 'WORKFLOW.md'), md, 'utf-8')
      fs.writeFileSync(path.join(dir, 'meta-data', 'flow.json'), JSON.stringify(graph, null, 2), 'utf-8')
    }
  } finally {
    cleanup()
  }
}

try {
  fs.rmSync(BASE, { recursive: true, force: true })
  for (const dir of [SHOTS, DIAG]) fs.mkdirSync(dir, { recursive: true })
  resetProject()
  seedTasks()
  await writeWorkflows(PROJ, 'en-US')
  if (portBusy(VITE_PORT) || portBusy(CDP_PORT)) throw new Error('ports busy')
  for (const rel of ['dist/index.html', 'electron/dist/core/workflow.js', 'electron/dist/source/desktop/task.js']) {
    if (!fs.existsSync(path.join(WT, rel))) throw new Error(`missing build artifact: ${rel}`)
  }

  const viteLog = fs.openSync(path.join(BASE, 'vite.log'), 'a')
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: WT, detached: true, stdio: ['ignore', viteLog, viteLog],
  })
  if (!await waitHttp(`${APP_URL}/`)) throw new Error('vite failed')

  // ---- A1：无项目冷启动，AppConfig.lastLanguage 生效 ----
  writeAppConfig(USER_COLD, {
    recentProjects: [], lastProjectPath: null, maxRecentProjects: 10, lastLanguage: 'en-US',
    sidebarNavOrder: ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings'], assetRoot: 'claude',
  })
  await launchApp(USER_COLD)
  const coldLangOk = await waitFor(`document.documentElement.lang === 'en-US'`, 20000)
  record('A1 冷启动语言 = en-US', coldLangOk, await sess.eval('document.documentElement.lang'))
  await scan('A1-cold-start-no-project')
  await stopApp()

  // ---- A1 兼容：旧配置没有 lastLanguage → 仍 zh-CN ----
  writeAppConfig(USER_ZH, { recentProjects: [], lastProjectPath: null, maxRecentProjects: 10 })
  await launchApp(USER_ZH)
  const legacyLangOk = await waitFor(`document.documentElement.lang === 'zh-CN'`, 20000)
  record('A1 无 lastLanguage 回落 zh-CN', legacyLangOk, await sess.eval('document.documentElement.lang'))
  const coldZh = await scan('A1-cold-start-legacy-config', { expectClean: false })
  record('A1 旧配置冷启动仍显示「打开文件夹」', coldZh.bodyText.includes('打开文件夹'), coldZh.bodyText.slice(0, 80))
  await stopApp()

  // ---- 主扫描：en-US 项目 ----
  const id = (p) => `p-${path.basename(p)}`
  writeAppConfig(USER_EN, {
    recentProjects: [{ id: id(PROJ), name: 'Project EN', path: PROJ, lastOpenedAt: '2026-12-28T00:00:00.000Z' }],
    lastProjectPath: null, maxRecentProjects: 10, lastLanguage: 'en-US',
    sidebarNavOrder: ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings'], assetRoot: 'claude',
  })
  await launchApp(USER_EN)
  await scan('project-selection-en')
  const opened = await sess.eval(`(() => {
    const node = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('Project EN'))
    if (!node) return false
    node.click()
    return true
  })()`)
  record('打开临时项目', opened, opened)
  record('项目打开后语言 = en-US', await waitFor(`document.documentElement.lang === 'en-US' && document.querySelector('aside')`, 30000), true)
  await sleep(1500)

  const results = {}
  for (const [label, state] of [
    ['Agents', 'page-agents'],
    ['Skills', 'page-skills'],
    ['Knowledge', 'page-knowledge'],
    ['Assets', 'page-assets'],
    ['Workflows', 'page-workflows'],
    ['Review', 'page-review'],
    ['Tasks', 'page-tasks'],
    ['Codebases', 'page-codebases'],
    ['Resource Files', 'page-resources'],
  ]) {
    results[state] = await nav(label, state)
  }

  // 设置页各 tab
  record('打开 Settings', await clickByText(['Settings']), true)
  await sleep(800)
  results['settings-general'] = await scan('settings-general')
  for (const [label, state] of [['LLM', 'settings-llm'], ['Agentic', 'settings-agentic'], ['Sources', 'settings-sources'], ['Skills', 'settings-skills'], ['Knowledge', 'settings-knowledge']]) {
    const clicked = await clickSettingsTab(label)
    record(`Settings tab ${label}`, clicked, label)
    await sleep(900)
    results[state] = await scan(state)
  }

  // B1/B2/B3：Skills 三个模板 tab
  record('Settings 回到 Skills', await clickSettingsTab('Skills'), true)
  await sleep(800)
  for (const [label, state] of [['LLM creation', 'settings-skills-llm-create'], ['Agentic creation', 'settings-skills-agentic-create'], ['LLM optimization', 'settings-skills-llm-optimize']]) {
    const clicked = await clickByText([label])
    record(`Skills 模板 tab ${label}`, clicked, label)
    await sleep(500)
    results[state] = await scan(state)
  }


  // ---- C1：语言选项 ----
  record('Settings 回到 General', await clickSettingsTab('General'), true)
  record('General 页语言分段控件可见', await waitFor(`document.querySelector('[role="radiogroup"]')`, 15000), true)
  await sleep(400)
  const radios = await sess.eval(`[...document.querySelectorAll('[role="radio"]')].map((n) => (n.textContent || '').trim())`)
  record('C1 en 下语言选项 = Chinese (Simplified) / English', JSON.stringify(radios) === JSON.stringify(['Chinese (Simplified)', 'English']), radios)

  // ---- B8：安装 ocean-cli skill → 详情 ----
  record('B8 点击安装 ocean-cli skill', await clickByText(['Install skill', 'Reinstall skill']), true)
  await sleep(1800)
  results['settings-general-after-install'] = await scan('settings-general-after-install')
  await nav('Skills', 'page-skills-after-install')
  record('B8 打开 ocean-cli skill 详情', await clickContaining('ocean-cli'), true)
  await sleep(900)
  results['B8-skill-ocean-cli-detail'] = await scan('B8-skill-ocean-cli-detail')
  await pressEscape()

  // ---- A2/A3：任务状态筛选 + 终态徽标 ----
  await nav('Tasks', 'page-tasks-seeded')
  record('A2 打开状态筛选', await clickByText(['All statuses']), true)
  await sleep(500)
  results['A2-task-status-filter'] = await scan('A2-task-status-filter')
  await pressEscape()
  record('A3 打开已完成任务', await clickContaining('Alpha Task'), true)
  await sleep(900)
  record('A3 打开编辑弹窗', await clickSelector('[title="Edit task info"]'), true)
  await sleep(700)
  results['A3-task-terminal-badge'] = await scan('A3-task-terminal-badge')
  await pressEscape()

  // ---- A4：时间线（旧中文事件在 en 下翻译）----
  await sleep(400)
  record('A4 打开完整时间线', await clickSelector('[title="View full timeline"]'), true)
  await sleep(1500)
  const timelineClick = await sess.eval(`(() => {
    const nodes = [...document.querySelectorAll('.react-flow__node-timeline')]
    if (nodes.length < 3) return false
    nodes[2].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return true
  })()`)
  record('A4 选中状态变更事件', timelineClick, timelineClick)
  await sleep(600)
  results['A4-task-timeline'] = await scan('A4-task-timeline')
  const a4 = results['A4-task-timeline']
  record('A4 旧中文事件已翻译', (a4.bodyText || '').includes('Status changed: Pending → In progress'), (a4.bodyText || '').slice(0, 300))
  await pressEscape()
  await pressEscape()

  // ---- B6：WORKFLOW.md 详情 ----
  await nav('Workflows', 'page-workflows-seeded')
  record('B6 打开 release-flow 详情', await clickContaining('release-flow'), true)
  await sleep(1200)
  results['B6-workflow-detail'] = await scan('B6-workflow-detail')
  const b6 = results['B6-workflow-detail']
  record('B6 内容为英文模板', (b6.bodyText || '').includes('## Mandatory') || (b6.bodyText || '').includes('Mandatory'), (b6.bodyText || '').slice(0, 300))
  await pressEscape()

  // ---- B5：决策节点新增分支默认名 ----
  record('B5 打开 branch-demo 详情', await clickContaining('branch-demo'), true)
  await sleep(900)
  record('B5 进入编辑器', await clickByText(['Edit']), true)
  await sleep(1500)
  const clickedDecision = await sess.eval(`(() => {
    const node = document.querySelector('.react-flow__node-decision')
    if (!node) return false
    node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return true
  })()`)
  record('B5 选中决策节点', clickedDecision, clickedDecision)
  await sleep(600)
  record('B5 点击添加分支', await clickByText(['Add branch']), true)
  await sleep(600)
  const b5 = await scan('B5-workflow-add-branch')
  record('B5 新分支名为 Branch 2', (b5.bodyText || '').includes('Branch 2'), (b5.bodyText || '').slice(0, 300))
  await pressEscape()
  await pressEscape()
  await pressEscape()

  // ---- A5：保存校验 toast ----
  record('A5 打开 invalid-demo 详情', await clickContaining('invalid-demo'), true)
  await sleep(900)
  record('A5 进入编辑器', await clickByText(['Edit']), true)
  await sleep(1500)
  record('A5 点击保存', await clickByText(['Save']), true)
  await sleep(1200)
  const a5 = await scan('A5-workflow-save-validation')
  record('A5 校验错误为非中文', /isolated/i.test(a5.bodyText || ''), (a5.bodyText || '').slice(0, 400))
  await pressEscape()
  await pressEscape()

  // 内容断言：不能只看「没有中文」，还要确认确实渲染出了英文内置内容
  const text = (state) => (results[state]?.bodyText || '')
  record('B1 Skills LLM 创建模板为英文', text('settings-skills-llm-create').includes('You are a professional skill design assistant'), text('settings-skills-llm-create').slice(0, 160))
  record('B2 Skills LLM 优化模板为英文', text('settings-skills-llm-optimize').includes('Optimization principles'), text('settings-skills-llm-optimize').slice(0, 160))
  record('B3 Skills Agentic 创建模板为英文', text('settings-skills-agentic-create').includes('## Role'), text('settings-skills-agentic-create').slice(0, 160))
  record('B4 Knowledge Agentic 创建模板为英文', text('settings-knowledge').includes('You are a professional knowledge base document design assistant'), text('settings-knowledge').slice(0, 160))
  record('B8 装出的 ocean-cli skill 正文为英文', text('B8-skill-ocean-cli-detail').includes('Review and hosting') && text('B8-skill-ocean-cli-detail').includes('Commands'), text('B8-skill-ocean-cli-detail').slice(0, 200))
  record('A2 状态筛选选项为英文', ['Pending', 'In progress', 'Completed', 'Cancelled'].every((v) => text('A2-task-status-filter').includes(v)), text('A2-task-status-filter').slice(0, 200))
  record('A3 终态徽标为英文 Completed', text('A3-task-terminal-badge').includes('Completed') && !text('A3-task-terminal-badge').includes('已完成'), text('A3-task-terminal-badge').slice(0, 200))
  record('A4 时间线为英文结构化文案', text('A4-task-timeline').includes('Task created') && text('A4-task-timeline').includes('Fields updated'), text('A4-task-timeline').slice(0, 220))
  record('B6 WORKFLOW.md 为英文模板', text('B6-workflow-detail').includes('Mandatory') && text('B6-workflow-detail').includes('Execution flow'), text('B6-workflow-detail').slice(0, 200))


  // ---- zh 抽查：关键页保持中文 ----
  const PROJ_ZH = path.join(BASE, 'project-zh')
  fs.cpSync(PROJ, PROJ_ZH, { recursive: true, force: true })
  fs.writeFileSync(path.join(PROJ_ZH, '.ocean', 'setting', 'general.json'), JSON.stringify({ language: 'zh-CN' }, null, 2))
  // 用同一份生成器按 zh-CN 重生成 WORKFLOW.md（等价于 zh 项目里 save 后的落盘内容）
  await writeWorkflows(PROJ_ZH, 'zh-CN')
  await stopApp()
  writeAppConfig(USER_ZH, {
    recentProjects: [{ id: 'p-zh', name: 'Project ZH', path: PROJ_ZH, lastOpenedAt: '2026-12-28T00:00:00.000Z' }],
    lastProjectPath: PROJ_ZH, maxRecentProjects: 10, lastLanguage: 'zh-CN',
    sidebarNavOrder: ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings'], assetRoot: 'claude',
  })
  await launchApp(USER_ZH)
  record('zh 项目按 general.json 打开为 zh-CN', await waitFor(`document.documentElement.lang === 'zh-CN' && document.querySelector('aside')`, 30000), true)
  await sleep(1200)
  await nav('设置', 'zh-settings-nav', { expectClean: false })
  record('zh 设置进入通用', await clickSettingsTab('通用'), true)
  await sleep(700)
  const zhGen = await scan('zh-settings-general', { expectClean: false })
  record('C1 zh 下语言选项仍为「中文」', (zhGen.bodyText || '').includes('语言') && (zhGen.bodyText || '').includes('中文'), (zhGen.bodyText || '').slice(0, 300))
  await nav('任务', 'zh-page-tasks-nav', { expectClean: false })
  const zhTasks = await scan('zh-page-tasks', { expectClean: false })
  record('A2 zh 下状态仍为中文', (zhTasks.bodyText || '').includes('等待处理'), (zhTasks.bodyText || '').slice(0, 200))
  await nav('工作流', 'zh-page-workflows-nav', { expectClean: false })
  record('B6 zh 下打开 release-flow', await clickContaining('release-flow'), true)
  await sleep(1200)
  const zhWf = await scan('zh-workflow-detail', { expectClean: false })
  record('B6 zh 下 WORKFLOW.md 仍为中文模板', (zhWf.bodyText || '').includes('强制事项'), (zhWf.bodyText || '').slice(0, 200))

  writeFileSyncSafe()
  fs.writeFileSync(path.join(BASE, 'scan-index.tsv'), ['state\toccurrences\tchars\tlang\tscreenshot',
    ...scans.map((s) => `${s.state}\t${s.counts.occurrences}\t${s.counts.chars}\t${s.lang}\t${s.state}.jpg`)].join('\n') + '\n')

  const total = scans
    .filter((s) => s.lang === 'en-US')
    .filter((s) => !s.state.startsWith('A1-cold-start-legacy-config'))
    .reduce((sum, s) => sum + s.counts.occurrences, 0)
  console.log(`\n扫描 ${scans.length} 个状态；A/B 中文点合计 ${total}；截图目录 ${SHOTS}`)
  record('A+B 汇总 = 0', total === 0, { total })
  if (failures.length) process.exitCode = 1
} catch (error) {
  record('E2E 执行未抛异常', false, { error: String(error?.stack || error) })
  process.exitCode = 1
} finally {
  try { await stopApp() } catch (error) { console.error('stopApp failed:', error) }
  try { if (vite) process.kill(-vite.pid, 'SIGTERM') } catch {}
}

function writeFileSyncSafe() {}
