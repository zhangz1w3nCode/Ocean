// HTTP API 层：一个通用路由把网页端需要的 channel 暴露成 HTTP，SSE 承载两条推送通道，
// 并托管 vite 构建产物。
//
// 安全边界（P2-23）：
// - channel 白名单：只放行 webApiShim 真实使用的 channel；审核通过/删除仓库/配置写入
//   等破坏性通道不在白名单里，默认拒绝（403）。
// - 启动随机 token：服务把 token 注入首页 HTML（window.__OCEAN_WEB_TOKEN__），
//   所有 /api/ipc/* 与 /api/events 必须携带它（header x-ocean-token 或 SSE 的 ?token=）。
// - CORS 收紧到本机 origin（localhost / 127.0.0.1 / ::1）：不再回 Access-Control-Allow-Origin: *。
// 仍然只监听 127.0.0.1。
const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { readGeneralSettings } = require('./generalSettings.cjs')
const { resolveLanguage } = require('../i18n.cjs')
// 与主进程/渲染层共用同一份字典；缺失时降级为「不翻译」，不允许把网页端启动打挂。
let errorMessages = null
try { errorMessages = require('../i18n/errors.cjs') } catch { errorMessages = null }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
}

// 未选项目前放行的 channel：前端完成"选项目/恢复上次项目"必需的最小集合。
// 目的是堵住 getProjectRoot() 未设项目时回退到仓库目录的洞（launch.cjs:65）。
const PRE_PROJECT_CHANNELS = new Set([
  'get-app-version',
  'load-app-config',
  'save-app-config',
  'open-folder-dialog',
  'init-project-dir',
  'set-project-path',
  'load-llm-config',
  'save-llm-config',
  'test-llm-connection',
])

// 桌面宿主专用 channel：禁止经 HTTP 递归拉起子进程（网页端里这些能力无意义且有套娃风险）
const HTTP_DENIED_CHANNELS = new Set(['web-server-start', 'web-server-stop', 'web-server-status'])

// HTTP 白名单：与 src/webApiShim.ts 的 INVOKE_METHODS 一一对应（webApiShim.test 里有交叉校验）。
// 不在表里的 channel 一律 403：review-approve / review-reject / review-git-* / save-review-config
// 等破坏性通道因此默认不可经 HTTP 调用。
const HTTP_ALLOWED_CHANNELS = new Set([
  'abort-agent-loop',
  'assets-list-by-kind',
  'assets-search',
  'call-llm-api',
  'check-cli-installed',
  'create-skill-directory',
  'create-task',
  'create-workflow-folder',
  'delete-agent-file',
  'delete-knowledge-file',
  'delete-local-node',
  'delete-node-file',
  'delete-resource-file',
  'delete-skill-directory',
  'delete-skill-resource',
  'delete-workflow-folder',
  'execute-agentic-tool',
  'get-app-version',
  'init-project-dir',
  // 资产索引（设置 → 索引）：网页端只能读状态/开关/重建，索引本身由桌面主进程构建
  'index-get-status',
  'index-rebuild',
  'index-set-auto-sync',
  'index-set-enabled',
  'install-cli',
  'list-knowledge-folders',
  'list-skill-resources',
  'list-tasks',
  'list-workflow-instances',
  'load-agent-file',
  'load-agentic-config',
  'load-all-agent-files',
  'load-all-knowledge-files',
  'load-all-local-nodes',
  'load-all-node-files',
  'load-all-resource-files',
  'load-all-skill-directories',
  'load-all-workflow-folders',
  'load-app-config',
  'load-asset-graph-config',
  'load-asset-root',
  'load-general-settings',
  'load-knowledge-file',
  'load-knowledge-graph-config',
  'load-knowledge-template-file',
  'load-legacy-workflows',
  'load-llm-config',
  'load-local-node',
  'load-node-file',
  'load-resource-file',
  'load-skill-file',
  'load-skill-resource',
  'load-skill-template-file',
  'load-workflow-flow-json',
  'load-workflow-md',
  'open-folder-dialog',
  'pick-workflow-package-export-path',
  'pick-workflow-package-import-path',
  'read-instance-detail',
  'read-instance-file',
  'read-task-detail',
  'reference-graph',
  'reference-impact',
  'reference-in',
  'reference-init',
  'reference-out',
  'rename-workflow-folder',
  'run-agent-loop',
  'save-agent-file',
  'save-agentic-config',
  'save-app-config',
  'save-asset-graph-config',
  'save-asset-root',
  'save-general-settings',
  'save-knowledge-file',
  'save-knowledge-graph-config',
  'save-knowledge-template-file',
  'save-llm-config',
  'save-local-node',
  'save-node-file',
  'save-resource-file',
  'save-skill-directory',
  'save-skill-file',
  'save-skill-resource',
  'save-skill-template-file',
  'save-task-context',
  'save-workflow-asset',
  'save-workflow-flow-json',
  'save-workflow-md',
  'set-project-path',
  'subscribe-instance-detail',
  'test-executable-path',
  'test-llm-connection',
  'unsubscribe-instance-detail',
  'update-task',
])

// 本机 origin：网页端 dev server（vite 5273）与桌面 dev（5173）都走 http://127.0.0.1|localhost:<port>
function isLocalOrigin(origin) {
  if (!origin) return false
  try {
    const u = new URL(origin)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]' || u.hostname === '::1'
  } catch {
    return false
  }
}

// token 注入：首页 HTML 里带 window.__OCEAN_WEB_TOKEN__，网页端 fetch/SSE 再带回来。
// 其他页面即使能拿到 HTML（本机 origin），也拿不到跨站请求所需的 token。
function injectToken(html, token) {
  const tag = `<script>window.__OCEAN_WEB_TOKEN__=${JSON.stringify(token)}</script>`
  if (html.includes('</head>')) return html.replace('</head>', `${tag}</head>`)
  return tag + html
}

function requestToken(req, url) {
  const header = req.headers['x-ocean-token']
  if (typeof header === 'string' && header) return header
  return url.searchParams.get('token') || ''
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (c) => { data += c })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

// 统一出口：可选的 localize 只作用于直出错误的 error 字段（401/404 等绕过 handler 包装的文案）。
// 这样这些中文字面量仍留在 `error:` 位置（字典提取器可见），同时按当前项目语言翻译。
function sendJson(res, status, obj, localize) {
  let payload = obj
  if (typeof localize === 'function' && payload && typeof payload === 'object' && typeof payload.error === 'string') {
    const localized = localize(payload.error)
    if (localized !== payload.error) payload = { ...payload, error: localized }
  }
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function createServer({ handlers, pushEmitter, distDir, token: fixedToken, getLanguage }) {
  // 启动随机 token（测试/脚本可用 OCEAN_WEB_TOKEN 固定）
  const token = fixedToken || crypto.randomBytes(24).toString('hex')
  let projectSet = false
  // 当前项目：用于解析「http.cjs 自身直出」的 401/404 文案语言（handler 结果另有 wrapper 兜底）。
  let currentProject = null
  let languageCache = null
  const sseClients = new Set()

  const resolveHttpLanguage = () => {
    if (typeof getLanguage === 'function') {
      try { return getLanguage() } catch { return 'zh-CN' }
    }
    const key = currentProject || ''
    if (languageCache && languageCache.project === key) return languageCache.value
    let value = 'zh-CN'
    try {
      value = resolveLanguage({
        appConfig: currentProject ? { lastProjectPath: currentProject } : null,
        readGeneralSettings,
      })
    } catch { value = 'zh-CN' }
    languageCache = { project: key, value }
    return value
  }

  // 把 http.cjs 直出的错误文案接入同一字典（非 en 原样返回）。
  const localize = (message) => {
    if (!errorMessages || typeof errorMessages.localizeMessage !== 'function') return message
    try { return errorMessages.localizeMessage(message, resolveHttpLanguage()) } catch { return message }
  }

  pushEmitter.on('push', ({ channel, payload }) => {
    const frame = `data: ${JSON.stringify({ channel, payload })}\n\n`
    for (const res of sseClients) res.write(frame)
  })

  async function invoke(channel, ...args) {
    if (HTTP_DENIED_CHANNELS.has(channel)) {
      const err = new Error('channel not available over http')
      err.statusCode = 403
      throw err
    }
    if (!handlers.has(channel)) {
      const err = new Error(`unknown channel: ${channel}`)
      err.statusCode = 404
      throw err
    }
    if (!HTTP_ALLOWED_CHANNELS.has(channel)) {
      // 白名单之外一律拒绝：破坏性通道（审核通过、删除 .git、写配置…）默认不可经 HTTP 调用
      const err = new Error(`channel not allowed over http: ${channel}`)
      err.statusCode = 403
      throw err
    }
    const handler = handlers.get(channel)
    if (!projectSet && !PRE_PROJECT_CHANNELS.has(channel)) {
      const err = new Error('no project selected: call set-project-path first')
      err.statusCode = 403
      throw err
    }
    // 0 个 handler 使用 event 参数（已核实），null 占位即可
    const result = await handler(null, ...args)
    if (channel === 'set-project-path' || channel === 'init-project-dir') projectSet = true
    if (channel === 'set-project-path') {
      currentProject = typeof args[0] === 'string' && args[0] ? args[0] : null
      languageCache = null
    } else if (channel === 'init-project-dir' && typeof args[0] === 'string' && args[0]) {
      currentProject = args[0]
      languageCache = null
    } else if (channel === 'save-general-settings') {
      // 语言变更：清掉缓存，下一次直出错误按新 general.json 解析
      languageCache = null
    }
    return result === undefined ? { success: true } : result
  }

  function serveStatic(res, pathname) {
    if (!fs.existsSync(distDir)) {
      sendJson(res, 404, { error: `dist 未构建：${distDir}，请先执行 pnpm web:build` }, localize)
      return
    }
    let rel
    try {
      rel = decodeURIComponent(pathname)
    } catch {
      res.writeHead(400)
      res.end()
      return
    }
    if (rel === '/') rel = '/index.html'
    const filePath = path.normalize(path.join(distDir, rel))
    if (!filePath.startsWith(path.normalize(distDir) + path.sep) && filePath !== path.normalize(distDir)) {
      res.writeHead(403)
      res.end()
      return
    }
    fs.readFile(filePath, (err, buf) => {
      const isHtml = filePath.toLowerCase().endsWith('.html')
      if (err) {
        // SPA 兜底：未知路径回 index.html（同样注入 token）
        fs.readFile(path.join(distDir, 'index.html'), (e2, index) => {
          if (e2) { res.writeHead(404); res.end('not found'); return }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(injectToken(index.toString('utf-8'), token))
        })
        return
      }
      if (isHtml) {
        // 首页注入 token：网页端 fetch/SSE 带回来，其他页面拿不到可用的 token
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(injectToken(buf.toString('utf-8'), token))
        return
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' })
      res.end(buf)
    })
  }

  async function handleRequest(req, res) {
    // CORS 只对本机 origin 回 ACAO（dev 模式 vite(5273) 跨域访问 API(8787) 依赖这三个头）
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : ''
    if (isLocalOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
    }
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-ocean-token')
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

    let url
    try { url = new URL(req.url, 'http://127.0.0.1') } catch { res.writeHead(400); res.end(); return }

    // 鉴权：静态资源（含注入 token 的首页）不需要 token，API 与 SSE 必须带
    if (url.pathname.startsWith('/api/') && requestToken(req, url) !== token) {
      sendJson(res, 401, { success: false, error: 'invalid or missing token（从服务端首页获取 token）' }, localize)
      return
    }

    // SSE：instance-detail-delta 与 agent-loop-event 两条推送共用一条连接
    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      })
      res.write(': connected\n\n')
      sseClients.add(res)
      const ping = setInterval(() => res.write(': ping\n\n'), 25000)
      req.on('close', () => { clearInterval(ping); sseClients.delete(res) })
      return
    }

    const m = url.pathname.match(/^\/api\/ipc\/([a-z0-9-]+)$/)
    if (m && req.method === 'POST') {
      try {
        const raw = await readBody(req)
        let args = []
        try { args = raw ? (JSON.parse(raw).args || []) : [] } catch {
          const e = new Error('invalid json body')
          e.statusCode = 400
          throw e
        }
        const result = await invoke(m[1], ...args)
        sendJson(res, 200, result)
      } catch (e) {
        sendJson(res, e.statusCode || 500, { success: false, error: String(e.message || e) })
      }
      return
    }

    if (req.method === 'GET') { serveStatic(res, url.pathname); return }

    res.writeHead(405)
    res.end()
  }

  const server = http.createServer((req, res) => {
    // 兜底：任何同步/异步异常都不允许打崩进程（畸形请求曾致 URIError 崩溃）
    handleRequest(req, res).catch((e) => {
      console.error('[http] 请求处理异常:', req.method, req.url, String((e && e.message) || e))
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false, error: 'internal error' }))
      } else {
        try { res.end() } catch { res.destroy() }
      }
    })
  })

  // Node>=18 默认 requestTimeout=300s，run-agent-loop 会被掐断
  server.requestTimeout = 0
  server.headersTimeout = 60000

  return { server, invoke, token, getSseClientCount: () => sseClients.size }
}

module.exports = { createServer, PRE_PROJECT_CHANNELS, HTTP_ALLOWED_CHANNELS }
