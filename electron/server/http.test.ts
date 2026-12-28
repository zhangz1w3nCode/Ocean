import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import net from 'node:net'

const tmp = mkdtempSync(join(tmpdir(), 'ocean-http-'))
process.env.OCEAN_USER_DATA = join(tmp, 'user-data')
process.env.HOME = tmp
process.env.OCEAN_NO_DIALOG = '1'

const req = createRequire(import.meta.url)
const { handlers, pushEmitter } = req('./registry.cjs')
const { createServer } = req('./http.cjs')

const distDir = join(tmp, 'dist')
mkdirSync(distDir, { recursive: true })
writeFileSync(join(distDir, 'index.html'), '<!DOCTYPE html><html><body>ocean-web-dist</body></html>')

let server: any
let invoke: (ch: string, ...a: unknown[]) => Promise<any>
let token = ''
let base = ''

beforeAll(async () => {
  // 固定 token：测试里直接带 header；生产由 createServer 随机生成并注入首页
  ;({ server, invoke, token } = createServer({ handlers, pushEmitter, distDir, token: 'test-token' }))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  await new Promise<void>((r) => server.close(r))
  rmSync(tmp, { recursive: true, force: true })
})

const post = (ch: string, args: unknown[], headers: Record<string, string> = {}) =>
  fetch(`${base}/api/ipc/${ch}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ocean-token': token, ...headers },
    body: JSON.stringify({ args }),
  }).then(async (r) => ({ status: r.status, body: await r.json(), headers: r.headers }))

const postNoToken = (ch: string, args: unknown[]) =>
  fetch(`${base}/api/ipc/${ch}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ args }),
  }).then(async (r) => ({ status: r.status, body: await r.json() }))

describe('HTTP API 层', () => {
  it('未知 channel 返回 404', async () => {
    const r = await post('no-such-channel', [])
    expect(r.status).toBe(404)
    expect(r.body.success).toBe(false)
  })

  it('未选项目前，非白名单 channel 返回 403（堵住 getProjectRoot 回退到仓库目录）', async () => {
    const r = await post('save-node-file', ['x', '# x'])
    expect(r.status).toBe(403)
    expect(r.body.error).toContain('set-project-path')
  })

  it('set-project-path 后，业务 channel 正常读写', async () => {
    const project = join(tmp, 'proj')
    mkdirSync(project, { recursive: true })
    const r1 = await post('set-project-path', [project])
    expect(r1.body.success).toBe(true)

    // 单文件工作流 IPC 已下线，用节点 handler 验证同一条 HTTP→IPC 通路
    const r2 = await post('save-node-file', ['http-demo', '# http demo\n'])
    expect(r2.body.success).toBe(true)

    const r3 = await post('load-node-file', ['http-demo'])
    expect(r3.body.content).toBe('# http demo\n')
  })

  it('非法 JSON body 返回 400', async () => {
    const r = await fetch(`${base}/api/ipc/save-node-file`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ocean-token': token },
      body: '{not-json',
    })
    expect(r.status).toBe(400)
  })

  it('CORS 预检返回 204', async () => {
    const r = await fetch(`${base}/api/ipc/save-node-file`, { method: 'OPTIONS' })
    expect(r.status).toBe(204)
  })

  it('托管 dist/index.html', async () => {
    const r = await fetch(`${base}/`)
    expect(r.status).toBe(200)
    const html = await r.text()
    expect(html).toContain('ocean-web-dist')
    // token 注入首页（网页端从这里取）
    expect(html).toContain(`window.__OCEAN_WEB_TOKEN__="${token}"`)
  })

  it('pushEmitter 推送经 SSE 原样到达客户端', async () => {
    const ac = new AbortController()
    const res = await fetch(`${base}/api/events?token=${token}`, { signal: ac.signal })
    expect(res.headers.get('content-type')).toContain('text/event-stream')

    const reader = (res.body as any).getReader()
    const first = await reader.read() // ': connected\n\n' 注释帧
    expect(new TextDecoder().decode(first.value)).toContain('connected')

    pushEmitter.emit('push', { channel: 'instance-detail-delta', payload: { status: 'running' } })
    const second = await reader.read()
    const text = new TextDecoder().decode(second.value)
    expect(text).toContain('data: ')
    expect(JSON.parse(text.replace(/^data: /, '').trim())).toEqual({
      channel: 'instance-detail-delta',
      payload: { status: 'running' },
    })
    ac.abort()
  })

  it('P1-1 回归：畸形 percent-encoding 返回 400 且服务存活（裸 socket 原始请求）', async () => {
    const rawGet = (rawPath: string) =>
      new Promise<string | null>((resolve) => {
        const sock = net.connect(server.address().port, '127.0.0.1', () => {
          sock.write(`GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
        })
        let data = ''
        sock.on('data', (d) => { data += d })
        sock.on('end', () => resolve(data.split('\r\n')[0]))
        sock.on('error', () => resolve(null))
      })
    // 连发多个畸形路径 + 一个合法请求，进程必须全部存活
    expect(await rawGet('/%zz')).toContain(' 400 ')
    expect(await rawGet('/%')).toContain(' 400 ')
    expect(await rawGet('/a%2')).toContain(' 400 ')
    const ok = await fetch(`${base}/`)
    expect(ok.status).toBe(200)
  })

  it('server.requestTimeout 被关闭（run-agent-loop 可能远超默认 300s）', () => {
    expect(server.requestTimeout).toBe(0)
  })

  it('web-server-* 宿主专用 channel 经 HTTP 一律拒绝（防递归拉起）', async () => {
    const project3 = join(tmp, 'proj3')
    mkdirSync(project3, { recursive: true })
    await post('set-project-path', [project3])
    for (const ch of ['web-server-start', 'web-server-stop', 'web-server-status']) {
      const r = await post(ch, [])
      expect(r.status).toBe(403)
      expect(r.body.error).toContain('not available over http')
    }
  })

  it('invoke 直连（供 index.cjs 的 --project 使用）同样受守卫约束', async () => {
    const project2 = join(tmp, 'proj2')
    mkdirSync(project2, { recursive: true })
    const r = await invoke('set-project-path', project2)
    expect((r as any).success).toBe(true)
  })

  it('P2-23 无 token 的 API 请求一律 401（SSE 同样需要 token）', async () => {
    const r = await postNoToken('get-app-version', [])
    expect(r.status).toBe(401)
    expect(r.body.success).toBe(false)
    expect(r.body.error).toContain('token')

    const sse = await fetch(`${base}/api/events`)
    expect(sse.status).toBe(401)
    await sse.body?.cancel()
  })

  it('P2-23 破坏性 channel 不在白名单：审核通过/删仓库/写配置经 HTTP 一律 403', async () => {
    const project = join(tmp, 'proj-sec')
    mkdirSync(project, { recursive: true })
    await post('set-project-path', [project])
    for (const ch of ['review-approve', 'review-reject', 'review-git-legacy-remove', 'save-review-config', 'review-git-init', 'review-sync-apply', 'review-sync-plan']) {
      const r = await post(ch, [])
      expect(r.status, ch).toBe(403)
      expect(r.body.error, ch).toContain('not allowed over http')
    }
  })

  it('P2-23 CORS 只回本机 origin，不再回 *', async () => {
    const local = await fetch(`${base}/api/ipc/get-app-version`, {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5273' },
    })
    expect(local.headers.get('access-control-allow-origin')).toBe('http://localhost:5273')

    const evil = await fetch(`${base}/api/ipc/get-app-version`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example' },
    })
    expect(evil.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('P2-23 白名单与 webApiShim 的 INVOKE_METHODS 一致（两侧不漂移）', async () => {
    const { HTTP_ALLOWED_CHANNELS } = req('./http.cjs')
    const shim = await import('../../src/webApiShim')
    for (const method of shim.INVOKE_METHODS) {
      expect(HTTP_ALLOWED_CHANNELS.has(shim.methodToChannel(method)), method).toBe(true)
    }
    // 反向：白名单里不应有 web 客户端不用的 channel（review-* / web-server-* / 配置写入等）
    const webChannels = new Set(shim.INVOKE_METHODS.map((m: string) => shim.methodToChannel(m)))
    const extra = [...HTTP_ALLOWED_CHANNELS].filter((ch: string) => !webChannels.has(ch))
    expect(extra).toEqual([])
  })

  it('P2-4 http.cjs 直出的 401/404 文案按当前项目语言本地化（en 英文 / zh 中文）', async () => {
    const CJK = /[\u3400-\u9fff]/
    const mkProject = (name: string, language: string) => {
      const dir = join(tmp, name)
      mkdirSync(join(dir, '.ocean', 'setting'), { recursive: true })
      writeFileSync(join(dir, '.ocean', 'setting', 'general.json'), JSON.stringify({ language }))
      return dir
    }
    const enProj = mkProject('proj-http-en', 'en-US')
    const zhProj = mkProject('proj-http-zh', 'zh-CN')
    // 缺失 dist → 触发 404 直出文案
    const second = createServer({ handlers, pushEmitter, distDir: join(tmp, 'missing-dist'), token: 'second-token' })
    await new Promise<void>((r) => second.server.listen(0, '127.0.0.1', r))
    const b2 = `http://127.0.0.1:${second.server.address().port}`
    const hit401 = () => fetch(`${b2}/api/ipc/get-app-version`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: [] }),
    }).then(async (r) => ({ status: r.status, body: await r.json() as any }))
    try {
      await second.invoke('set-project-path', enProj)
      const r401 = await hit401()
      expect(r401.status).toBe(401)
      expect(r401.body.error).toContain('token')
      expect(r401.body.error).not.toMatch(CJK)

      const r404 = await fetch(`${b2}/`)
      expect(r404.status).toBe(404)
      const body404 = await r404.json() as any
      expect(body404.error).toContain('pnpm web:build')
      expect(body404.error).not.toMatch(CJK)

      // 切到 zh 项目：同一出口立即回中文（同时验证缓存随项目切换失效）
      await second.invoke('set-project-path', zhProj)
      const z401 = await hit401()
      expect(z401.body.error).toMatch(CJK)
    } finally {
      await new Promise<void>((r) => second.server.close(r))
    }
  })
})
