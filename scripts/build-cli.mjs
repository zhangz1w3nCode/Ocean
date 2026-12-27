#!/usr/bin/env node
// 构建 Ocean CLI 单文件可执行程序（bun build --compile）。
//
// 产物：electron/dist/cli/ocean（macOS arm64，自包含，权限 0755）。
// 版本在构建期通过 --define 注入 __OCEAN_CLI_VERSION__，运行期不再读取 package.json。
//
// 用法：node scripts/build-cli.mjs
//   OCEAN_CLI_BUN_TARGET  覆盖 bun --target（默认 bun-darwin-arm64）
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgPath = path.join(repoRoot, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
const version = pkg.version
if (!version) {
  console.error('[build:cli] package.json 缺少 version 字段')
  process.exit(1)
}

const entry = path.join(repoRoot, 'electron', 'bin', 'ocean.ts')
const outDir = path.join(repoRoot, 'electron', 'dist', 'cli')
const outfile = path.join(outDir, 'ocean')
fs.mkdirSync(outDir, { recursive: true })

const target = process.env.OCEAN_CLI_BUN_TARGET || 'bun-darwin-arm64'
const args = [
  'build',
  entry,
  '--compile',
  '--minify',
  '--bytecode',
  `--target=${target}`,
  `--outfile=${outfile}`,
  '--define',
  `__OCEAN_CLI_VERSION__=${JSON.stringify(version)}`,
]

console.log(`[build:cli] bun ${args.join(' ')}`)
const result = spawnSync('bun', args, { stdio: 'inherit', cwd: repoRoot, env: process.env })
if (result.error) {
  console.error('[build:cli] 无法执行 bun，请先安装 Bun：https://bun.sh')
  console.error(String(result.error))
  process.exit(1)
}
if (result.status !== 0) {
  process.exit(result.status ?? 1)
}

fs.chmodSync(outfile, 0o755)
const size = fs.statSync(outfile).size
const mb = (size / 1024 / 1024).toFixed(1)
console.log(`[build:cli] 输出 ${path.relative(repoRoot, outfile)}（${mb} MB，mode 0755，target ${target}）`)
