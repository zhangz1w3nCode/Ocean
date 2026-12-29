#!/usr/bin/env node
// 资产索引 Git 数据源 E2E：真实 Electron + /tmp 独立 bare remote + 临时 userData。
// 六类各 1000 条；验证设置页状态、重建同步新 commit、列表/搜索读 commit、脏工作树不进入索引。
import { spawn, execSync } from 'node:child_process'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-index-gitref/e2e'
const PROJECT = path.join(BASE, 'project')
const OCEAN = path.join(PROJECT, '.ocean')
const REMOTE = path.join(BASE, 'remote.git')
const WRITER = path.join(BASE, 'writer')
const USER = path.join(BASE, 'userdata')
const OUT = path.join(BASE, 'result.json')
const SCREENSHOT = path.join(WT, 'assets', 'screenshots', 'asset-index-git-source.png')
const VITE_PORT = 5298
const CDP_PORT = 9358
const APP_URL = `http://127.0.0.1:${VITE_PORT}`
const PER_KIND = 1000
const V1_TOKEN = 'REMOTE_V1_BASE_TOKEN'
const V2_TOKEN = 'REMOTE_V2_COMMIT_TOKEN'
const WORKTREE_TOKEN = 'WORKTREE_ONLY_TOKEN'
const WORKTREE_EDIT_TOKEN = 'WORKTREE_EDIT_TOKEN'
const KINDS = ['agents', 'nodes', 'resources', 'skills', 'knowledges', 'workflows']

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sh = (cmd, allow = false) => {
  try { return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() } catch (error) {
    if (allow) return ''
    throw error
  }
}
const git = (cwd, ...args) => sh(`git -C ${JSON.stringify(cwd)} ${args.map((arg) => JSON.stringify(arg)).join(' ')}`)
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
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)) }, 180000)
      pending.set(id, (result) => { clearTimeout(timer); resolve(result) })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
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

async function clickByText(text) {
  return sess.eval(`(() => {
    const node = [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === ${JSON.stringify(text)})
    if (!node) return false
    node.click()
    return true
  })()`)
}

async function setSearch(value) {
  return sess.eval(`(() => {
    const input = document.querySelector('[data-testid="asset-search"][data-asset-page="agents"]')
    if (!input) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
}

async function indexStatus() {
  return sess.eval(`(() => {
    const node = document.querySelector('[data-testid="asset-index-status"]')
    const dirty = document.querySelector('[data-testid="asset-index-dirty-warning"]')
    return node ? {
      text: node.textContent.trim(),
      state: node.getAttribute('data-state'),
      sourceMode: node.getAttribute('data-source-mode'),
      sourceCommit: node.getAttribute('data-source-commit'),
      sourceFetchedAt: node.getAttribute('data-source-fetched-at'),
      dirtyText: dirty ? dirty.textContent.trim() : null,
    } : null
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
    env: { ...process.env, VITE_DEV_SERVER_URL: APP_URL },
  })
  const page = await discover()
  if (!page) throw new Error('no CDP page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  sess = new Session(ws)
  await sess.send('Runtime.enable')
  await sess.send('Page.enable')
  if (!await waitFor(`document.querySelector('aside')`, 60000)) throw new Error('app shell not ready')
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

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
}

function assetPath(kind, name) {
  if (kind === 'skills') return path.join(OCEAN, kind, name, 'SKILL.md')
  if (kind === 'workflows') return path.join(OCEAN, kind, name, 'WORKFLOW.md')
  return path.join(OCEAN, kind, `${name}.md`)
}

function assetContent(kind, name, index, summary, body) {
  const nextKind = KINDS[(KINDS.indexOf(kind) + 1) % KINDS.length]
  const nextName = `${nextKind.slice(0, -1)}-${String(index).padStart(4, '0')}`
  return [
    '---',
    `name: ${name}`,
    `description: ${summary}`,
    `kind: ${kind}`,
    'reference:',
    `  - type: ${nextKind}`,
    `    name: ${nextName}`,
    '---',
    '',
    `# ${name}`,
    '',
    body,
    '',
  ].join('\n')
}

function buildFixture() {
  fs.rmSync(BASE, { recursive: true, force: true })
  fs.mkdirSync(path.join(OCEAN, 'setting'), { recursive: true })
  fs.mkdirSync(USER, { recursive: true })

  for (const kind of KINDS) {
    for (let index = 0; index < PER_KIND; index += 1) {
      const name = `${kind.slice(0, -1)}-${String(index).padStart(4, '0')}`
      const token = kind === 'agents' && index === 0 ? V1_TOKEN : `${kind.toUpperCase()}_${index}`
      const summary = kind === 'agents' && index === 0 ? `${V1_TOKEN} base commit summary` : `${name} fixture summary`
      write(assetPath(kind, name), assetContent(kind, name, index, summary, `${token} body for ${name}`))
    }
  }

  write(path.join(OCEAN, 'setting', 'general.json'), JSON.stringify({
    language: 'zh-CN',
    webServerEnabled: true,
    assetIndex: { enabled: true },
  }, null, 2))

  git(BASE, 'init', '--bare', '--initial-branch=main', REMOTE)
  git(OCEAN, 'init', '--initial-branch=main')
  git(OCEAN, 'config', 'user.name', 'Ocean E2E')
  git(OCEAN, 'config', 'user.email', 'ocean-e2e@example.invalid')
  git(OCEAN, 'add', '.')
  git(OCEAN, 'commit', '-m', 'fixture v1')
  git(OCEAN, 'remote', 'add', 'origin', REMOTE)
  git(OCEAN, 'push', '-u', 'origin', 'main')
  git(OCEAN, 'remote', 'set-head', 'origin', '--auto')

  git(BASE, 'clone', REMOTE, WRITER)
  git(WRITER, 'config', 'user.name', 'Ocean E2E Writer')
  git(WRITER, 'config', 'user.email', 'ocean-e2e-writer@example.invalid')

  const projectId = crypto.createHash('md5').update(PROJECT).digest('hex').slice(0, 16)
  write(path.join(USER, 'flow-editor-config.json'), JSON.stringify({
    recentProjects: [{
      id: projectId,
      name: 'Index Git Source E2E',
      path: PROJECT,
      lastOpenedAt: '2026-12-29T00:00:00.000Z',
    }],
    lastProjectPath: PROJECT,
    maxRecentProjects: 10,
    sidebarNavOrder: ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings'],
    assetRoot: 'claude',
  }, null, 2))
}

function pushRemoteV2() {
  const agentPath = path.join(WRITER, 'agents', 'agent-0000.md')
  write(agentPath, assetContent(
    'agents',
    'agent-0000',
    0,
    `${V2_TOKEN} remote commit summary`,
    `${V2_TOKEN} body from remote commit v2`,
  ))
  write(path.join(WRITER, 'agents', 'agent-remote-v2.md'), assetContent(
    'agents',
    'agent-remote-v2',
    999,
    `${V2_TOKEN} new remote-only agent`,
    `${V2_TOKEN} new agent body`,
  ))
  git(WRITER, 'add', '.')
  git(WRITER, 'commit', '-m', 'fixture v2')
  git(WRITER, 'push', 'origin', 'main')
  return git(WRITER, 'rev-parse', 'HEAD')
}

function dirtyLocalWorktree() {
  write(assetPath('agents', 'agent-0001'), assetContent(
    'agents',
    'agent-0001',
    1,
    `${WORKTREE_EDIT_TOKEN} uncommitted edit`,
    `${WORKTREE_EDIT_TOKEN} must not be indexed`,
  ))
  write(assetPath('agents', 'agent-worktree-only'), assetContent(
    'agents',
    'agent-worktree-only',
    998,
    `${WORKTREE_TOKEN} untracked`,
    `${WORKTREE_TOKEN} must not be indexed`,
  ))
}

function dbPathForProject() {
  const real = fs.realpathSync(PROJECT)
  const hash = crypto.createHash('sha256').update(real).digest('hex')
  return path.join(USER, 'cache', 'asset-index', hash, 'index.sqlite')
}

function readIndexSummary(dbPath) {
  const { DatabaseSync } = createRequire(`${WT}/package.json`)('node:sqlite')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const count = db.prepare('SELECT COUNT(*) AS count FROM assets').get().count
    const meta = db.prepare('SELECT source_commit, source_branch, source_fetched_at, source_mode FROM index_meta WHERE id = 1').get()
    const v2 = db.prepare('SELECT name, summary FROM assets WHERE summary LIKE ?').all(`%${V2_TOKEN}%`)
    const worktree = db.prepare('SELECT name FROM assets WHERE summary LIKE ? OR body LIKE ?').all(`%${WORKTREE_TOKEN}%`, `%${WORKTREE_TOKEN}%`)
    const worktreeEdit = db.prepare('SELECT name FROM assets WHERE summary LIKE ? OR body LIKE ?').all(`%${WORKTREE_EDIT_TOKEN}%`, `%${WORKTREE_EDIT_TOKEN}%`)
    return { count: Number(count), meta, v2, worktree, worktreeEdit }
  } finally {
    db.close()
  }
}

try {
  if (portBusy(VITE_PORT) || portBusy(CDP_PORT)) throw new Error('ports busy')
  buildFixture()
  const remoteStructure = {
    remoteUrl: git(OCEAN, 'remote', 'get-url', 'origin'),
    currentBranch: git(OCEAN, 'rev-parse', '--abbrev-ref', 'HEAD'),
    upstream: git(OCEAN, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'),
    originHead: git(OCEAN, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'),
    initialCommit: git(OCEAN, 'rev-parse', 'HEAD'),
    assetCounts: Object.fromEntries(KINDS.map((kind) => [kind, PER_KIND])),
  }
  record('.ocean remote/branch 结构已实测', remoteStructure.currentBranch === 'main' && remoteStructure.upstream === 'origin/main', remoteStructure)

  const viteLog = fs.openSync(path.join(BASE, 'vite.log'), 'a')
  vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(VITE_PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: WT,
    detached: true,
    stdio: ['ignore', viteLog, viteLog],
  })
  if (!await waitHttp(`${APP_URL}/`)) throw new Error('vite failed')

  await launchApp()
  record('主界面已加载', await clickByText('设置'), { step: 'open settings' })
  if (!await waitFor(`[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '索引')`)) {
    throw new Error('settings index tab missing')
  }
  record('设置 > 索引入口存在', await clickByText('索引'), { step: 'open index' })
  if (!await waitFor(`document.querySelector('[data-testid="asset-index-status"]')`, 20000)) throw new Error('index card missing')

  if (!await waitFor(`document.querySelector('[data-testid="asset-index-status"]')?.getAttribute('data-state') === 'ready'`, 180000)) {
    throw new Error(`initial index did not become ready: ${JSON.stringify(await indexStatus())}`)
  }
  const initialStatus = await indexStatus()
  record('首次构建完成并显示 commit / branch / 同步时间', initialStatus.sourceMode === 'remote-ref' && initialStatus.sourceCommit === remoteStructure.initialCommit && initialStatus.text.includes('基于') && initialStatus.text.includes('main') && initialStatus.text.includes('同步'), initialStatus)

  const commitV2 = pushRemoteV2()
  dirtyLocalWorktree()
  record('重建按钮存在', await sess.eval(`!!document.querySelector('[data-testid="asset-index-rebuild"]')`), {})
  await sess.eval(`document.querySelector('[data-testid="asset-index-rebuild"]').click()`)
  if (!await waitFor(`(() => { const n = document.querySelector('[data-testid="asset-index-status"]'); return n?.getAttribute('data-state') === 'ready' && n?.getAttribute('data-source-commit') === ${JSON.stringify(commitV2)} })()`, 180000)) {
    throw new Error(`rebuild did not sync new commit: ${JSON.stringify(await indexStatus())}`)
  }
  const rebuiltStatus = await indexStatus()
  record('重新构建后同步 remote 新 commit', rebuiltStatus.sourceMode === 'remote-ref' && rebuiltStatus.sourceCommit === commitV2, rebuiltStatus)
  record('状态行标出 2 处未提交工作树改动未进入索引', rebuiltStatus.dirtyText?.includes('2') && rebuiltStatus.dirtyText?.includes('未进入索引'), rebuiltStatus)

  const dbSummary = readIndexSummary(dbPathForProject())
  record('索引文件记录 v2 commit/branch/fetchedAt/source_mode', dbSummary.meta?.source_commit === commitV2 && dbSummary.meta?.source_branch === 'main' && !!dbSummary.meta?.source_fetched_at && dbSummary.meta?.source_mode === 'remote-ref', dbSummary.meta)
  record('索引包含 remote v2 内容，不含工作树未提交内容', dbSummary.v2.length === 2 && dbSummary.worktree.length === 0 && dbSummary.worktreeEdit.length === 0, dbSummary)

  await sess.eval(`document.querySelector('[data-testid="asset-index-card"]')?.scrollIntoView({ block: 'center' })`)
  await sleep(400)
  fs.mkdirSync(path.dirname(SCREENSHOT), { recursive: true })
  const shot = await sess.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  fs.writeFileSync(SCREENSHOT, Buffer.from(shot.data, 'base64'))
  record('设置页截图已生成', fs.existsSync(SCREENSHOT) && fs.statSync(SCREENSHOT).size > 1000, { path: SCREENSHOT })

  record('智能体列表入口存在', await clickByText('智能体'), { step: 'open agents' })
  if (!await waitFor(`document.querySelector('[data-testid="asset-search"][data-asset-page="agents"]')`, 20000)) throw new Error('agents search missing')
  record('搜索 remote v2 新内容', await setSearch(V2_TOKEN), { query: V2_TOKEN })
  if (!await waitFor(`document.querySelector('[data-testid="asset-list-count"][data-asset-page="agents"]')?.getAttribute('data-total') === '2'`, 20000)) {
    throw new Error('remote v2 token not shown by UI search')
  }
  const v2Ui = await sess.eval(`document.querySelector('[data-testid="asset-list"][data-asset-page="agents"]')?.textContent || ''`)
  record('列表/搜索命中 remote commit 内容', v2Ui.includes(V2_TOKEN), { text: v2Ui.slice(0, 300) })

  await setSearch(WORKTREE_TOKEN)
  if (!await waitFor(`!document.querySelector('[data-testid="asset-list-count"][data-asset-page="agents"]')`, 20000)) {
    throw new Error('worktree-only search did not settle to zero results')
  }
  const worktreeUi = await sess.eval(`document.querySelector('[data-testid="asset-list"][data-asset-page="agents"]')?.textContent || ''`)
  record('未提交的新增工作树文件不出现在搜索', !worktreeUi.includes(WORKTREE_TOKEN), { text: worktreeUi.slice(0, 300) })

  await setSearch(WORKTREE_EDIT_TOKEN)
  if (!await waitFor(`!document.querySelector('[data-testid="asset-list-count"][data-asset-page="agents"]')`, 20000)) {
    throw new Error('worktree-edit search did not settle to zero results')
  }
  const worktreeEditUi = await sess.eval(`document.querySelector('[data-testid="asset-list"][data-asset-page="agents"]')?.textContent || ''`)
  record('未提交的工作树修改不出现在搜索', !worktreeEditUi.includes(WORKTREE_EDIT_TOKEN), { text: worktreeEditUi.slice(0, 300) })

  const summary = {
    ok: failures.length === 0,
    remoteStructure,
    commitV2,
    initialStatus,
    rebuiltStatus,
    dbSummary,
    screenshot: SCREENSHOT,
    tests: { kinds: KINDS, perKind: PER_KIND, totalInitial: KINDS.length * PER_KIND },
  }
  writeResult(summary)
  if (failures.length) {
    console.error(JSON.stringify({ ok: false, failures }, null, 2))
    process.exitCode = 1
  } else {
    console.log(JSON.stringify({ ok: true, checks: checks.length, commitV2, screenshot: SCREENSHOT }, null, 2))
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
