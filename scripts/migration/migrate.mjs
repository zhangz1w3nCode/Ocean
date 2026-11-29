#!/usr/bin/env node
/**
 * 资产目录迁移：把八类资产从旧位置搬到 .ocean/ 下，并把引用写法统一为去点形式。
 *
 * 用法：
 *   node scripts/migration/migrate.mjs                  # 预览（默认，不写盘）
 *   node scripts/migration/migrate.mjs --apply          # 实际执行
 *   node scripts/migration/migrate.mjs --root /path/to/project
 *   node scripts/migration/migrate.mjs --apply --no-rewrite   # 只搬目录，不改写引用
 *
 * 设计原则：
 *   - 默认 dry-run：不加 --apply 只打印计划，绝不写盘
 *   - 幂等：目标已存在则跳过，重复执行安全
 *   - 不静默覆盖：目标目录已存在时只警告，不合并、不删除
 *   - 历史存档不改写：instance/ 与 tasks/ 是「当时发生的事实」
 *
 * 详见同目录 README.md。
 */
import fs from 'node:fs'
import path from 'node:path'

const KINDS = ['knowledges', 'nodes', 'tasks', 'workflows', 'resources', 'codebases', 'skills', 'agents']

/** 只有 skills / agents 曾按资产来源分放在 .pi 与 .claude 下 */
const SIDE_SCOPED = new Set(['skills', 'agents'])

/** 引用改写：去掉资产目录前缀上的点。只匹配六类根目录资产。 */
const REWRITE_KINDS = ['knowledges', 'nodes', 'tasks', 'workflows', 'resources', 'codebases']
// lookbehind 排除前导字母/下划线/点/斜杠，避免把 `xxx.nodes/y` 这类普通串当成资产引用
const DOT_PREFIX = new RegExp(`(?<![\\w.\\\\/])\\.(${REWRITE_KINDS.join('|')})/`, 'g')
/** .pi/agents/ → agents/、.claude/skills/ → skills/；不碰 .pi/SYSTEM.md 这类 harness 自身配置 */
const SIDE_PREFIX = /(?<![\w.\\\\/])\.(?:pi|claude)\/(agents|skills)\//g

/**
 * 历史存档不改写：instance/ 是执行快照，tasks/ 是历史任务记录，都是「当时发生的事实」。
 * 按路径段判断，兼容旧位置（.tasks/）与新位置（.ocean/tasks/）两种形态。
 */
function hasSkippedSegment(filePath) {
  const segs = filePath.split(path.sep)
  return segs.some((s) => s === 'instance' || s === 'tasks' || s === '.tasks')
}

const TEXT_EXT = new Set(['.md', '.mdx', '.json', '.yaml', '.yml', '.txt'])

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const out = { apply: false, rewrite: true, root: process.cwd() }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') out.apply = true
    else if (a === '--no-rewrite') out.rewrite = false
    else if (a === '--root') out.root = path.resolve(argv[++i] ?? '')
    else if (a === '--help' || a === '-h') out.help = true
    else throw new Error(`未知参数: ${a}`)
  }
  if (argv.includes('--root') && !out.root) throw new Error('--root 需要一个路径')
  return out
}

function printHelp() {
  console.log(`资产目录迁移

用法:
  node scripts/migration/migrate.mjs [--apply] [--root <path>] [--no-rewrite]

  (无参数)          预览将要做的改动，不写盘
  --apply           实际执行迁移
  --root <path>     项目根目录，默认为当前目录
  --no-rewrite      只搬目录，不改写文件内的引用写法
  -h, --help        显示本帮助`)
}

// ---------------------------------------------------------------------------
// 规划
// ---------------------------------------------------------------------------

/** 旧位置：六类在项目根，skills/agents 可能在 .pi 或 .claude 下 */
function legacyCandidates(root, kind) {
  if (SIDE_SCOPED.has(kind)) {
    return [path.join(root, '.pi', kind), path.join(root, '.claude', kind)]
  }
  return [path.join(root, `.${kind}`)]
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** 空目录：新版应用首次启动会由 init-project-dir 建出空目录，应允许接管，否则迁移永远卡在「目标已存在」 */
function isEmptyDir(p) {
  try {
    return fs.statSync(p).isDirectory() && fs.readdirSync(p).length === 0
  } catch {
    return false
  }
}

/** 统计目录内文件数，用于预览「搬了多少」 */
function countFiles(dir) {
  let n = 0
  const walk = (d) => {
    let entries
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else n++
    }
  }
  walk(dir)
  return n
}

function planMoves(root) {
  const moves = []
  const skipped = []

  for (const kind of KINDS) {
    const dest = path.join(root, '.ocean', kind)
    const sources = legacyCandidates(root, kind).filter(isDir)

    if (sources.length === 0) continue

    if (isDir(dest) && !isEmptyDir(dest)) {
      skipped.push({ kind, dest, sources, reason: '目标已存在且有内容，跳过（请手动确认是否合并）' })
      continue
    }

    // 双源并存（.pi/skills 与 .claude/skills 都在）：只搬第一个，需提示第二个的去向
    const [primary, ...rest] = sources
    moves.push({
      kind,
      from: primary,
      to: dest,
      fileCount: countFiles(primary),
      replacesEmptyDir: isDir(dest) && isEmptyDir(dest),
    })
    for (const r of rest) {
      skipped.push({ kind, dest, sources: [r], reason: `与 ${primary} 并存，仅搬第一份（${countFiles(r)} 个文件）；此份原地保留，需自行处理` })
    }
  }

  return { moves, skipped }
}

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

function applyMoves(moves) {
  const done = []
  for (const m of moves) {
    try {
      fs.mkdirSync(path.dirname(m.to), { recursive: true })
      // 空目录先移除，否则 rename 会因目标已存在而 ENOTEMPTY
      if (m.replacesEmptyDir) fs.rmdirSync(m.to)
      fs.renameSync(m.from, m.to)
      done.push(m)
    } catch (err) {
      // 跨分区 rename 会 EXDEV，回退到递归复制后删除源
      if (err && err.code === 'EXDEV') {
        fs.cpSync(m.from, m.to, { recursive: true })
        fs.rmSync(m.from, { recursive: true, force: true })
        done.push(m)
      } else {
        throw new Error(`搬移失败 ${m.from} -> ${m.to}: ${err.message}`)
      }
    }
  }
  return done
}

/** 递归收集指定目录下的可改写文本文件，跳过历史存档 */
function walkFiles(dir, hits) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'instance') continue
      walkFiles(p, hits)
      continue
    }
    if (hasSkippedSegment(p)) continue
    if (!TEXT_EXT.has(path.extname(p).toLowerCase())) continue
    hits.push(p)
  }
}

/**
 * 规划改写。
 * scanDirs 同时包含已存在的 .ocean 与「尚未搬入的旧目录」——
 * 否则 dry-run 看不到旧目录内容的改写量，与实际执行不一致。
 */
function planRewrites(scanDirs) {
  const files = []
  for (const d of scanDirs) {
    if (isDir(d)) walkFiles(d, files)
  }

  const changes = []
  for (const file of files) {
    let text
    try {
      text = fs.readFileSync(file, 'utf-8')
    } catch {
      continue
    }
    const dots = (text.match(DOT_PREFIX) || []).length
    const sides = (text.match(SIDE_PREFIX) || []).length
    if (dots + sides > 0) changes.push({ file, replacements: dots + sides })
  }
  return changes
}

function applyRewrites(changes) {
  const done = []
  for (const c of changes) {
    const text = fs.readFileSync(c.file, 'utf-8')
    const next = text.replace(DOT_PREFIX, '$1/').replace(SIDE_PREFIX, '$1/')
    if (next !== text) {
      fs.writeFileSync(c.file, next, 'utf-8')
      done.push(c)
    }
  }
  return done
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    printHelp()
    return
  }

  const root = args.root
  if (!isDir(root)) {
    console.error(`项目根不存在或不是目录: ${root}`)
    process.exit(2)
  }

  const rel = (p) => p.startsWith(root) ? p.slice(root.length + 1) || '.' : p
  const mode = args.apply ? '执行' : '预览（dry-run）'

  console.log(`模式: ${mode}`)
  console.log(`项目根: ${root}`)
  console.log('')

  const { moves, skipped } = planMoves(root)

  if (moves.length === 0 && skipped.length === 0) {
    console.log('未发现需要搬迁的旧目录。')
  }

  if (moves.length > 0) {
    console.log(`搬家计划（${moves.length} 项）：`)
    for (const m of moves) {
      const note = m.replacesEmptyDir ? '  (接管空目录)' : ''
      console.log(`  ${rel(m.from)}  ->  ${rel(m.to)}   (${m.fileCount} 个文件)${note}`)
    }
    console.log('')
  }

  if (skipped.length > 0) {
    console.log(`跳过（${skipped.length} 项）：`)
    for (const s of skipped) {
      console.log(`  ${s.sources.map(rel).join(' / ')}: ${s.reason}`)
    }
    console.log('')
  }

  let rewritten = []
  if (args.rewrite) {
    // 预览与执行必须用同一份扫描集合：已存在的 .ocean + 即将搬入的旧目录
    const scanDirs = [
      path.join(root, '.ocean'),
      ...moves.map((m) => m.from),
    ]
    rewritten = planRewrites(scanDirs)
    if (rewritten.length > 0) {
      console.log(`引用改写计划（${rewritten.length} 个文件）：`)
      for (const r of rewritten) {
        console.log(`  ${rel(r.file)}   (${r.replacements} 处)`)
      }
    } else {
      console.log('引用改写: 无需要改写的文件。')
    }
    console.log('')
  }

  if (!args.apply) {
    console.log('以上为预览。确认无误后加 --apply 实际执行（建议先备份整个项目目录）。')
    return
  }

  // ---- 实际执行 ----
  if (moves.length > 0) {
    const done = applyMoves(moves)
    console.log(`已搬迁 ${done.length} 个目录。`)
  }
  if (args.rewrite) {
    // 搬完之后重新扫描：此时内容已在 .ocean/ 下
    const changes = planRewrites([path.join(root, '.ocean')])
    const done = applyRewrites(changes)
    console.log(`已改写 ${done.length} 个文件中的引用写法。`)
  }

  console.log('')
  console.log('迁移完成。请打开 Ocean 确认各类资产列表非空，或用 ocean workflow list / ocean workflow doctor <工作流名> 校验。')
}

try {
  main()
} catch (err) {
  console.error(`迁移失败: ${err.message}`)
  process.exit(1)
}