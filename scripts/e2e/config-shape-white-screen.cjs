#!/usr/bin/env node
// 配置形状白屏回归：用真实 dist 产物 + 最小 Electron 壳，让 /api/ipc/load-app-config
// 依次返回 {}、null、数组、字符串、缺字段、错误类型、正常旧配置，断言首屏不白屏。
const { app, BrowserWindow } = require('electron')
const http = require('http')
const fs = require('fs')
const path = require('path')

const args = process.argv.slice(2)
const distArg = args.indexOf('--dist')
const distDir = path.resolve(distArg >= 0 && args[distArg + 1] ? args[distArg + 1] : 'dist')
const outDir = '/tmp/ocean-i18n-review/config-shape-fixed'
const outFile = path.join(outDir, 'result.json')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

const cases = [
  {
    name: 'empty-object',
    config: {},
    expect: { htmlLang: 'zh-CN', includes: '打开文件夹' },
  },
  {
    name: 'null',
    config: null,
    expect: { htmlLang: 'zh-CN', includes: '打开文件夹' },
  },
  {
    name: 'array',
    config: [],
    expect: { htmlLang: 'zh-CN', includes: '打开文件夹' },
  },
  {
    name: 'string',
    config: 'broken-config',
    expect: { htmlLang: 'zh-CN', includes: '打开文件夹' },
  },
  {
    name: 'missing-fields',
    config: { recentProjects: [] },
    expect: { htmlLang: 'zh-CN', includes: '打开文件夹' },
  },
  {
    name: 'wrong-types',
    config: {
      recentProjects: { path: '/tmp/wrong' },
      lastProjectPath: 42,
      maxRecentProjects: 'many',
      language: 'fr-FR',
    },
    expect: { htmlLang: 'zh-CN', includes: '打开文件夹' },
  },
  {
    name: 'legacy-valid',
    config: {
      recentProjects: [{
        id: 'legacy-id',
        name: 'LegacyProj',
        path: '/tmp/legacy-project',
        lastOpenedAt: '2026-01-01T00:00:00.000Z',
      }],
      lastProjectPath: null,
      maxRecentProjects: 5,
    },
    expect: { htmlLang: 'zh-CN', includes: 'LegacyProj' },
  },
]

function writeResult(payload) {
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2))
}

function createServer() {
  let currentConfig = null
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/api/ipc/load-app-config') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: true, config: currentConfig }))
      return
    }
    if (url.pathname === '/api/ipc/get-app-version') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify('0.0.18'))
      return
    }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ success: false, error: 'stub in config shape e2e' }))
      return
    }

    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '')
    let file = path.resolve(distDir, relative)
    if (!file.startsWith(path.resolve(distDir) + path.sep) && file !== path.join(path.resolve(distDir), 'index.html')) {
      res.writeHead(403); res.end('forbidden'); return
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(distDir, 'index.html')
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
    fs.createReadStream(file).pipe(res)
  })
  return {
    server,
    setConfig(config) { currentConfig = config },
  }
}

async function readState(window) {
  return window.webContents.executeJavaScript(`(() => ({
    rootChildren: document.getElementById('root')?.children.length ?? -1,
    bodyText: (document.body.innerText || '').slice(0, 3000),
    htmlLang: document.documentElement.lang,
    radios: document.querySelectorAll('[role=radio]').length
  }))()`)
}

async function waitForRoot(window, timeout = 10000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const state = await readState(window)
    if (state.rootChildren > 0) return state
    await sleep(200)
  }
  return readState(window)
}

app.whenReady().then(async () => {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    console.error(`dist/index.html not found: ${distDir}`)
    app.exit(2)
    return
  }

  const { server, setConfig } = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`

  const window = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  })

  let currentCase = 'startup'
  const consoleLogs = []
  window.webContents.on('console-message', (_event, level, message, line, source) => {
    consoleLogs.push({ case: currentCase, level, message, line, source })
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    consoleLogs.push({ case: currentCase, level: 'crash', message: JSON.stringify(details) })
  })

  const results = []
  for (let index = 0; index < cases.length; index += 1) {
    const testCase = cases[index]
    currentCase = testCase.name
    setConfig(testCase.config)
    await window.loadURL(`${origin}/?case=${index}`)
    const state = await waitForRoot(window)
    const caseLogs = consoleLogs.filter((entry) => entry.case === testCase.name)
    const fatalLogs = caseLogs.filter((entry) =>
      entry.level === 'crash' ||
      /Cannot read properties of (undefined|null)|TypeError|ReferenceError/.test(String(entry.message))
    )
    const failures = []
    if (state.rootChildren <= 0) failures.push('root is empty (white screen)')
    if (!state.bodyText.trim()) failures.push('bodyText is empty')
    if (state.htmlLang !== testCase.expect.htmlLang) {
      failures.push(`htmlLang=${state.htmlLang}, expected=${testCase.expect.htmlLang}`)
    }
    if (testCase.expect.includes && !state.bodyText.includes(testCase.expect.includes)) {
      failures.push(`bodyText missing ${JSON.stringify(testCase.expect.includes)}`)
    }
    if (fatalLogs.length) failures.push(`fatal console logs: ${fatalLogs.map((entry) => entry.message).join(' | ')}`)

    results.push({
      case: testCase.name,
      ok: failures.length === 0,
      failures,
      state: { rootChildren: state.rootChildren, htmlLang: state.htmlLang, radios: state.radios, bodyText: state.bodyText.slice(0, 500) },
      consoleLogs: caseLogs.filter((entry) => entry.level !== 2),
    })
    console.log(`${failures.length === 0 ? 'PASS' : 'FAIL'} ${testCase.name}${failures.length ? ': ' + failures.join('; ') : ''}`)
  }

  server.close()
  const ok = results.every((entry) => entry.ok)
  writeResult({ ok, distDir, results })
  console.log(`CONFIG_SHAPE_RESULT=${JSON.stringify({ ok, total: results.length, failed: results.filter((entry) => !entry.ok).map((entry) => entry.case) })}`)
  app.exit(ok ? 0 : 1)
}).catch((error) => {
  writeResult({ ok: false, fatal: error.stack || String(error) })
  console.error(error.stack || String(error))
  app.exit(2)
})
