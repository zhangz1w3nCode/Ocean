// ocean run CLI 适配层：ingest / scan / list / show。
//
// 与其它域 CLI 相同的分工：这里只做参数解析、文件遍历与输出格式；
// 归一逻辑在 core/run-record.ts，落盘与幂等在 core/run-store.ts。
import * as fs from 'node:fs'
import * as path from 'node:path'
import { adaptLines, detectHarness, type RunHarness } from '../../core/run-record'
import { ingestRun, listRuns, showRun } from '../../core/run-store'
import {
  type CliArgs,
  printDataTable,
  printJson,
  rawOut,
  strFlag,
  UsageError,
} from './common'

const HARNESS_VALUES = ['codex', 'pi', 'auto'] as const
type HarnessChoice = (typeof HARNESS_VALUES)[number]

function harnessFlag(args: CliArgs): HarnessChoice {
  const value = strFlag('harness', args)
  if (value === undefined) return 'auto'
  if (!(HARNESS_VALUES as readonly string[]).includes(value)) {
    throw new UsageError(`未知的 harness: ${value}（可用：${HARNESS_VALUES.join(' | ')}）`)
  }
  return value as HarnessChoice
}

function readText(file: string): string {
  if (file === '-') return fs.readFileSync(0, 'utf-8')
  try {
    return fs.readFileSync(file, 'utf-8')
  } catch (e: any) {
    throw new Error(`读取会话文件失败 ${file}: ${e.message}`)
  }
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n/)
}

function resolveHarness(lines: string[], choice: HarnessChoice, file: string): RunHarness {
  if (choice !== 'auto') return choice
  const detected = detectHarness(lines)
  if (!detected) {
    throw new UsageError(`无法识别会话格式：${file}（首行需要 type=session_meta 或 type=session；可用 --harness 指定）`)
  }
  return detected
}

function parseLimit(args: CliArgs): number | undefined {
  const raw = strFlag('limit', args)
  if (raw === undefined) return undefined
  if (!/^\d+$/.test(raw.trim()) || Number(raw) <= 0) {
    throw new UsageError('--limit 需要正整数（如 --limit 20）')
  }
  return Number(raw)
}

function parseSince(args: CliArgs): number | undefined {
  const raw = strFlag('since', args)
  if (raw === undefined) return undefined
  const value = raw.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new UsageError('--since 需要 YYYY-MM-DD 格式')
  }
  const ms = new Date(`${value}T00:00:00`).getTime()
  if (!Number.isFinite(ms)) throw new UsageError('--since 不是合法日期')
  return ms
}

/** 递归收集 .jsonl；不跟随符号链接（目录与文件都不跟随）。 */
export function collectJsonl(dir: string): string[] {
  const files: string[] = []
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop() as string
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      // 单个目录不可读不应让整次 scan 失败。
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(full)
    }
  }
  return files.sort()
}

async function ingestText(root: string, file: string, text: string, harness: HarnessChoice) {
  const lines = splitLines(text)
  const resolved = resolveHarness(lines, harness, file)
  const adapted = adaptLines(lines, resolved)
  const result = await ingestRun(root, adapted.events, {
    source_file: file,
    damaged: adapted.damaged,
  })
  return {
    file,
    harness: resolved,
    run_id: result.run_id,
    added: result.added,
    skipped: result.skipped,
    total: result.total,
    damaged: adapted.damaged,
  }
}

function printIngestText(result: {
  file?: string
  harness: RunHarness
  run_id: string | null
  added: number
  skipped: number
  total: number
  damaged: number
}): void {
  const rows = [
    ['harness', result.harness],
    ['run_id', result.run_id ?? '(no events)'],
    ['added', String(result.added)],
    ['skipped', String(result.skipped)],
    ['total', String(result.total)],
    ['damaged', String(result.damaged)],
  ]
  if (result.file) rows.unshift(['file', result.file])
  printDataTable(['Field', 'Value'], rows)
}

async function handleIngest(root: string, args: CliArgs): Promise<void> {
  const file = args.positional[0]
  if (!file) throw new UsageError('缺少参数 file：ocean run ingest <file|-> [--harness codex|pi|auto] [--json]')
  const harness = harnessFlag(args)
  const result = await ingestText(root, file, readText(file), harness)
  if (args.flags.json) printJson(result)
  else printIngestText(result)
}

async function handleScan(root: string, args: CliArgs): Promise<void> {
  const dir = strFlag('dir', args)
  if (!dir) throw new UsageError('缺少参数 --dir <path>：ocean run scan --dir <path> [--harness codex|pi|auto] [--since YYYY-MM-DD] [--json]')
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`scan 目录不存在或不是目录: ${dir}`)
  }
  const harness = harnessFlag(args)
  const since = parseSince(args)
  const results: Array<{
    file: string
    harness: RunHarness
    run_id: string | null
    added: number
    skipped: number
    total: number
    damaged: number
  }> = []

  for (const file of collectJsonl(dir)) {
    if (since !== undefined) {
      const stat = fs.statSync(file)
      if (stat.mtimeMs < since) continue
    }
    results.push(await ingestText(root, file, readText(file), harness))
  }

  if (args.flags.json) {
    printJson(results)
    return
  }
  if (results.length === 0) {
    rawOut('（没有匹配的 .jsonl 文件）')
    return
  }
  printDataTable(
    ['FILE', 'HARNESS', 'RUN_ID', 'ADDED', 'SKIPPED', 'TOTAL', 'DAMAGED'],
    results.map((item) => [
      item.file,
      item.harness,
      item.run_id ?? '(no events)',
      String(item.added),
      String(item.skipped),
      String(item.total),
      String(item.damaged),
    ]),
  )
}

function handleList(root: string, args: CliArgs): void {
  const runs = listRuns(root)
  if (args.flags.json) {
    printJson(runs)
    return
  }
  if (runs.length === 0) {
    rawOut('（没有 run 记录）')
    return
  }
  printDataTable(
    ['RUN_ID', 'HARNESS', 'EVENTS', 'FIRST_TS', 'LAST_TS', 'PROJECT_ROOT'],
    runs.map((meta) => [
      meta.run_id,
      meta.harness,
      String(meta.event_count),
      meta.first_ts ?? '',
      meta.last_ts ?? '',
      meta.project_root,
    ]),
  )
}

function preview(content: string): string {
  const single = content.replace(/\s+/g, ' ').trim()
  return single.length > 80 ? `${single.slice(0, 80)}…` : single
}

function handleShow(root: string, args: CliArgs): void {
  const runId = args.positional[0]
  if (!runId) throw new UsageError('缺少参数 run_id：ocean run show <run_id> [--json] [--limit N]')
  const limit = parseLimit(args)
  const result = showRun(root, runId, limit)
  if (!result) throw new Error(`run 不存在: ${runId}`)

  if (args.flags.json) {
    printJson(result)
    return
  }

  const meta = result.meta
  printDataTable(['Field', 'Value'], [
    ['run_id', meta.run_id],
    ['harness', `${meta.harness} ${meta.harness_version}`.trim()],
    ['project_root', meta.project_root],
    ['events', String(meta.event_count)],
    ['seq', `${meta.first_seq}..${meta.last_seq}`],
    ['first_ts', meta.first_ts ?? ''],
    ['last_ts', meta.last_ts ?? ''],
    ['damaged_lines', String(meta.damaged_lines)],
  ])
  rawOut('')
  printDataTable(
    ['SEQ', 'TS', 'ROLE', 'KIND', 'TOOL', 'STATUS', 'MS', 'CONTENT'],
    result.events.map((event) => [
      String(event.seq),
      event.ts,
      event.role ?? '',
      event.kind,
      event.tool ?? '',
      event.status,
      event.duration_ms == null ? '' : String(event.duration_ms),
      preview(event.content),
    ]),
  )
}

export async function handleRun(root: string, args: CliArgs): Promise<void> {
  switch (args.subcommand) {
    case 'ingest':
      await handleIngest(root, args)
      break
    case 'scan':
      await handleScan(root, args)
      break
    case 'list':
      handleList(root, args)
      break
    case 'show':
      handleShow(root, args)
      break
    default:
      throw new UsageError(`未知的 run 子命令: ${args.subcommand}\n运行 'ocean run --help' 查看详细用法。`)
  }
}
