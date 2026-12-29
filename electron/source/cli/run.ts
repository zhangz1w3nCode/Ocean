// ocean run CLI 适配层：ingest / scan / list / show。
//
// 与其它域 CLI 相同的分工：这里只做参数解析、文件遍历与输出格式；
// 归一逻辑在 core/run-record.ts，落盘与幂等在 core/run-store.ts。
import * as fs from 'node:fs'
import * as path from 'node:path'
import { adaptLines, detectHarness, type RunHarness } from '../../core/run-record'
import { buildAnchors, type AnchorKind, type RunAnchor } from '../../core/run-anchor'
import { readAnchorVocabulary } from '../../core/run-anchor-config'
import { listCandidates, readCandidate, type RunCandidate } from '../../core/run-candidate'
import { extractRun, type ExtractRunResult } from '../../core/run-extract'
import { readExtractConfig } from '../../core/run-extract-config'
import {
  BATCH_ID_RE,
  batchAlreadyExistsMessage,
  batchNotFoundMessage,
  buildRunBatch,
  invalidBatchIdMessage,
  listRunBatches,
  readRunBatch,
  writeRunBatch,
  type RunBatch,
} from '../../core/run-batch'
import {
  hasRunAnchors,
  ingestRun,
  listRuns,
  readEventsTolerant,
  readRunAnchors,
  showRun,
  writeRunAnchors,
} from '../../core/run-store'
import {
  type CliArgs,
  printDataTable,
  printJson,
  rawOut,
  strFlag,
  switchFlag,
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


// ---------------------------------------------------------------------------
// anchor / anchors：打锚与查询
// ---------------------------------------------------------------------------

const ANCHOR_COUNT_KEYS: AnchorKind[] = ['tool_failure', 'user_correction', 'verification', 'decision']

interface AnchorRunResult {
  run_id: string
  written: boolean
  total: number
  counts: Record<AnchorKind, number>
  damaged_events: number | null
  anchors: RunAnchor[]
}

function anchorCounts(anchors: RunAnchor[]): Record<AnchorKind, number> {
  const counts: Record<AnchorKind, number> = {
    tool_failure: 0,
    user_correction: 0,
    verification: 0,
    decision: 0,
  }
  for (const anchor of anchors) {
    if (ANCHOR_COUNT_KEYS.includes(anchor.kind as AnchorKind)) counts[anchor.kind as AnchorKind]++
  }
  return counts
}

/** 计算并（按需）覆盖写入一个 run 的锚点；默认对已有 anchors.jsonl 幂等跳过。 */
function anchorOne(root: string, runId: string, force: boolean): AnchorRunResult {
  if (!force && hasRunAnchors(root, runId)) {
    const anchors = readRunAnchors(root, runId)
    return { run_id: runId, written: false, total: anchors.length, counts: anchorCounts(anchors), damaged_events: null, anchors }
  }
  const { events, damaged } = readEventsTolerant(root, runId)
  const anchors = buildAnchors(runId, events, readAnchorVocabulary(root))
  writeRunAnchors(root, runId, anchors)
  return { run_id: runId, written: true, total: anchors.length, counts: anchorCounts(anchors), damaged_events: damaged, anchors }
}

function requireRun(root: string, runId: string): void {
  if (!listRuns(root).some((meta) => meta.run_id === runId)) {
    throw new Error(`run 不存在: ${runId}`)
  }
}

function printAnchorTable(anchors: RunAnchor[]): void {
  printDataTable(
    ['ANCHOR_ID', 'RUN_ID', 'KIND', 'SEQ', 'EVIDENCE', 'RULE', 'CONFIDENCE', 'RECOVERED', 'DETAIL'],
    anchors.map((anchor) => [
      anchor.anchor_id,
      anchor.run_id,
      anchor.kind,
      anchor.startSeq === anchor.endSeq ? String(anchor.startSeq) : `${anchor.startSeq}..${anchor.endSeq}`,
      anchor.evidenceSeqs.join(','),
      anchor.ruleId,
      anchor.confidence,
      anchor.recovered ? 'true' : '',
      preview(anchor.detail),
    ]),
  )
}

function printAnchorSummary(results: AnchorRunResult[]): void {
  printDataTable(
    ['RUN_ID', 'WRITTEN', 'TOOL_FAILURE', 'USER_CORRECTION', 'VERIFICATION', 'DECISION', 'TOTAL', 'DAMAGED'],
    results.map((result) => [
      result.run_id,
      result.written ? 'true' : 'false',
      String(result.counts.tool_failure),
      String(result.counts.user_correction),
      String(result.counts.verification),
      String(result.counts.decision),
      String(result.total),
      result.damaged_events == null ? '' : String(result.damaged_events),
    ]),
  )
}

function handleAnchor(root: string, args: CliArgs): void {
  const all = switchFlag('all', args)
  const force = switchFlag('force', args)
  const since = parseSince(args)

  if (all) {
    if (args.positional[0]) {
      throw new UsageError('--all 不能再指定 run_id：ocean run anchor --all [--since YYYY-MM-DD] [--json] [--force]')
    }
    const sinceMs = since
    const runs = listRuns(root).filter((meta) => {
      if (sinceMs === undefined) return true
      const ts = Date.parse(meta.last_ts ?? meta.updated_at ?? '')
      return Number.isFinite(ts) && ts >= sinceMs
    })
    const results = runs.map((meta) => anchorOne(root, meta.run_id, force))
    if (args.flags.json) {
      printJson(results.map(({ anchors, ...summary }) => summary))
      return
    }
    if (results.length === 0) {
      rawOut('（没有匹配的 run 记录）')
      return
    }
    printAnchorSummary(results)
    return
  }

  const runId = args.positional[0]
  if (!runId) {
    throw new UsageError('缺少参数 run_id：ocean run anchor <run_id> [--json] [--force]；或 ocean run anchor --all [--since YYYY-MM-DD] [--json]')
  }
  requireRun(root, runId)
  const result = anchorOne(root, runId, force)
  if (args.flags.json) {
    printJson(result)
    return
  }
  printAnchorSummary([result])
  rawOut('')
  printAnchorTable(result.anchors)
}

function handleAnchors(root: string, args: CliArgs): void {
  const runId = args.positional[0]
  let anchors: RunAnchor[]
  if (runId) {
    requireRun(root, runId)
    if (!hasRunAnchors(root, runId)) {
      throw new Error(`run ${runId} 的锚点尚未计算，请先运行: ocean run anchor ${runId}`)
    }
    anchors = readRunAnchors(root, runId)
  } else {
    // 不带 run_id：汇总所有已计算 run 的锚点；canary 依赖这里的 --json 返回数组。
    anchors = listRuns(root).flatMap((meta) => hasRunAnchors(root, meta.run_id) ? readRunAnchors(root, meta.run_id) : [])
  }
  if (args.flags.json) {
    printJson(anchors)
    return
  }
  printAnchorTable(anchors)
}

// ---------------------------------------------------------------------------
// extract / candidates / candidate：anchor → candidate 事实抽取
// ---------------------------------------------------------------------------

function printExtractSummary(result: ExtractRunResult): void {
  const proposed = result.candidates.filter((candidate) => candidate.status === 'proposed').length
  const discarded = result.candidates.filter((candidate) => candidate.status === 'discarded').length
  const ephemeral = result.candidates.filter((candidate) => candidate.ephemeral === true).length
  printDataTable(['Field', 'Value'], [
    ['run_id', result.run_id],
    ['enabled', String(result.enabled)],
    ['dry_run', String(result.dry_run)],
    ['providerId', result.providerId || '(未配置)'],
    ['model', result.model || '(未配置)'],
    ['promptVersion', result.promptVersion],
    ['temperature', String(result.temperature)],
    ['window', `${result.window.before} before / ${result.window.after} after`],
    ['anchors', `${result.selectedAnchors} / ${result.totalAnchors} selected`],
    ['calls', String(result.calls)],
    ['proposed', String(proposed)],
    ['discarded', String(discarded)],
    ['ephemeral', String(ephemeral)],
    ['errors', String(result.errors.length)],
    ['tokens', result.usage.callsWithUsage === 0
      ? '(接口未返回用量)'
      : `in=${result.usage.inputTokens} out=${result.usage.outputTokens} total=${result.usage.totalTokens}`],
  ])
}

function printPayloadSummaries(result: ExtractRunResult): void {
  rawOut('')
  printDataTable(
    ['ANCHOR_ID', 'KIND', 'RANGE', 'WINDOW', 'EVENTS', 'PROMPT_CHARS', 'MODEL', 'MAX_TOKENS'],
    result.payloads.map((payload) => [
      payload.anchor_id,
      payload.kind,
      `${payload.startSeq}..${payload.endSeq}`,
      `${payload.windowStart}..${payload.windowEnd}`,
      payload.eventSeqs.join(','),
      String(payload.promptChars),
      result.model || '(未配置)',
      String(payload.maxTokens),
    ]),
  )
}

function printCandidateTable(candidates: RunCandidate[]): void {
  if (candidates.length === 0) {
    rawOut('（没有候选）')
    return
  }
  printDataTable(
    ['CANDIDATE_ID', 'RUN_ID', 'ANCHOR_ID', 'TYPE', 'STATUS', 'EPHEMERAL', 'EVIDENCE_SEQ', 'CLAIM', 'REASON'],
    candidates.map((candidate) => [
      candidate.candidate_id,
      candidate.run_id,
      candidate.anchor_id,
      candidate.type,
      candidate.status,
      candidate.ephemeral === true ? 'true' : '',
      candidate.evidence?.seq == null ? '' : String(candidate.evidence.seq),
      preview(candidate.claim || ''),
      preview(candidate.discardReason ?? candidate.lowConfidenceReason ?? ''),
    ]),
  )
}

async function handleExtract(root: string, args: CliArgs): Promise<void> {
  const runId = args.positional[0]
  if (!runId) {
    throw new UsageError('缺少参数 run_id：ocean run extract <run_id> [--anchor <anchor_id>] [--limit N] [--dry-run] [--json]')
  }
  const anchorId = strFlag('anchor', args)
  const limit = parseLimit(args)
  const dryRun = switchFlag('dry-run', args)
  const startedAt = new Date().toISOString()
  const startedMs = Date.now()
  const result = await extractRun(root, runId, { anchorId, limit, dryRun })
  const finishedAt = new Date().toISOString()
  const durationMs = Date.now() - startedMs

  // 只对真正执行了抽取（enabled 且非 dry-run）的批次落盘；dry-run/禁用不产生批次记录。
  let batchId: string | undefined
  if (result.enabled && !result.dry_run) {
    const config = readExtractConfig(root) as unknown as Record<string, unknown>
    const batch = buildRunBatch(result, config, { startedAt, finishedAt, durationMs })
    const outcome = writeRunBatch(root, batch)
    batchId = batch.batch_id
    if (!outcome.written) {
      process.stderr.write(`[extract] ${batchAlreadyExistsMessage}: ${batch.batch_id}\n`)
    }
  }

  if (args.flags.json) {
    printJson(batchId ? { ...result, batch_id: batchId } : result)
  } else if (!result.enabled) {
    rawOut('（抽取已在 .ocean/setting/extract.json 中禁用：enabled=false）')
  } else {
    printExtractSummary(result)
    if (result.dry_run) printPayloadSummaries(result)
    else {
      rawOut('')
      printCandidateTable(result.candidates)
      for (const error of result.errors) {
        process.stderr.write(`[extract] ${error.anchor_id}: ${error.message}\n`)
      }
      if (batchId) {
        rawOut('')
        rawOut(`batch: ${batchId}`)
      }
    }
  }
  if (result.errors.length > 0) {
    process.stderr.write(`[extract] ${result.errors.length} 个锚点抽取失败（已按 discarded 落盘），成功部分已保留\n`)
    process.exitCode = 1
  }
}

function handleCandidates(root: string, args: CliArgs): void {
  const runId = strFlag('run', args)
  const includeDiscarded = switchFlag('include-discarded', args)
  const includeEphemeral = switchFlag('include-ephemeral', args)
  const candidates = listCandidates(root, { runId, includeDiscarded, includeEphemeral })
  if (args.flags.json) {
    printJson(candidates)
    return
  }
  printCandidateTable(candidates)
}

function handleCandidate(root: string, args: CliArgs): void {
  const id = args.positional[0]
  if (!id) throw new UsageError('缺少参数 candidate_id：ocean run candidate <candidate_id> [--json]')
  const candidate = readCandidate(root, id)
  if (!candidate) throw new Error(`候选不存在或无法解析: ${id}`)
  if (args.flags.json) {
    printJson(candidate)
    return
  }
  printDataTable(['Field', 'Value'], [
    ['candidate_id', candidate.candidate_id],
    ['run_id', candidate.run_id],
    ['anchor_id', candidate.anchor_id],
    ['type', candidate.type],
    ['status', candidate.status],
    ['ephemeral', candidate.ephemeral === true ? 'true' : 'false'],
    ['claim', candidate.claim],
    ['scope', candidate.scope],
    ['evidence.seq', candidate.evidence?.seq == null ? '' : String(candidate.evidence.seq)],
    ['evidence.quote', candidate.evidence?.quote ?? ''],
    ['model.providerId', candidate.model?.providerId ?? ''],
    ['model.model', candidate.model?.model ?? ''],
    ['model.promptVersion', candidate.model?.promptVersion ?? ''],
    ['model.temperature', candidate.model?.temperature == null ? '' : String(candidate.model.temperature)],
    ['confidence', candidate.confidence == null ? '' : String(candidate.confidence)],
    ['discardReason', candidate.discardReason ?? ''],
    ['lowConfidenceReason', candidate.lowConfidenceReason ?? ''],
    ['flagAdjustments', candidate.flagAdjustments && candidate.flagAdjustments.length ? JSON.stringify(candidate.flagAdjustments) : ''],
    ['typeDowngradedFrom', candidate.typeDowngradedFrom ?? ''],
    ['typeDowngradeReason', candidate.typeDowngradeReason ?? ''],
  ])
}

function printBatchTable(batches: RunBatch[]): void {
  if (batches.length === 0) {
    rawOut('（没有批次记录）')
    return
  }
  printDataTable(
    ['BATCH_ID', 'RUN_ID', 'FINISHED_AT', 'DURATION_MS', 'CALLS', 'TOKENS(in/out/total)', 'PROPOSED', 'DISCARDED', 'SKIPPED'],
    batches.map((batch) => [
      batch.batch_id,
      batch.run_id,
      batch.finishedAt,
      String(batch.durationMs),
      String(batch.totals.calls),
      `${batch.totals.inputTokens}/${batch.totals.outputTokens}/${batch.totals.totalTokens}`,
      String(batch.results.proposed),
      String(batch.results.discarded.length),
      String(batch.anchors.skipped.length),
    ]),
  )
}

function handleBatches(root: string, args: CliArgs): void {
  const runId = strFlag('run', args)
  const limit = parseLimit(args)
  const batches = listRunBatches(root, { runId, limit })
  if (args.flags.json) {
    printJson(batches)
    return
  }
  printBatchTable(batches)
}

function handleBatch(root: string, args: CliArgs): void {
  const id = args.positional[0]
  if (!id) throw new UsageError('缺少参数 batch_id：ocean run batch <batch_id> [--json]')
  if (!BATCH_ID_RE.test(id)) throw new UsageError(invalidBatchIdMessage)
  const batch = readRunBatch(root, id)
  if (!batch) throw new Error(batchNotFoundMessage)
  if (args.flags.json) {
    printJson(batch)
    return
  }
  printDataTable(['Field', 'Value'], [
    ['batch_id', batch.batch_id],
    ['kind', batch.kind],
    ['run_id', batch.run_id],
    ['startedAt', batch.startedAt],
    ['finishedAt', batch.finishedAt],
    ['durationMs', String(batch.durationMs)],
    ['configHash', batch.configHash],
    ['model.providerId', batch.model.providerId],
    ['model.model', batch.model.model],
    ['model.promptVersion', batch.model.promptVersion],
    ['anchors.considered', String(batch.anchors.considered)],
    ['anchors.attempted', String(batch.anchors.attempted)],
    ['anchors.skipped', String(batch.anchors.skipped.length)],
    ['results.proposed', String(batch.results.proposed)],
    ['results.discarded', String(batch.results.discarded.length)],
    ['results.ephemeral', String(batch.results.ephemeral)],
    ['totals.calls', String(batch.totals.calls)],
    ['totals.inputTokens', String(batch.totals.inputTokens)],
    ['totals.outputTokens', String(batch.totals.outputTokens)],
    ['totals.totalTokens', String(batch.totals.totalTokens)],
    ['config', JSON.stringify(batch.config)],
  ])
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
    case 'anchor':
      handleAnchor(root, args)
      break
    case 'anchors':
      handleAnchors(root, args)
      break
    case 'extract':
      await handleExtract(root, args)
      break
    case 'candidates':
      handleCandidates(root, args)
      break
    case 'candidate':
      handleCandidate(root, args)
      break
    case 'batches':
      handleBatches(root, args)
      break
    case 'batch':
      handleBatch(root, args)
      break
    default:
      throw new UsageError(`未知的 run 子命令: ${args.subcommand}\n运行 'ocean run --help' 查看详细用法。`)
  }
}
