#!/usr/bin/env node
// 审核详情 D 方案 E2E：真实 Electron + /tmp 项目副本 + 临时 userData + 独立端口。
// 覆盖连续 section、左栏 Tree/List、scrollspy/点击锚点、窄窗 Files 抽屉、
// resize/maximize 后 split/unified 与底栏可见性，以及 DOM 中没有 @@ hunk 头。
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-review-continuous-diff-e2e'
const PROJECT = path.join(BASE, 'project')
const USER = path.join(BASE, 'userdata')
const OUT = path.join(BASE, 'result.json')
const REAL_USER_CONFIG = path.join(process.env.HOME || '', 'Library/Application Support/ocean/flow-editor-config.json')
const VITE_PORT = Number(process.env.OCEAN_REVIEW_E2E_VITE_PORT || 5397)
const CDP_PORT = Number(process.env.OCEAN_REVIEW_E2E_CDP_PORT || 9493)
const APP_URL = `http://127.0.0.1:${VITE_PORT}`
const require = createRequire(import.meta.url)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

const fileSha = (file) => fs.existsSync(file)
  ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  : 'MISSING'

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim()
}

function portPids(port) {
  try {
    return sh('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).split('\n').filter(Boolean)
  } catch {
    return []
  }
}

const portBusy = (port) => portPids(port).length > 0

async function waitPortFree(port, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (!portBusy(port)) return true
    await sleep(200)
  }
  return false
}

async function waitHttp(url, timeout = 60000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try { if ((await fetch(url)).ok) return true } catch {}
    await sleep(300)
  }
  return false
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
}

async function discover() {
  const started = Date.now()
  while (Date.now() - started < 90000) {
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

async function launchApp() {
  if (!await waitPortFree(CDP_PORT)) throw new Error('CDP port busy before launch')
  const log = fs.openSync(path.join(BASE, `electron-${Date.now()}.log`), 'a')
  app = spawn(path.join(WT, 'node_modules/.bin/electron'), [
    'electron/launch.cjs',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${USER}`,
  ], {
    cwd: WT,
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, VITE_DEV_SERVER_URL: APP_URL },
  })
  const page = await discover()
  if (!page) throw new Error('no CDP page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  sess = new Session(ws)
  await sess.send('Runtime.enable')
  await sess.send('Page.enable')
  // 开发模式会自动打开 DevTools，真实窗口的可用 viewport 会缩到 ~725px。
  // E2E 固定为产品目标的 1280×800 视口；这也会让 Modal 的 window.innerWidth 走真实默认宽度。
  await sess.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  })
  // Emulation 在页面已挂载后生效；reload 让首次 render 的 Modal 就拿到 1280×800，
  // 避免把 DevTools 尚未收起时的旧 innerWidth 写进持久化布局。
  await sess.send('Page.reload', { ignoreCache: true })
  await sess.send('Page.bringToFront')
  await sess.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  await sleep(1000)
}

async function stopApp() {
  try { sess?.ws?.close() } catch {}
  sess = null
  if (app) {
    try { process.kill(-app.pid, 'SIGTERM') } catch {}
    app = null
    await sleep(800)
  }
  if (portBusy(CDP_PORT)) {
    try { sh('pkill', ['-9', '-f', `remote-debugging-port=${CDP_PORT}`]) } catch {}
  }
}

async function screenshot(name) {
  const shot = await sess.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  const file = path.join(BASE, name)
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'))
  return file
}

function prepareProject() {
  fs.rmSync(BASE, { recursive: true, force: true })
  const ocean = path.join(PROJECT, '.ocean')
  const skill = path.join(ocean, 'skills', 'demo')
  fs.mkdirSync(path.join(skill, 'references'), { recursive: true })
  fs.mkdirSync(path.join(skill, 'assets'), { recursive: true })
  fs.mkdirSync(path.join(ocean, 'setting'), { recursive: true })
  fs.writeFileSync(path.join(ocean, 'setting', 'general.json'), JSON.stringify({ language: 'en-US' }, null, 2) + '\n')
  fs.mkdirSync(USER, { recursive: true })

  fs.writeFileSync(path.join(skill, 'SKILL.md'), [
    '---', 'name: demo', 'description: 连续 diff 验收', 'reviewStatus: approved', '---', '',
    '# Demo', '', '## 旧流程', '1. 打开编辑器', '2. 手动保存', '',
  ].join('\n'))
  fs.writeFileSync(path.join(skill, 'references', 'keep.md'), [
    '# 保留文件', '', '- 第一行', '- 第二行', '',
  ].join('\n'))
  fs.writeFileSync(path.join(skill, 'references', 'old-guide.md'), [
    '# 旧指南', '', '这条内容只存在于 HEAD，草稿已删除。', '删除时应看到完整 deletion diff。', '',
  ].join('\n'))
  fs.writeFileSync(path.join(skill, 'assets', 'logo.bin'), Buffer.from([0, 1, 2, 3, 255, 0, 17]))

  sh('git', ['-C', ocean, 'init', '-b', 'ocean-assets'])
  sh('git', ['-C', ocean, '-c', 'user.name=ocean-e2e', '-c', 'user.email=ocean-e2e@local', 'add', 'skills/demo'])
  sh('git', ['-C', ocean, '-c', 'user.name=ocean-e2e', '-c', 'user.email=ocean-e2e@local', 'commit', '-m', 'baseline'])

  const queue = require(path.join(WT, 'electron/dist/core/review-queue.js'))
  const queued = queue.enqueue(PROJECT, {
    kind: 'skills',
    name: 'demo',
    source: 'update',
    files: [
      {
        relPath: 'SKILL.md',
        content: [
          '---', 'name: demo', 'description: 连续 diff 验收', 'reviewStatus: pending', '---', '',
          '# Demo', '', '## 新流程', '1. 打开编辑器', '2. 自动保存', '3. 重跑验证', '',
        ].join('\n'),
      },
      {
        relPath: 'references/keep.md',
        content: ['# 保留文件', '', '- 第一行', '- 第二行（已修改）', '- 新增第三行', ''].join('\n'),
      },
      {
        relPath: 'references/added.md',
        content: ['# 新增文件', '', '- [ ] 连续 diff', '- [ ] scrollspy', '- [ ] 抽屉', ''].join('\n'),
      },
    ],
  })
  if (!queued.queued) throw new Error(`enqueue failed: ${queued.error}`)

  const id = crypto.createHash('md5').update(PROJECT).digest('hex').slice(0, 16)
  fs.writeFileSync(path.join(USER, 'flow-editor-config.json'), JSON.stringify({
    recentProjects: [{ id, name: 'Review E2E', path: PROJECT, lastOpenedAt: '2026-12-30T00:00:00.000Z' }],
    lastProjectPath: PROJECT,
    maxRecentProjects: 10,
    sidebarNavOrder: ['review', 'agents', 'skills', 'knowledges', 'assets', 'workflows', 'tasks', 'codebases', 'resources', 'settings'],
    assetRoot: 'claude',
  }, null, 2))
  return queued.timestamp
}

async function main() {
  if (!fs.existsSync(path.join(WT, 'electron/dist/core/review-queue.js'))) {
    throw new Error('electron/dist/core/review-queue.js 不存在；先运行 pnpm build:electron')
  }
  if (portBusy(VITE_PORT) || portBusy(CDP_PORT)) throw new Error(`ports busy: vite=${VITE_PORT} cdp=${CDP_PORT}`)
  const realUserConfigBefore = fileSha(REAL_USER_CONFIG)
  prepareProject()

  const viteLog = fs.openSync(path.join(BASE, 'vite.log'), 'a')
  vite = spawn(process.execPath, [
    'node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1',
  ], { cwd: WT, detached: true, stdio: ['ignore', viteLog, viteLog] })
  if (!await waitHttp(`${APP_URL}/`)) throw new Error('vite failed')
  await launchApp()

  const appReady = await waitFor(`document.querySelector('aside') && document.documentElement.lang === 'en-US' && document.body.innerText.includes('demo')`, 45000)
  if (!appReady) {
    const text = await sess.eval('document.body.innerText.slice(0,2000)')
    throw new Error(`app/review page not ready: ${text}`)
  }
  const appLanguage = await sess.eval('document.documentElement.lang')
  record('审核详情以 en-US 启动', appLanguage === 'en-US', { appLanguage })
  const cardClicked = await sess.eval(`(() => {
    const title = [...document.querySelectorAll('h3')].find((node) => node.textContent.trim() === 'demo')
    const card = title && title.closest('.cursor-pointer')
    if (!card) return false
    card.click()
    return true
  })()`)
  record('审核卡片可打开 demo', cardClicked, { cardClicked })
  if (!await waitFor(`document.querySelectorAll('[data-review-file-section]').length === 5`, 30000)) {
    throw new Error('continuous sections did not render')
  }
  // Framer Motion 的入场是 scale(0.95) → 1、opacity 0 → 1。DevTools 后台节流可能冻结
  // requestAnimationFrame，导致 E2E 量到 95% 的瞬时尺寸。这里结束当前动画并固定终态，
  // 只跳过视觉入场，不改产品代码；随后所有尺寸/拖拽断言都基于真实最终布局。
  await sleep(500)
  await sess.eval(`(() => {
    const card = document.querySelector('[data-review-workbench-width]')?.closest('.bg-white.rounded-2xl')
    if (!card) return false
    card.getAnimations?.({ subtree: true }).forEach((animation) => animation.finish())
    card.style.opacity = '1'
    card.style.transform = 'none'
    return true
  })()`)
  // react-diff-viewer 的行计算是异步的；等所有 section 的关键文本都实际落 DOM，
  // 再测高度、滚动锚点，避免把尚未算完的行当成真实布局。
  const diffsRendered = await waitFor(`(() => {
    const text = (path) => document.querySelector('[data-review-file-section="' + path + '"]')?.textContent || ''
    return text('references/added.md').includes('连续 diff')
      && text('references/keep.md').includes('新增第三行')
      && text('SKILL.md').includes('新流程')
      && text('references/old-guide.md').includes('这条内容只存在于 HEAD')
  })()`, 30000)
  if (!diffsRendered) throw new Error('review diff rows did not finish rendering')
  await sleep(300)

  const initial = await sess.eval(`(() => {
    const scroll = document.querySelector('[data-review-diff-scroll]')
    const workbench = document.querySelector('[data-review-workbench-width]')
    const card = workbench.closest('.bg-white.rounded-2xl')
    const footer = document.querySelector('[data-review-footer]')
    const sections = [...document.querySelectorAll('[data-review-file-section]')]
    const firstDiff = document.querySelector('[data-review-file-section] [data-review-split-view]')
    const sidebar = document.querySelector('[data-review-sidebar]')
    const diffPane = document.querySelector('[data-review-diff-pane]')
    const splitter = document.querySelector('[data-review-pane-splitter]')
    const cardRect = card.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    const sidebarRect = sidebar?.getBoundingClientRect()
    const diffPaneRect = diffPane?.getBoundingClientRect()
    const splitterRect = splitter?.getBoundingClientRect()
    const splitterStyle = splitter ? getComputedStyle(splitter) : null
    return {
      viewport: { innerWidth: window.innerWidth, outerWidth: window.outerWidth, dpr: window.devicePixelRatio },
      expectedDefaultWidth: Math.min(1160, window.innerWidth - 32),
      card: { width: cardRect.width, height: cardRect.height, bottom: cardRect.bottom },
      footer: { top: footerRect.top, bottom: footerRect.bottom, height: footerRect.height },
      sectionPaths: sections.map((node) => node.getAttribute('data-review-file-section')),
      headers: [...document.querySelectorAll('[data-review-file-header]')].map((node) => node.getAttribute('data-review-file-header')),
      active: document.querySelector('[data-review-file-path][data-active="true"]')?.getAttribute('data-review-file-path') || '',
      sidebar: !!sidebar,
      sidebarWidth: sidebarRect?.width ?? 0,
      diffPaneWidth: diffPaneRect?.width ?? 0,
      splitterWidth: splitterRect?.width ?? 0,
      splitterChildCount: splitter?.querySelectorAll('*').length ?? 0,
      splitterCursor: splitterStyle?.cursor ?? '',
      splitterClassName: splitter?.className ?? '',
      workbenchClassName: workbench.className,
      sidebarClassName: sidebar?.className ?? '',
      diffPaneClassName: diffPane?.className ?? '',
      split: firstDiff?.getAttribute('data-review-split-view'),
      splitValues: sections.map((node) => node.querySelector('[data-review-split-view]')?.getAttribute('data-review-split-view') || '').filter(Boolean),
      hasHunkHeader: /@@\\s*-\\d/.test(scroll.textContent || ''),
      scrollTop: scroll.scrollTop,
      scrollHeight: scroll.scrollHeight,
      clientHeight: scroll.clientHeight,
    }
  })()`)
  record('5 个连续 section 与 5 个 sticky 文件头', initial.sectionPaths.length === 5 && initial.headers.length === 5, initial)
  record('默认宽度 1160、左卡 220px、10px 无视觉分隔条、右侧独立圆角卡', initial.sidebar && Math.abs(initial.card.width - initial.expectedDefaultWidth) < 1 && Math.abs(initial.sidebarWidth - 220) < 1 && Math.abs(initial.splitterWidth - 10) < 1 && initial.splitterChildCount === 0 && initial.splitterCursor === 'col-resize' && !initial.workbenchClassName.includes('border') && !initial.workbenchClassName.includes('rounded') && initial.sidebarClassName.includes('rounded-macos') && initial.diffPaneClassName.includes('rounded-macos'), initial)
  record('默认右卡宽度不足 900，使用 unified', initial.diffPaneWidth < 900 && initial.split === 'false', { diffPaneWidth: initial.diffPaneWidth, split: initial.split })
  record('每个有文本 diff 的连续 section 都按自身容器宽度选择 unified', initial.splitValues.length === 4 && initial.splitValues.every((value) => value === 'false'), initial.splitValues)
  record('DOM 不存在 @@ hunk 头', !initial.hasHunkHeader, { hasHunkHeader: initial.hasHunkHeader })
  record('底栏完整位于弹窗内', initial.footer.height > 0 && initial.footer.bottom <= initial.card.bottom + 0.5, initial)

  const splitterBeforeHover = await sess.eval(`(() => {
    const splitter = document.querySelector('[data-review-pane-splitter]')
    const rect = splitter.getBoundingClientRect()
    const style = getComputedStyle(splitter)
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      className: splitter.className,
      html: splitter.innerHTML,
      childCount: splitter.querySelectorAll('*').length,
      cursor: style.cursor,
      background: style.backgroundColor,
      borderTop: style.borderTopWidth,
      outline: style.outlineStyle,
      boxShadow: style.boxShadow,
      gripCount: document.querySelectorAll('[data-review-splitter-grip]').length,
    }
  })()`)
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: splitterBeforeHover.x, y: splitterBeforeHover.y, button: 'none', buttons: 0 })
  await sleep(250)
  const splitterAfterHover = await sess.eval(`(() => {
    const splitter = document.querySelector('[data-review-pane-splitter]')
    const style = getComputedStyle(splitter)
    return {
      className: splitter.className,
      html: splitter.innerHTML,
      childCount: splitter.querySelectorAll('*').length,
      cursor: style.cursor,
      background: style.backgroundColor,
      borderTop: style.borderTopWidth,
      outline: style.outlineStyle,
      boxShadow: style.boxShadow,
    }
  })()`)
  record('分隔条 hover 只保留 col-resize 光标，无抓手/高亮/线条', splitterBeforeHover.cursor === 'col-resize' && splitterAfterHover.cursor === 'col-resize' && splitterAfterHover.childCount === 0 && splitterAfterHover.html === '' && splitterBeforeHover.gripCount === 0 && splitterAfterHover.className === splitterBeforeHover.className && !splitterAfterHover.className.includes('hover') && splitterAfterHover.background === splitterBeforeHover.background && splitterAfterHover.borderTop === splitterBeforeHover.borderTop && splitterAfterHover.outline === splitterBeforeHover.outline && splitterAfterHover.boxShadow === splitterBeforeHover.boxShadow, { before: splitterBeforeHover, after: splitterAfterHover })

  const dragStart = await sess.eval(`(() => {
    const splitter = document.querySelector('[data-review-pane-splitter]')
    const rect = splitter.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, beforeSidebar: document.querySelector('[data-review-sidebar]').getBoundingClientRect().width, beforeDiff: document.querySelector('[data-review-diff-pane]').getBoundingClientRect().width }
  })()`)
  await sess.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragStart.x, y: dragStart.y, button: 'left', buttons: 1, clickCount: 1 })
  for (let step = 1; step <= 5; step++) {
    await sess.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragStart.x - step * 20, y: dragStart.y, button: 'left', buttons: 1 })
    await sleep(30)
  }
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragStart.x - 100, y: dragStart.y, button: 'left', buttons: 0, clickCount: 1 })
  const draggedToMin = await waitFor(`Math.round(document.querySelector('[data-review-sidebar]').getBoundingClientRect().width) === 160`, 10000)
  const minSplitUpdated = await waitFor(`document.querySelector('[data-review-file-section] [data-review-split-view]')?.getAttribute('data-review-split-view') === 'true'`, 10000)
  const afterMinDrag = await sess.eval(`(() => ({
    sidebar: document.querySelector('[data-review-sidebar]').getBoundingClientRect().width,
    diff: document.querySelector('[data-review-diff-pane]').getBoundingClientRect().width,
    split: document.querySelector('[data-review-file-section] [data-review-split-view]')?.getAttribute('data-review-split-view'),
    persisted: localStorage.getItem('ocean.reviewDetail.sidebarWidth'),
  }))()`)

  const resetPoint = await sess.eval(`(() => {
    const splitter = document.querySelector('[data-review-pane-splitter]')
    const rect = splitter.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  await sess.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: resetPoint.x, y: resetPoint.y, button: 'left', buttons: 1, clickCount: 1 })
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: resetPoint.x, y: resetPoint.y, button: 'left', buttons: 0, clickCount: 1 })
  await sess.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: resetPoint.x, y: resetPoint.y, button: 'left', buttons: 1, clickCount: 2 })
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: resetPoint.x, y: resetPoint.y, button: 'left', buttons: 0, clickCount: 2 })
  const resetToDefault = await waitFor(`Math.round(document.querySelector('[data-review-sidebar]').getBoundingClientRect().width) === 220 && document.querySelector('[data-review-file-section] [data-review-split-view]')?.getAttribute('data-review-split-view') === 'false'`, 10000)
  const afterReset = await sess.eval(`(() => ({
    sidebar: document.querySelector('[data-review-sidebar]').getBoundingClientRect().width,
    diff: document.querySelector('[data-review-diff-pane]').getBoundingClientRect().width,
    split: document.querySelector('[data-review-file-section] [data-review-split-view]')?.getAttribute('data-review-split-view'),
    persisted: localStorage.getItem('ocean.reviewDetail.sidebarWidth'),
  }))()`)

  const growPoint = await sess.eval(`(() => {
    const splitter = document.querySelector('[data-review-pane-splitter]')
    const rect = splitter.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  await sess.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: growPoint.x, y: growPoint.y, button: 'left', buttons: 1, clickCount: 1 })
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: growPoint.x + 20, y: growPoint.y, button: 'left', buttons: 1 })
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: growPoint.x + 40, y: growPoint.y, button: 'left', buttons: 1 })
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: growPoint.x + 40, y: growPoint.y, button: 'left', buttons: 0, clickCount: 1 })
  const persisted260 = await waitFor(`localStorage.getItem('ocean.reviewDetail.sidebarWidth') === '260'`, 10000)
  const afterGrow = await sess.eval(`(() => ({
    sidebar: document.querySelector('[data-review-sidebar]').getBoundingClientRect().width,
    diff: document.querySelector('[data-review-diff-pane]').getBoundingClientRect().width,
    persisted: localStorage.getItem('ocean.reviewDetail.sidebarWidth'),
  }))()`)
  record('拖动分隔条实时改宽，右卡反向自适应；双击复位 220；宽度持久化', draggedToMin && minSplitUpdated && resetToDefault && persisted260 && Math.abs(afterMinDrag.sidebar - 160) < 1 && afterMinDrag.diff > dragStart.beforeDiff && afterMinDrag.split === 'true' && afterMinDrag.persisted === '160' && Math.abs(afterReset.sidebar - 220) < 1 && afterReset.diff < afterMinDrag.diff && afterReset.split === 'false' && afterReset.persisted === '220' && Math.abs(afterGrow.sidebar - 260) < 1 && afterGrow.diff < afterReset.diff && afterGrow.persisted === '260', { dragStart, draggedToMin, minSplitUpdated, afterMinDrag, resetToDefault, afterReset, persisted260, afterGrow })

  const statuses = await sess.eval(`(() => Object.fromEntries(
    [...document.querySelectorAll('[data-review-file-section]')].map((section) => [
      section.getAttribute('data-review-file-section'),
      section.querySelector('[data-review-status]')?.getAttribute('data-review-status') || '',
    ])
  ))()`)
  record('删除/新增/二进制状态正确', statuses['references/old-guide.md'] === 'deleted' && statuses['references/added.md'] === 'added' && statuses['assets/logo.bin'] === 'binary', statuses)
  const deletedText = await sess.eval(`document.querySelector('[data-review-file-section="references/old-guide.md"]')?.textContent || ''`)
  record('删除文件渲染 HEAD 旧内容', deletedText.includes('这条内容只存在于 HEAD'), deletedText.slice(0, 300))
  const binaryText = await sess.eval(`document.querySelector('[data-review-file-section="assets/logo.bin"]')?.textContent || ''`)
  record('二进制文件显示不可文本预览占位', binaryText.includes('Binary file; no text preview'), binaryText.slice(0, 200))
  const deleteSummaryText = await sess.eval('document.body.innerText')
  record('en-US 删除摘要使用 i18n，普通路径不漏中文', deleteSummaryText.includes('Approval will delete 1 file (tracked, outside the snapshot):') && !deleteSummaryText.includes('本次通过会删除') && !deleteSummaryText.includes('该条目已过时') && !deleteSummaryText.includes('）：'), deleteSummaryText.slice(0, 1200))

  await sess.eval(`document.querySelector('[data-review-directory-path="references"]').click()`)
  await sleep(250)
  const collapsedState = await sess.eval(`(() => ({
    expanded: document.querySelector('[data-review-directory-path="references"]')?.getAttribute('aria-expanded'),
    refFiles: document.querySelectorAll('[data-review-sidebar] [data-review-file-path^="references/"]').length,
    label: document.querySelector('[data-review-directory-path="references"]')?.textContent || '',
  }))()`)
  record('目录可折叠，聚合文件数与增删统计保留', collapsedState.expanded === 'false' && collapsedState.refFiles === 0 && collapsedState.label.includes('3') && collapsedState.label.includes('+7') && collapsedState.label.includes('−5'), collapsedState)
  await sess.eval(`document.querySelector('[data-review-directory-path="references"]').click()`)
  await sleep(250)

  const clickKeep = await sess.eval(`(() => {
    const row = document.querySelector('[data-review-file-path="references/keep.md"]')
    if (!row) return false
    row.click()
    return true
  })()`)
  record('左栏文件节点可点击', clickKeep, { clickKeep })
  await sleep(500)
  const afterClick = await sess.eval(`(() => ({
    active: document.querySelector('[data-review-file-path][data-active="true"]')?.getAttribute('data-review-file-path') || '',
    scrollTop: document.querySelector('[data-review-diff-scroll]').scrollTop,
  }))()`)
  record('点击文件跳到 section 并高亮', afterClick.active === 'references/keep.md' && afterClick.scrollTop > 0, afterClick)

  const scrolled = await sess.eval(`(() => {
    const scroll = document.querySelector('[data-review-diff-scroll]')
    const section = document.querySelector('[data-review-file-section="SKILL.md"]')
    const top = section.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop
    scroll.scrollTo(0, top)
    return { top, before: scroll.scrollTop }
  })()`)
  const scrollspyUpdated = await waitFor(`document.querySelector('[data-review-file-path][data-active="true"]')?.getAttribute('data-review-file-path') === 'SKILL.md'`, 10000)
  const afterScroll = await sess.eval(`(() => ({
    active: document.querySelector('[data-review-file-path][data-active="true"]')?.getAttribute('data-review-file-path') || '',
    scrollTop: document.querySelector('[data-review-diff-scroll]').scrollTop,
  }))()`)
  record('右侧滚动时 scrollspy 更新左栏高亮', scrollspyUpdated && afterScroll.active === 'SKILL.md' && afterScroll.scrollTop > 0, { ...scrolled, scrollspyUpdated, ...afterScroll })

  const scrollBeforeMode = afterScroll.scrollTop
  const switchList = await sess.eval(`(() => {
    const button = document.querySelector('[data-review-sidebar] [data-review-view-mode="list"]')
    if (!button) return false
    button.click()
    return true
  })()`)
  await sleep(300)
  const modeState = await sess.eval(`(() => ({
    mode: document.querySelector('[data-review-sidebar] [data-review-file-navigator]')?.getAttribute('data-review-nav-mode') || '',
    fullPathVisible: [...document.querySelectorAll('[data-review-sidebar] [data-review-file-path]')].some((node) => node.textContent.includes('references/keep.md')),
    active: document.querySelector('[data-review-file-path][data-active="true"]')?.getAttribute('data-review-file-path') || '',
    scrollTop: document.querySelector('[data-review-diff-scroll]').scrollTop,
    persisted: localStorage.getItem('ocean.reviewDetail.fileViewMode'),
  }))()`)
  record('Tree/List 切换、完整路径、持久化、当前文件与滚动位置保持', switchList && modeState.mode === 'list' && modeState.fullPathVisible && modeState.active === 'SKILL.md' && Math.abs(modeState.scrollTop - scrollBeforeMode) < 2 && modeState.persisted === 'list', modeState)
  await sess.eval(`document.querySelector('[data-review-sidebar] [data-review-view-mode="tree"]').click()`)
  await sleep(500)

  let narrow = null
  for (let attempt = 0; attempt < 3 && !await waitFor(`!!document.querySelector('[data-review-open-files]')`, 2500); attempt++) {
    const handlePoint = await sess.eval(`(() => {
      const workbench = document.querySelector('[data-review-workbench-width]')
      const card = workbench.closest('.bg-white.rounded-2xl')
      const handle = card.querySelector('[data-modal-resize="e"]')
      const rect = card.getBoundingClientRect()
      const handleRect = handle.getBoundingClientRect()
      return {
        width: rect.width,
        x: handleRect.left + handleRect.width / 2,
        y: handleRect.top + Math.min(120, handleRect.height / 2),
      }
    })()`)
    await sess.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handlePoint.x, y: handlePoint.y, button: 'left', buttons: 1, clickCount: 1 })
    for (let step = 1; step <= 4; step++) {
      await sess.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handlePoint.x - step * 110, y: handlePoint.y, button: 'left', buttons: 1 })
      await sleep(50)
    }
    await sess.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handlePoint.x - 440, y: handlePoint.y, button: 'left', buttons: 0, clickCount: 1 })
    narrow = { ...handlePoint, delta: -440, attempt }
    await sleep(500)
  }
  if (!await waitFor(`!!document.querySelector('[data-review-open-files]')`, 10000)) throw new Error('narrow Files button did not appear')
  await sleep(500)
  const narrowState = await sess.eval(`(() => {
    const workbench = document.querySelector('[data-review-workbench-width]')
    const card = workbench.closest('.bg-white.rounded-2xl')
    const footer = document.querySelector('[data-review-footer]')
    const firstDiff = document.querySelector('[data-review-file-section] [data-review-split-view]')
    const splitValues = [...document.querySelectorAll('[data-review-file-section] [data-review-split-view]')].map((node) => node.getAttribute('data-review-split-view')).filter(Boolean)
    const cardRect = card.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    document.querySelector('[data-review-open-files]').click()
    return {
      cardWidth: cardRect.width,
      sidebar: !!document.querySelector('[data-review-sidebar]'),
      splitter: !!document.querySelector('[data-review-pane-splitter]'),
      split: firstDiff?.getAttribute('data-review-split-view'),
      splitValues,
      footerVisible: footerRect.height > 0 && footerRect.bottom <= cardRect.bottom + 0.5,
      active: document.querySelector('[data-review-files-drawer] [data-review-file-path][data-active="true"]')?.getAttribute('data-review-file-path') || '',
    }
  })()`)
  if (!await waitFor(`!!document.querySelector('[data-review-files-drawer]')`, 5000)) throw new Error('Files drawer did not open')
  await sleep(300)
  const drawerState = await sess.eval(`(() => ({
    active: document.querySelector('[data-review-files-drawer] [data-review-file-path][data-active="true"]')?.getAttribute('data-review-file-path') || '',
    mode: document.querySelector('[data-review-files-drawer] [data-review-file-navigator]')?.getAttribute('data-review-nav-mode') || '',
    width: document.querySelector('[data-review-files-drawer-sheet]')?.getBoundingClientRect().width || 0,
  }))()`)
  const narrowShot = await screenshot('review-continuous-narrow-drawer.png')
  record('窄窗无分隔条，Files 抽屉沿用 260px 宽度并保留 Tree/List 与当前高亮', narrowState.cardWidth < 760 && !narrowState.sidebar && !narrowState.splitter && narrowState.split === 'false' && narrowState.splitValues.every((value) => value === 'false') && narrowState.footerVisible && Math.abs(drawerState.width - 260) < 1 && drawerState.active === 'SKILL.md' && drawerState.mode === 'tree', { narrow, narrowState, drawerState, screenshot: narrowShot })

  await sess.eval(`document.querySelector('[data-review-files-drawer-sheet] button')?.click()`)
  await sleep(250)

  const southPoint = await sess.eval(`(() => {
    const card = document.querySelector('[data-review-workbench-width]').closest('.bg-white.rounded-2xl')
    const handle = card.querySelector('[data-modal-resize="s"]')
    const rect = card.getBoundingClientRect()
    const handleRect = handle.getBoundingClientRect()
    return { x: handleRect.left + handleRect.width / 2, y: handleRect.top + handleRect.height / 2, beforeHeight: rect.height }
  })()`)
  await sess.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: southPoint.x, y: southPoint.y, button: 'left', buttons: 1, clickCount: 1 })
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: southPoint.x, y: southPoint.y - 390, button: 'left', buttons: 1 })
  await sess.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: southPoint.x, y: southPoint.y - 390, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(500)
  const shortState = await sess.eval(`(() => {
    const card = document.querySelector('[data-review-workbench-width]').closest('.bg-white.rounded-2xl')
    const body = document.querySelector('[data-modal-body]')
    const footer = document.querySelector('[data-review-footer]')
    const cardRect = card.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    return {
      height: cardRect.height,
      bodyClientHeight: body.clientHeight,
      bodyScrollHeight: body.scrollHeight,
      footerVisible: footerRect.height > 0 && footerRect.bottom <= cardRect.bottom + 0.5 && footerRect.top >= cardRect.top,
      workbenchHeight: document.querySelector('[data-review-workbench-width]').getBoundingClientRect().height,
    }
  })()`)
  record('极端高度下 diff 最小 120px、body 可滚且底栏固定在弹窗内', shortState.height <= 340 && shortState.workbenchHeight >= 119 && shortState.bodyScrollHeight > shortState.bodyClientHeight && shortState.footerVisible, { ...southPoint, ...shortState })

  const maxResult = await sess.eval(`(() => {
    const workbench = document.querySelector('[data-review-workbench-width]')
    const card = workbench.closest('.bg-white.rounded-2xl')
    const header = card.querySelector('[data-modal-header]')
    const before = card.getBoundingClientRect().width
    header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return { before }
  })()`)
  const maximizedReady = await waitFor(`(() => {
    const card = document.querySelector('[data-review-workbench-width]')?.closest('.bg-white.rounded-2xl')
    const split = document.querySelector('[data-review-file-section] [data-review-split-view]')
    return !!card && card.getBoundingClientRect().width > 1200 && !!document.querySelector('[data-review-sidebar]') && split?.getAttribute('data-review-split-view') === 'true'
  })()`, 15000)
  const maxState = await sess.eval(`(() => {
    const workbench = document.querySelector('[data-review-workbench-width]')
    const card = workbench.closest('.bg-white.rounded-2xl')
    const footer = document.querySelector('[data-review-footer]')
    const firstDiff = document.querySelector('[data-review-file-section] [data-review-split-view]')
    const splitValues = [...document.querySelectorAll('[data-review-file-section] [data-review-split-view]')].map((node) => node.getAttribute('data-review-split-view')).filter(Boolean)
    const cardRect = card.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    return {
      width: cardRect.width,
      sidebar: !!document.querySelector('[data-review-sidebar]'),
      split: firstDiff?.getAttribute('data-review-split-view'),
      splitValues,
      footerVisible: footerRect.height > 0 && footerRect.bottom <= cardRect.bottom + 0.5,
      active: document.querySelector('[data-review-file-path][data-active="true"]')?.getAttribute('data-review-file-path') || '',
      scrollTop: document.querySelector('[data-review-diff-scroll]').scrollTop,
    }
  })()`)
  const maxShot = await screenshot('review-continuous-maximized.png')
  record('双击最大化后 split 恢复、底栏不裁、未跳回第一个文件', maximizedReady && maxState.width > maxResult.before && maxState.sidebar && maxState.split === 'true' && maxState.splitValues.every((value) => value === 'true') && maxState.footerVisible && maxState.active === 'SKILL.md' && maxState.scrollTop > 0, { ...maxResult, maximizedReady, ...maxState, screenshot: maxShot })

  const finalHunk = await sess.eval(`/@@\\s*-\\d/.test(document.querySelector('[data-review-diff-scroll]').textContent || '')`)
  record('resize/maximize 后仍无 @@ hunk 头', !finalHunk, { finalHunk })
  const realUserConfigAfter = fileSha(REAL_USER_CONFIG)
  record('真实 userData 配置未被修改', realUserConfigBefore === realUserConfigAfter, { realUserConfigBefore, realUserConfigAfter })
  const defaultShot = await screenshot('review-continuous-maximized-final.png')

  const summary = {
    ok: failures.length === 0,
    project: PROJECT,
    userData: USER,
    ports: { vite: VITE_PORT, cdp: CDP_PORT },
    screenshots: [narrowShot, maxShot, defaultShot],
  }
  writeResult(summary)
  if (failures.length) {
    console.error(JSON.stringify({ ok: false, failures }, null, 2))
    process.exitCode = 1
  } else {
    console.log(JSON.stringify({ ok: true, checks: checks.length, result: OUT, screenshots: summary.screenshots }, null, 2))
  }
}

try {
  await main()
} catch (error) {
  writeResult({ ok: false, fatal: error.stack || String(error) })
  console.error(error.stack || String(error))
  process.exitCode = 1
} finally {
  try { await stopApp() } catch {}
  if (vite) {
    try { process.kill(-vite.pid, 'SIGTERM') } catch {}
  }
  if (portBusy(CDP_PORT)) {
    try { sh('pkill', ['-9', '-f', `remote-debugging-port=${CDP_PORT}`]) } catch {}
  }
}
