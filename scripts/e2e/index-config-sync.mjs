#!/usr/bin/env node
// 索引配置/同步 E2E：真实 Electron + /tmp 独立 bare remote + 临时 userData。
// 覆盖桌面开关、index.json 六项、手动/1 分钟自动同步、CLI 对拍与六类 search、关闭回落。
import { spawn, spawnSync, execSync } from 'node:child_process'
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const WT = path.resolve(import.meta.dirname, '..', '..')
const BASE = '/tmp/ocean-index-config/e2e'
const PROJECT = path.join(BASE, 'project')
const OCEAN = path.join(PROJECT, '.ocean')
const REMOTE = path.join(BASE, 'remote.git')
const WRITER = path.join(BASE, 'writer')
const USER = path.join(BASE, 'userdata')
const OUT = path.join(BASE, 'result.json')
const INDEX_JSON = path.join(OCEAN, 'setting', 'index.json')
const CLI = path.join(WT, 'electron', 'dist', 'cli', 'ocean')
const SCREENSHOT = path.join(WT, 'assets', 'screenshots', 'index-config-sync.png')
const SCREENSHOT_EN = path.join(WT, 'assets', 'screenshots', 'index-config-sync-en.png')
const AUTO_BEFORE = path.join(BASE, 'auto-before.json')
const AUTO_AFTER = path.join(BASE, 'auto-after.json')
const CLI_TRANSCRIPT = path.join(BASE, 'cli-transcript.txt')
const VITE_PORT = 5318
const CDP_PORT = 9418
const APP_URL = `http://127.0.0.1:${VITE_PORT}`
const PER_KIND = 24
const V1_TOKEN = 'REMOTE_V1_BASE_TOKEN'
const V2_TOKEN = 'REMOTE_V2_COMMIT_TOKEN'
const V4_TOKEN = 'REMOTE_V4_CLI_TOKEN'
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
const cliTranscript = []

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
    const meta = document.querySelector('[data-testid="asset-index-sync-meta"]')
    const auto = document.querySelector('[data-testid="asset-index-auto-sync"]')
    return node ? {
      text: node.textContent.trim(),
      state: node.getAttribute('data-state'),
      sourceMode: node.getAttribute('data-source-mode'),
      sourceCommit: node.getAttribute('data-source-commit'),
      sourceFetchedAt: node.getAttribute('data-source-fetched-at'),
      dirtyText: dirty ? dirty.textContent.trim() : null,
      branch: meta?.getAttribute('data-branch') || null,
      commit: meta?.getAttribute('data-commit') || null,
      syncedAt: meta?.getAttribute('data-synced-at') || null,
      mode: meta?.getAttribute('data-mode') || null,
      autoText: auto ? auto.textContent.trim() : null,
    } : null
  })()`)
}

async function captureScreenshot(file) {
  await sess.eval(`(() => {
    const card = document.querySelector('[data-testid="asset-index-card"]')
    const scroller = card?.closest('.overflow-y-auto')
    if (scroller) scroller.scrollTop = 0
    else card?.scrollIntoView({ block: 'start' })
    const rebuild = document.querySelector('[data-testid="asset-index-rebuild"]')
    if (scroller && rebuild) {
      const overflow = rebuild.getBoundingClientRect().bottom - (window.innerHeight - 40)
      if (overflow > 0) scroller.scrollTop += overflow
    }
  })()`)
  await sleep(400)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const shot = await sess.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'))
  return fs.existsSync(file) && fs.statSync(file).size > 1000
}

function runCli(...args) {
  const result = spawnSync(CLI, ['--root', PROJECT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, OCEAN_USER_DATA: USER },
  })
  cliTranscript.push([
    `$ ocean ${args.join(' ')}`,
    `exit=${result.status}`,
    result.stdout || '',
    result.stderr ? `[stderr]\n${result.stderr}` : '',
  ].filter(Boolean).join('\n'))
  fs.mkdirSync(BASE, { recursive: true })
  fs.writeFileSync(CLI_TRANSCRIPT, `${cliTranscript.join('\n\n')}\n`, 'utf8')
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' }
}

function readIndexConfig() {
  return JSON.parse(fs.readFileSync(INDEX_JSON, 'utf8'))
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

function assetRelPath(kind, name) {
  if (kind === 'skills') return path.join(kind, name, 'SKILL.md')
  if (kind === 'workflows') return path.join(kind, name, 'WORKFLOW.md')
  return path.join(kind, `${name}.md`)
}

function assetPath(kind, name) {
  return path.join(OCEAN, assetRelPath(kind, name))
}

function writerAssetPath(kind, name) {
  return path.join(WRITER, assetRelPath(kind, name))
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

  write(path.join(OCEAN, '.gitignore'), [
    '*',
    '!*/',
    '!.gitignore',
    '!nodes/**',
    '!resources/**',
    '!agents/**',
    '!knowledges/**',
    '!skills/**',
    '!workflows/**',
    'workflows/*/instance/',
    '**/.DS_Store',
    '',
  ].join('\n'))
  write(path.join(OCEAN, 'setting', 'general.json'), JSON.stringify({
    language: 'zh-CN',
    webServerEnabled: true,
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

function pushRemoteV4() {
  for (const kind of KINDS) {
    const name = `${kind.slice(0, -1)}-0000`
    write(writerAssetPath(kind, name), assetContent(
      kind,
      name,
      0,
      `${V4_TOKEN} ${kind} summary`,
      `${V4_TOKEN} ${kind} body`,
    ))
  }
  git(WRITER, 'add', '.')
  git(WRITER, 'commit', '-m', 'fixture v4 for CLI search')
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
    const v2 = db.prepare('SELECT name, summary FROM assets WHERE summary LIKE ? OR body LIKE ?').all(`%${V2_TOKEN}%`, `%${V2_TOKEN}%`)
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
  if (!await waitFor(`document.querySelector('[data-testid="asset-index-status"]')?.getAttribute('data-state') === 'idle'`, 20000)) {
    throw new Error(`index status did not settle to idle: ${JSON.stringify(await indexStatus())}`)
  }

  const initialCard = await indexStatus()
  record('索引初始关闭且 index.json 尚未创建', initialCard?.state === 'idle' && !fs.existsSync(INDEX_JSON), { card: initialCard, configExists: fs.existsSync(INDEX_JSON) })
  record('桌面开关可点击', await sess.eval(`(() => { const button = document.querySelector('[data-testid="asset-index-switch"] button'); if (!button) return false; button.click(); return true })()`), {})
  if (!await waitFor(`document.querySelector('[data-testid="asset-index-status"]')?.getAttribute('data-state') === 'ready'`, 180000)) {
    throw new Error(`initial index did not become ready: ${JSON.stringify(await indexStatus())}`)
  }
  const initialStatus = await indexStatus()
  const initialConfig = readIndexConfig()
  record('桌面开启后 index.json 六项齐全', initialConfig.enabled === true && initialConfig.autoSync?.enabled === false && initialConfig.autoSync?.intervalMinutes === 15 && initialConfig.lastSync?.branch === 'main' && /^[0-9a-f]{40}$/.test(initialConfig.lastSync?.commit) && !Number.isNaN(Date.parse(initialConfig.lastSync?.syncedAt)) && initialConfig.lastSync?.mode === 'remote-ref', initialConfig)
  record('桌面状态显示分支/短 sha/时间/remote-ref', initialStatus.branch === 'main' && initialStatus.commit === remoteStructure.initialCommit && !!initialStatus.syncedAt && initialStatus.mode === 'remote-ref', initialStatus)
  record('首次构建完成并显示 commit / branch / 同步时间', initialStatus.sourceMode === 'remote-ref' && initialStatus.sourceCommit === remoteStructure.initialCommit && initialStatus.text.includes('基于') && initialStatus.text.includes('main') && initialStatus.text.includes('同步'), initialStatus)

  const commitV2 = pushRemoteV2()
  dirtyLocalWorktree()
  record('重新同步按钮存在', await sess.eval(`!!document.querySelector('[data-testid="asset-index-rebuild"]')`), {})
  await sess.eval(`document.querySelector('[data-testid="asset-index-rebuild"]').click()`)
  if (!await waitFor(`(() => { const n = document.querySelector('[data-testid="asset-index-status"]'); return n?.getAttribute('data-state') === 'ready' && n?.getAttribute('data-source-commit') === ${JSON.stringify(commitV2)} })()`, 180000)) {
    throw new Error(`rebuild did not sync new commit: ${JSON.stringify(await indexStatus())}`)
  }
  const rebuiltStatus = await indexStatus()
  record('重新构建后同步 remote 新 commit', rebuiltStatus.sourceMode === 'remote-ref' && rebuiltStatus.sourceCommit === commitV2, rebuiltStatus)
  const rebuiltConfig = readIndexConfig()
  record('手动重新同步更新 commit 与时间', rebuiltConfig.lastSync.commit === commitV2 && Date.parse(rebuiltConfig.lastSync.syncedAt) >= Date.parse(initialConfig.lastSync.syncedAt), rebuiltConfig.lastSync)
  record('状态行标出 2 处未提交工作树改动未进入索引', rebuiltStatus.dirtyText?.includes('2') && rebuiltStatus.dirtyText?.includes('未进入索引'), rebuiltStatus)

  const dbSummary = readIndexSummary(dbPathForProject())
  record('索引文件记录 v2 commit/branch/fetchedAt/source_mode', dbSummary.meta?.source_commit === commitV2 && dbSummary.meta?.source_branch === 'main' && !!dbSummary.meta?.source_fetched_at && dbSummary.meta?.source_mode === 'remote-ref', dbSummary.meta)
  record('索引包含 remote v2 内容，不含工作树未提交内容', dbSummary.v2.length === 2 && dbSummary.worktree.length === 0 && dbSummary.worktreeEdit.length === 0, dbSummary)

  const autoOn = runCli('index', 'auto', 'on', '--interval', '1', '--json')
  record('CLI 可将自动同步设为 1 分钟', autoOn.status === 0 && readIndexConfig().autoSync.enabled === true && readIndexConfig().autoSync.intervalMinutes === 1, { autoOn, config: readIndexConfig() })
  const autoBeforeConfig = readIndexConfig()
  write(AUTO_BEFORE, JSON.stringify(autoBeforeConfig, null, 2))
  const commitV3 = (() => {
    write(path.join(WRITER, 'agents', 'agent-0000.md'), assetContent('agents', 'agent-0000', 0, 'REMOTE_V3_AUTO_TOKEN summary', 'REMOTE_V3_AUTO_TOKEN body'))
    git(WRITER, 'add', '.')
    git(WRITER, 'commit', '-m', 'fixture v3 auto')
    git(WRITER, 'push', 'origin', 'main')
    return git(WRITER, 'rev-parse', 'HEAD')
  })()
  if (!await waitFor(`document.querySelector('[data-testid="asset-index-status"]')?.getAttribute('data-source-commit') === ${JSON.stringify(commitV3)}`, 100000)) {
    throw new Error(`auto sync did not pick v3: ${JSON.stringify(await indexStatus())}`)
  }
  const autoStatus = await indexStatus()
  record('1 分钟自动同步到期后索引自动更新', autoStatus.sourceCommit === commitV3 && readIndexConfig().lastSync.commit === commitV3, { status: autoStatus, config: readIndexConfig() })
  const autoAfterConfig = readIndexConfig()
  write(AUTO_AFTER, JSON.stringify(autoAfterConfig, null, 2))
  record('自动同步前后 index.json 可对比', autoBeforeConfig.lastSync.commit === commitV2
    && autoAfterConfig.lastSync.commit === commitV3
    && Date.parse(autoAfterConfig.lastSync.syncedAt) > Date.parse(autoBeforeConfig.lastSync.syncedAt), { before: autoBeforeConfig, after: autoAfterConfig })

  const cliStatus = runCli('index', 'status', '--json', '--no-sync')
  const cliStatusJson = JSON.parse(cliStatus.stdout)
  record('CLI status --json 与桌面显示一致', cliStatus.status === 0
    && cliStatusJson.lastSync.commit === autoStatus.commit
    && cliStatusJson.lastSync.branch === autoStatus.branch
    && cliStatusJson.lastSync.mode === autoStatus.mode
    && cliStatusJson.dirtyWorktreeCount === 2
    && autoStatus.dirtyText?.includes('2'), { cli: cliStatusJson, ui: autoStatus })

  const commitV4 = pushRemoteV4()
  const manual = runCli('index', 'sync', '--json')
  record('CLI 手动 sync 生效', manual.status === 0 && JSON.parse(manual.stdout).source.commit === commitV4 && readIndexConfig().lastSync.commit === commitV4, { manual })
  if (!await waitFor(`document.querySelector('[data-testid="asset-index-status"]')?.getAttribute('data-source-commit') === ${JSON.stringify(commitV4)}`, 30000)) {
    throw new Error(`desktop did not refresh CLI sync result: ${JSON.stringify(await indexStatus())}`)
  }
  const cliEnable = runCli('index', 'enable', '--json')
  const cliEnableConfig = readIndexConfig()
  record('CLI enable 开启索引并保持 index.json 六项齐全', cliEnable.status === 0
    && cliEnableConfig.enabled === true
    && cliEnableConfig.autoSync?.enabled === true
    && cliEnableConfig.lastSync?.commit === commitV4
    && !!cliEnableConfig.lastSync?.syncedAt, { cliEnable, config: cliEnableConfig })

  record('设置页中文截图已生成', await captureScreenshot(SCREENSHOT), { path: SCREENSHOT })
  record('切换到英文设置页', await clickByText('通用'), { step: 'open general' })
  if (!await waitFor(`[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'English')`, 20000)) {
    throw new Error('English language option missing')
  }
  await clickByText('English')
  if (!await waitFor(`[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Index')`, 20000)) {
    throw new Error('settings did not switch to English')
  }
  await clickByText('Index')
  if (!await waitFor(`document.querySelector('[data-testid="asset-index-status"]')?.getAttribute('data-state') === 'ready'`, 20000)) {
    throw new Error('English index page did not become ready')
  }
  record('设置页英文截图已生成', await captureScreenshot(SCREENSHOT_EN), { path: SCREENSHOT_EN })
  await clickByText('General')
  if (!await waitFor(`[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Chinese (Simplified)')`, 20000)) {
    throw new Error('Chinese language option missing in English UI')
  }
  await clickByText('Chinese (Simplified)')
  if (!await waitFor(`[...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '索引')`, 20000)) {
    throw new Error('settings did not switch back to Chinese')
  }
  await clickByText('索引')
  if (!await waitFor(`document.querySelector('[data-testid="asset-index-status"]')?.getAttribute('data-state') === 'ready'`, 20000)) {
    throw new Error('Chinese index page did not restore')
  }

  const cliSearches = {}
  for (const namespace of ['agent', 'node', 'resource', 'skill', 'knowledge', 'workflow']) {
    const result = runCli(namespace, 'search', V4_TOKEN, '--top', '20', '--json', '--no-sync')
    cliSearches[namespace] = result
    record(`ocean ${namespace} search 命中远端 commit 内容`, result.status === 0 && JSON.parse(result.stdout).some((item) => item.path), result)
  }
  const knowledgeResults = JSON.parse(cliSearches.knowledge.stdout)
  record('knowledge search 保持既有 JSON 结果形状', knowledgeResults.length > 0
    && Object.keys(knowledgeResults[0]).sort().join(',') === 'matches,metadata,name,path,summary', knowledgeResults[0])
  const staleWorktree = runCli('agent', 'search', WORKTREE_TOKEN, '--json', '--no-sync')
  record('CLI search 不含未提交工作树新增内容', staleWorktree.status === 0 && JSON.parse(staleWorktree.stdout).length === 0, staleWorktree)
  const staleEdit = runCli('agent', 'search', WORKTREE_EDIT_TOKEN, '--json', '--no-sync')
  record('CLI search 不含未提交工作树修改内容', staleEdit.status === 0 && JSON.parse(staleEdit.stdout).length === 0, staleEdit)

  record('智能体列表入口存在', await clickByText('智能体'), { step: 'open agents' })
  if (!await waitFor(`document.querySelector('[data-testid="asset-search"][data-asset-page="agents"]')`, 20000)) throw new Error('agents search missing')
  record('桌面搜索远端 v4 内容', await setSearch(V4_TOKEN), { query: V4_TOKEN })
  if (!await waitFor(`document.querySelector('[data-testid="asset-list-count"][data-asset-page="agents"]')?.getAttribute('data-total') === '1'`, 20000)) {
    throw new Error('remote v4 token not shown by UI search')
  }
  const v2Ui = await sess.eval(`document.querySelector('[data-testid="asset-list"][data-asset-page="agents"]')?.textContent || ''`)
  record('桌面列表/搜索命中 remote commit 内容', v2Ui.includes(V4_TOKEN), { text: v2Ui.slice(0, 300) })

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

  // 自动同步失败语义：保留旧索引可查，CLI 退出码仍为 0，stderr 明确 stale。
  const dueConfig = readIndexConfig()
  dueConfig.lastSync = {
    ...dueConfig.lastSync,
    syncedAt: new Date(Date.now() - 120_000).toISOString(),
  }
  write(INDEX_JSON, JSON.stringify(dueConfig, null, 2))
  git(OCEAN, 'remote', 'set-url', 'origin', path.join(BASE, 'missing.git'))
  const failedAuto = runCli('agent', 'search', V4_TOKEN, '--json')
  git(OCEAN, 'remote', 'set-url', 'origin', REMOTE)
  record('自动同步失败仍返回旧索引且提示 stale', failedAuto.status === 0
    && JSON.parse(failedAuto.stdout).length > 0
    && failedAuto.stderr.includes('自动同步失败')
    && failedAuto.stderr.includes('stale=true')
    && readIndexConfig().lastSync.commit === commitV4, failedAuto)
  const restoredSync = runCli('index', 'sync', '--json')
  record('恢复远端后 CLI sync 重新成功', restoredSync.status === 0 && readIndexConfig().lastSync.commit === commitV4, restoredSync)
  const autoOff = runCli('index', 'auto', 'off', '--json')
  record('CLI auto off 关闭自动同步且保留频率', autoOff.status === 0
    && readIndexConfig().autoSync.enabled === false
    && readIndexConfig().autoSync.intervalMinutes === 1, { autoOff, config: readIndexConfig() })

  const disabled = runCli('index', 'disable', '--json')
  const direct = runCli('agent', 'search', WORKTREE_TOKEN, '--json')
  record('关闭索引后 CLI 回落直读并提示', disabled.status === 0 && readIndexConfig().enabled === false && direct.status === 0 && direct.stderr.includes('索引已关闭，已回落直读') && JSON.parse(direct.stdout).some((item) => item.name === 'agent-worktree-only'), { disabled, direct })
  await sess.eval(`location.reload()`)
  if (!await waitFor(`document.querySelector('aside')`, 60000)) throw new Error('app shell did not reload')
  record('关闭后桌面端重新进入智能体页', await clickByText('智能体'), { step: 'reload agents after disable' })
  if (!await waitFor(`document.querySelector('[data-testid="asset-search"][data-asset-page="agents"]')`, 20000)) {
    throw new Error('agents search missing after disable')
  }
  await setSearch(WORKTREE_TOKEN)
  if (!await waitFor(`(document.querySelector('[data-testid="asset-list"][data-asset-page="agents"]')?.textContent || '').includes(${JSON.stringify(WORKTREE_TOKEN)})`, 20000)) {
    throw new Error('desktop did not fall back to direct worktree read after disable')
  }
  const disabledUi = await sess.eval(`document.querySelector('[data-testid="asset-list"][data-asset-page="agents"]')?.textContent || ''`)
  record('关闭索引后桌面回落直读', disabledUi.includes(WORKTREE_TOKEN), { text: disabledUi.slice(0, 300) })
  record('CLI status/search 文本记录已生成', fs.existsSync(CLI_TRANSCRIPT) && fs.statSync(CLI_TRANSCRIPT).size > 1000, { path: CLI_TRANSCRIPT })

  const summary = {
    ok: failures.length === 0,
    remoteStructure,
    commitV2,
    commitV3,
    commitV4,
    initialStatus,
    initialConfig,
    rebuiltStatus,
    dbSummary,
    cliStatus: cliStatusJson,
    cliSearches,
    screenshots: { zh: SCREENSHOT, en: SCREENSHOT_EN },
    autoSyncConfig: { before: AUTO_BEFORE, after: AUTO_AFTER },
    cliTranscript: CLI_TRANSCRIPT,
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
