#!/usr/bin/env node
// 打包断言（P1 回归）：新增的 electron/i18n/errors.cjs 一旦不在 build.files 里，
// 打包版 require 失败并被 launch.cjs 的 try/catch 吞掉，100 个 handler 全部静默不翻译。
//
// 本脚本做四件事：
//   1) 用 electron-builder 真实的 FileMatcher 校验 build.files 同时包含 loader 与字典 JSON；
//   2) 若找到 app.asar（参数或 release/ 下自动搜索），校验 asar 清单包含这些文件；
//   3) 用 Electron 的 asar-aware fs 从 asar 内读取这些文件（打包后 require 依赖的就是它）；
//   4) extractAll 到临时目录后 require errors.cjs，实测 en 翻译 / zh 原样。
//
// 用法：node scripts/e2e/verify-packaging.mjs [app.asar 路径]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const req = createRequire(import.meta.url)
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const REQUIRED = [
  'electron/i18n/errors.cjs',
  'electron/i18n/errors/zh.json',
  'electron/i18n/errors/en.json',
  'electron/i18n/errors/fragments.json',
]

let failed = false
const check = (ok, msg, extra) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}${extra === undefined ? '' : ` :: ${extra}`}`)
  if (!ok) failed = true
}
const resolveFromElectronBuilder = (id) =>
  req.resolve(id, { paths: [path.dirname(req.resolve('electron-builder'))] })

// 1) build.files
const { FileMatcher } = req(resolveFromElectronBuilder('app-builder-lib/out/fileMatcher'))
const filter = new FileMatcher(ROOT, ROOT, (p) => p, pkg.build.files).createFilter()
const stat = { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false }
for (const f of REQUIRED) check(filter(path.join(ROOT, f), stat), `build.files 包含 ${f}`)

// 定位 app.asar
function findAsar(dir) {
  if (!fs.existsSync(dir)) return ''
  const st = fs.statSync(dir)
  if (st.isFile()) return dir.endsWith('app.asar') ? dir : ''
  for (const name of fs.readdirSync(dir)) {
    const found = findAsar(path.join(dir, name))
    if (found) return found
  }
  return ''
}
const argAsar = process.argv.slice(2).find((a) => !a.startsWith('-'))
let asarPath = argAsar ? path.resolve(argAsar) : ''
if (!asarPath) {
  const releaseDir = path.join(ROOT, pkg.build?.directories?.output || 'release')
  if (fs.existsSync(releaseDir)) asarPath = findAsar(releaseDir)
}
if (!asarPath || !fs.existsSync(asarPath)) {
  console.log('SKIP asar 断言：未找到 app.asar（先运行 electron-builder --dir）')
  process.exit(failed ? 1 : 0)
}
console.log('asar:', asarPath)

// 2) asar 清单
const asar = req(resolveFromElectronBuilder('@electron/asar'))
const entries = new Set(
  (await asar.listPackage(asarPath)).map((e) => e.replace(/\\/g, '/').replace(/^\/+/, '')),
)
for (const f of REQUIRED) check(entries.has(f), `asar 清单包含 ${f}`)

// 3) Electron asar-aware fs 读取（打包运行时 require 依赖的读取路径）
const electronBin = req('electron')
const readScript = `const fs=require('fs');for(const f of ${JSON.stringify(REQUIRED)}){const b=fs.readFileSync(${JSON.stringify(asarPath)}+'/'+f);if(!b.length)throw new Error('empty '+f)}console.log('asar-fs-ok')`
try {
  const out = execFileSync(electronBin, ['-e', readScript], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
  })
  check(out.includes('asar-fs-ok'), 'Electron asar fs 可读取 loader + 3 个 JSON')
} catch (error) {
  check(false, 'Electron asar fs 可读取 loader + 3 个 JSON', String(error.message || error))
}

// 4) extractAll → require 实测
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-asar-verify-'))
try {
  await asar.extractAll(asarPath, tmp)
  const errorsModule = req(path.join(tmp, 'electron', 'i18n', 'errors.cjs'))
  for (const [zh, en] of [['执行超时', 'Execution timed out'], ['用户中止', 'Aborted by user']]) {
    const got = errorsModule.localizeMessage(zh, 'en-US')
    check(got === en, `asar 内 errors.cjs 可 require 并翻译：${zh} → ${en}`, got)
  }
  check(
    errorsModule.localizeMessage('任务名称已存在', 'zh-CN') === '任务名称已存在',
    'asar 内 zh 文案原样返回（逐字节不变）',
  )
} catch (error) {
  check(false, 'asar 内 errors.cjs require 实测', String(error.message || error))
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

process.exit(failed ? 1 : 0)
