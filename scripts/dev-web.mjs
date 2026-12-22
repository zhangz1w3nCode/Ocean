// `pnpm web:dev` 入口：同时起 vite(5273) 与网页端 API(8787)。
//
// 每次启动生成一个随机 dev token，同一个值分别交给两个子进程：
//   - server 的 OCEAN_WEB_TOKEN：electron/server/http.cjs 用它校验 /api/* 与 /api/events
//   - vite 的 VITE_OCEAN_WEB_TOKEN：vite 以 VITE_ 前缀把它放进 dev 的 import.meta.env，
//     前端 src/webApiShim.ts 在拿不到 window 注入时回退到它
//
// 为什么不用固定字面量：固定值一旦被外人知道，就能拿去对任何用同一常量的部署；随机后每次启动即失效。
// 该值只存在于 dev 进程与 dev 页面：build 时 vite.config 会把 VITE_OCEAN_WEB_TOKEN 从
// process.env 删掉、并 define 成空串，因此永远进不了 dist。

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const apiBase = 'http://127.0.0.1:8787'
const pagePort = '5273'
const token = `dev-${randomBytes(24).toString('hex')}`

const targets = [
  {
    name: 'vite',
    args: [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', pagePort],
    env: { VITE_OCEAN_API: apiBase, VITE_OCEAN_WEB_TOKEN: token },
  },
  {
    name: 'server',
    args: [path.join(root, 'electron', 'server', 'index.cjs')],
    env: { OCEAN_WEB_TOKEN: token },
  },
]

const children = []
let shuttingDown = false

function stopAll(exitCode) {
  if (shuttingDown) return
  shuttingDown = true
  const alive = (child) => child.exitCode === null && child.signalCode === null
  for (const child of children) if (alive(child)) child.kill('SIGTERM')
  const force = setTimeout(() => {
    for (const child of children) if (alive(child)) child.kill('SIGKILL')
    process.exit(exitCode)
  }, 3000)
  force.unref()
  Promise.all(children.map((child) => (alive(child)
    ? new Promise((resolve) => child.once('exit', resolve))
    : Promise.resolve()))).then(() => process.exit(exitCode))
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => stopAll(0))
}

console.log(`[web:dev] page:  http://localhost:${pagePort}（token 由 vite 的 dev import.meta.env 注入）`)
console.log(`[web:dev] api:   ${apiBase}（校验同一个 token；不带 token 一律 401）`)
console.log(`[web:dev] token: ${token}`)
console.log(`[web:dev] 直连示例：curl -s -X POST -H "x-ocean-token: ${token}" -d '{"args":[]}' ${apiBase}/api/ipc/get-app-version`)
console.log('')

for (const target of targets) {
  const child = spawn(process.execPath, target.args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...target.env },
  })
  child.on('error', (err) => {
    console.error(`[web:dev] ${target.name} 启动失败:`, err.message)
    stopAll(1)
  })
  child.on('exit', (code, signal) => {
    // 任一子进程退出（端口占用、崩溃、Ctrl-C 传导）就收掉另一个，避免留半截进程
    stopAll(code ?? (signal ? 1 : 0))
  })
  children.push(child)
}