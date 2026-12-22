#!/usr/bin/env node
// 用 src/utils/oceanCliSkillContent.ts 重新生成 ocean-cli skill 产物。
//
// 背景：设置页「通用 → ocean-cli skill → 安装」是把同一个常量写进
// <项目>/.ocean/skills/ocean-cli/SKILL.md；直接编辑产物会被下次安装覆盖。
// 本脚本让产物可复现，模板改动只需要改那个纯字符串模块。
//
// 用法：
//   node scripts/gen-ocean-cli-skill.mjs [项目根]
//     写 <项目根>/.ocean/skills/ocean-cli/SKILL.md（默认项目根 = 当前目录，目录不存在则创建）
//   node scripts/gen-ocean-cli-skill.mjs --out <文件路径>
//     写任意位置（bot 家目录那种不在 <项目>/.ocean/skills 下的 skill 根，产物内容完全一致）
//
// 实现：esbuild 把该模块打成临时 CJS 再 require，保证脚本与前端用的是同一份文本。
import { createRequire } from 'node:module'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourceModule = path.join(repoRoot, 'src', 'utils', 'oceanCliSkillContent.ts')

function fail(message) {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const usage = `用法:
  node scripts/gen-ocean-cli-skill.mjs [项目根]
  node scripts/gen-ocean-cli-skill.mjs --out <文件路径>`

// 参数：位置参数是项目根；--out 覆盖产物路径
let rootArg = ''
let outArg = ''
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i]
  if (arg === '--out') {
    outArg = argv[i + 1] || ''
    if (!outArg) fail(`--out 需要一个文件路径\n${usage}`)
    i += 1
  } else if (arg === '-h' || arg === '--help') {
    process.stdout.write(`${usage}\n`)
    process.exit(0)
  } else if (arg.startsWith('--')) {
    fail(`未知参数: ${arg}\n${usage}`)
  } else if (rootArg) {
    fail(`多余的参数: ${arg}\n${usage}`)
  } else {
    rootArg = arg
  }
}

const projectRoot = path.resolve(rootArg || process.cwd())
const target = outArg
  ? path.resolve(outArg)
  : path.join(projectRoot, '.ocean', 'skills', 'ocean-cli', 'SKILL.md')

// 临时目录里编译：不往仓库写任何中间产物
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-skill-'))
const bundlePath = path.join(tmpDir, 'oceanCliSkillContent.cjs')
try {
  try {
    buildSync({
      entryPoints: [sourceModule],
      outfile: bundlePath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
    })
  } catch (e) {
    fail(`编译模板失败: ${sourceModule}\n${e?.message ?? String(e)}`)
  }

  const constant = require(bundlePath)
  const content = constant?.SKILL_CONTENT
  if (typeof content !== 'string' || content.length === 0) {
    fail(`模板没有导出非空 SKILL_CONTENT: ${sourceModule}`)
  }

  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf8')
  process.stdout.write(`已生成 ${target}（${Buffer.byteLength(content, 'utf8')} 字节）\n`)
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}