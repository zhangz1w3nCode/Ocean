// ocean eval CLI 适配层：trace / candidate / batches / compare 四组子命令。
//
// 与其它域 CLI 相同的分工：这里只做参数解析、文件遍历与输出格式；
// 归一逻辑在 core/run-record.ts，落盘与幂等在 core/run-store.ts。
import * as fs from 'node:fs'
import * as path from 'node:path'
import { adaptLines, detectHarness, type TraceHarness } from '../../core/run-record'
import { buildAnchors, type AnchorKind, type TraceAnchor } from '../../core/run-anchor'
import { readAnchorVocabulary } from '../../core/run-anchor-config'
import { listCandidates, readCandidate, type Candidate } from '../../core/run-candidate'
import { extractTrace, type ExtractTraceResult } from '../../core/run-extract'
import { ModelSelectError } from '../../core/llm-model-select'
import { promoteCandidate, type PromoteResult } from '../../core/run-promote'
import { readExtractConfig } from '../../core/run-extract-config'
import {
  BATCH_ID_RE,
  batchAlreadyExistsMessage,
  batchNotFoundMessage,
  buildBatch,
  invalidBatchIdMessage,
  listBatches,
  readBatch,
  writeBatch,
  type BatchRecord,
} from '../../core/run-batch'
import {
  hasTraceAnchors,
  ingestTrace,
  listTraces,
  readEventsTolerant,
  readTraceAnchors,
  showTrace,
  writeTraceAnchors,
} from '../../core/run-store'
import {
  COMPARE_METRIC_ORDER,
  compareBatches,
  type BatchComparison,
  type CompareMetric,
} from '../../core/run-compare'
import {
  EvalTaskConflictError,
  EvalTaskValidationError,
  createEvalTask,
  evalTaskPublic,
  evalTaskSummary,
  listEvalTasks,
  readEvalTask,
  runEvalTask,
  searchEvalTasks,
  type EvalRunDryRunResult,
  type EvalRunResult,
} from '../../core/run-eval-task'
import {
  assetKey,
  isStrengthEventName,
  listStrength,
  normalizeActor,
  normalizeAssetCommit,
  normalizeEventId,
  parseAssetRef,
  recordStrength,
  showStrength,
  STRENGTH_EVENT_NAMES,
  type StrengthEventName,
} from '../../core/eval-strength'
import { ensureGitignore } from '../../core/review-git'
import {
  type CliArgs,
  out,
  printAction,
  printDataTable,
  printJson,
  rawOut,
  requirePositional,
  strFlag,
  switchFlag,
  UsageError,
} from './common'
import { table } from './ui'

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

function resolveHarness(lines: string[], choice: HarnessChoice, file: string): TraceHarness {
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
  const result = await ingestTrace(root, adapted.events, {
    source_file: file,
    damaged: adapted.damaged,
  })
  return {
    file,
    harness: resolved,
    trace_id: result.trace_id,
    added: result.added,
    skipped: result.skipped,
    total: result.total,
    damaged: adapted.damaged,
  }
}

function printIngestText(result: {
  file?: string
  harness: TraceHarness
  trace_id: string | null
  added: number
  skipped: number
  total: number
  damaged: number
}): void {
  const rows = [
    ['harness', result.harness],
    ['trace_id', result.trace_id ?? '(no events)'],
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
  if (!file) throw new UsageError('缺少参数 file：ocean eval trace ingest <file|-> [--harness codex|pi|auto] [--json]')
  const harness = harnessFlag(args)
  const result = await ingestText(root, file, readText(file), harness)
  if (args.flags.json) printJson(result)
  else printIngestText(result)
}

async function handleScan(root: string, args: CliArgs): Promise<void> {
  const dir = strFlag('dir', args)
  if (!dir) throw new UsageError('缺少参数 --dir <path>：ocean eval trace scan --dir <path> [--harness codex|pi|auto] [--since YYYY-MM-DD] [--json]')
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`scan 目录不存在或不是目录: ${dir}`)
  }
  const harness = harnessFlag(args)
  const since = parseSince(args)
  const results: Array<{
    file: string
    harness: TraceHarness
    trace_id: string | null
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
    ['FILE', 'HARNESS', 'TRACE_ID', 'ADDED', 'SKIPPED', 'TOTAL', 'DAMAGED'],
    results.map((item) => [
      item.file,
      item.harness,
      item.trace_id ?? '(no events)',
      String(item.added),
      String(item.skipped),
      String(item.total),
      String(item.damaged),
    ]),
  )
}

function handleList(root: string, args: CliArgs): void {
  const traces = listTraces(root)
  if (args.flags.json) {
    printJson(traces)
    return
  }
  if (traces.length === 0) {
    rawOut('（没有 trace 记录）')
    return
  }
  printDataTable(
    ['TRACE_ID', 'HARNESS', 'EVENTS', 'FIRST_TS', 'LAST_TS', 'PROJECT_ROOT'],
    traces.map((meta) => [
      meta.trace_id,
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
  const traceId = args.positional[0]
  if (!traceId) throw new UsageError('缺少参数 trace_id：ocean eval trace show <trace_id> [--json] [--limit N]')
  const limit = parseLimit(args)
  const result = showTrace(root, traceId, limit)
  if (!result) throw new Error(`trace 不存在: ${traceId}`)

  if (args.flags.json) {
    printJson(result)
    return
  }

  const meta = result.meta
  printDataTable(['Field', 'Value'], [
    ['trace_id', meta.trace_id],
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

interface AnchorTraceResult {
  trace_id: string
  written: boolean
  total: number
  counts: Record<AnchorKind, number>
  damaged_events: number | null
  anchors: TraceAnchor[]
}

function anchorCounts(anchors: TraceAnchor[]): Record<AnchorKind, number> {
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

/** 计算并（按需）覆盖写入一个 trace 的锚点；默认对已有 anchors.jsonl 幂等跳过。 */
function anchorOne(root: string, traceId: string, force: boolean): AnchorTraceResult {
  if (!force && hasTraceAnchors(root, traceId)) {
    const anchors = readTraceAnchors(root, traceId)
    return { trace_id: traceId, written: false, total: anchors.length, counts: anchorCounts(anchors), damaged_events: null, anchors }
  }
  const { events, damaged } = readEventsTolerant(root, traceId)
  const anchors = buildAnchors(traceId, events, readAnchorVocabulary(root))
  writeTraceAnchors(root, traceId, anchors)
  return { trace_id: traceId, written: true, total: anchors.length, counts: anchorCounts(anchors), damaged_events: damaged, anchors }
}

function requireTrace(root: string, traceId: string): void {
  if (!listTraces(root).some((meta) => meta.trace_id === traceId)) {
    throw new Error(`trace 不存在: ${traceId}`)
  }
}

function printAnchorTable(anchors: TraceAnchor[]): void {
  printDataTable(
    ['ANCHOR_ID', 'TRACE_ID', 'KIND', 'SEQ', 'EVIDENCE', 'RULE', 'CONFIDENCE', 'RECOVERED', 'DETAIL'],
    anchors.map((anchor) => [
      anchor.anchor_id,
      anchor.trace_id,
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

function printAnchorSummary(results: AnchorTraceResult[]): void {
  printDataTable(
    ['TRACE_ID', 'WRITTEN', 'TOOL_FAILURE', 'USER_CORRECTION', 'VERIFICATION', 'DECISION', 'TOTAL', 'DAMAGED'],
    results.map((result) => [
      result.trace_id,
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
      throw new UsageError('--all 不能再指定 trace_id：ocean eval trace anchor --all [--since YYYY-MM-DD] [--json] [--force]')
    }
    const sinceMs = since
    const traces = listTraces(root).filter((meta) => {
      if (sinceMs === undefined) return true
      const ts = Date.parse(meta.last_ts ?? meta.updated_at ?? '')
      return Number.isFinite(ts) && ts >= sinceMs
    })
    const results = traces.map((meta) => anchorOne(root, meta.trace_id, force))
    if (args.flags.json) {
      printJson(results.map(({ anchors, ...summary }) => summary))
      return
    }
    if (results.length === 0) {
      rawOut('（没有匹配的 trace 记录）')
      return
    }
    printAnchorSummary(results)
    return
  }

  const traceId = args.positional[0]
  if (!traceId) {
    throw new UsageError('缺少参数 trace_id：ocean eval trace anchor <trace_id> [--json] [--force]；或 ocean eval trace anchor --all [--since YYYY-MM-DD] [--json]')
  }
  requireTrace(root, traceId)
  const result = anchorOne(root, traceId, force)
  if (args.flags.json) {
    printJson(result)
    return
  }
  printAnchorSummary([result])
  rawOut('')
  printAnchorTable(result.anchors)
}

function handleAnchors(root: string, args: CliArgs): void {
  const traceId = args.positional[0]
  let anchors: TraceAnchor[]
  if (traceId) {
    requireTrace(root, traceId)
    if (!hasTraceAnchors(root, traceId)) {
      throw new Error(`trace ${traceId} 的锚点尚未计算，请先运行: ocean eval trace anchor ${traceId}`)
    }
    anchors = readTraceAnchors(root, traceId)
  } else {
    // 不带 trace_id：汇总所有已计算 trace 的锚点；canary 依赖这里的 --json 返回数组。
    anchors = listTraces(root).flatMap((meta) => hasTraceAnchors(root, meta.trace_id) ? readTraceAnchors(root, meta.trace_id) : [])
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

function printExtractSummary(result: ExtractTraceResult): void {
  const proposed = result.candidates.filter((candidate) => candidate.status === 'proposed').length
  const discarded = result.candidates.filter((candidate) => candidate.status === 'discarded').length
  const ephemeral = result.candidates.filter((candidate) => candidate.ephemeral === true).length
  printDataTable(['Field', 'Value'], [
    ['trace_id', result.trace_id],
    ['enabled', String(result.enabled)],
    ['dry_run', String(result.dry_run)],
    ['providerId', result.providerId || '(未配置)'],
    ['model', result.model || '(未配置)'],
    ['model.source', result.modelSource],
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

function printPayloadSummaries(result: ExtractTraceResult): void {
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

function printCandidateTable(candidates: Candidate[]): void {
  if (candidates.length === 0) {
    rawOut('（没有候选）')
    return
  }
  printDataTable(
    ['CANDIDATE_ID', 'TRACE_ID', 'ANCHOR_ID', 'TYPE', 'STATUS', 'EPHEMERAL', 'EVIDENCE_SEQ', 'CLAIM', 'REASON'],
    candidates.map((candidate) => [
      candidate.candidate_id,
      candidate.trace_id,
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
  const traceId = args.positional[0]
  if (!traceId) {
    throw new UsageError('缺少参数 trace_id：ocean eval trace extract <trace_id> [--anchor <anchor_id>] [--limit N] [--dry-run] [--json]')
  }
  const anchorId = strFlag('anchor', args)
  const limit = parseLimit(args)
  const dryRun = switchFlag('dry-run', args)
  const model = strFlag('model', args)
  const startedAt = new Date().toISOString()
  const startedMs = Date.now()
  let result: ExtractTraceResult
  try {
    result = await extractTrace(root, traceId, { anchorId, limit, dryRun, model })
  } catch (error) {
    // 模型选择失败属于用法错误（未知模型 / 歧义裸名 / 无 provider），CLI 统一走 exit 2。
    if (error instanceof ModelSelectError) throw new UsageError(error.message)
    throw error
  }
  const finishedAt = new Date().toISOString()
  const durationMs = Date.now() - startedMs

  // 只对真正执行了抽取（enabled 且非 dry-run）的批次落盘；dry-run/禁用不产生批次记录。
  let batchId: string | undefined
  if (result.enabled && !result.dry_run) {
    const config = readExtractConfig(root) as unknown as Record<string, unknown>
    const batch = buildBatch(result, config, { startedAt, finishedAt, durationMs })
    const outcome = writeBatch(root, batch)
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
    // 命中高优先级（--model / setting）时明确告知本次用什么、配置默认是什么，避免误判。
    if (result.modelSource !== 'default' && result.providerName !== '') {
      rawOut(`本次使用 ${result.providerName}/${result.model}（配置默认 ${result.providerDefaultModel}）`)
    }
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

function handleCandidateList(root: string, args: CliArgs): void {
  const traceId = strFlag('trace', args)
  const includeDiscarded = switchFlag('include-discarded', args)
  const includeEphemeral = switchFlag('include-ephemeral', args)
  const candidates = listCandidates(root, { traceId, includeDiscarded, includeEphemeral })
  if (args.flags.json) {
    printJson(candidates)
    return
  }
  printCandidateTable(candidates)
}

function handleCandidateShow(root: string, args: CliArgs): void {
  const id = args.positional[0]
  if (!id) throw new UsageError('缺少参数 candidate_id：ocean eval candidate show <candidate_id> [--json]')
  const candidate = readCandidate(root, id)
  if (!candidate) throw new Error(`候选不存在或无法解析: ${id}`)
  if (args.flags.json) {
    printJson(candidate)
    return
  }
  printDataTable(['Field', 'Value'], [
    ['candidate_id', candidate.candidate_id],
    ['trace_id', candidate.trace_id],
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

function printPromoteGates(result: PromoteResult): void {
  printDataTable(
    ['CHECK', 'OK', 'DETAIL'],
    result.gates.map((gate) => [gate.id, gate.ok ? 'true' : 'false', gate.detail]),
  )
}

function printPromoteDryRun(result: PromoteResult): void {
  rawOut('dry-run：不会写入任何文件')
  if (result.queuePath) rawOut(`将入队: ${result.queuePath}`)
  if (result.targetPath) rawOut(`资产最终路径（approve 后）: ${result.targetPath}`)
  rawOut('')
  printPromoteGates(result)
  if (result.frontmatter) {
    rawOut('')
    printDataTable(['FRONTMATTER', 'VALUE'], Object.entries(result.frontmatter).map(([key, value]) => [key, value]))
  }
  if (result.body) {
    rawOut('')
    rawOut('--- 正文 ---')
    rawOut(result.body)
  }
}

function printPromoteRejected(result: PromoteResult): void {
  printPromoteGates(result)
  rawOut('')
  if (result.blockedReferences && result.blockedReferences.length > 0) {
    printDataTable(
      ['BROKEN_REFERENCE', 'REASON'],
      result.blockedReferences.map((item) => [item.raw, item.reason]),
    )
    rawOut('')
  }
  rawOut(`拒绝: reason=${result.reason ?? 'unknown'}`)
  if (result.message) rawOut(result.message)
}

const PROMOTE_USAGE = 'ocean eval candidate promote <candidate_id> [--name <name>] [--actor human[:name]|agent:<id>] [--dry-run] [--json]'

function handleCandidatePromote(root: string, args: CliArgs): void {
  const id = requirePositional(args, 0, '<candidate_id>', PROMOTE_USAGE)
  const name = strFlag('name', args)
  const actor = strFlag('actor', args)
  const dryRun = switchFlag('dry-run', args)
  const json = args.flags.json === true

  const result = promoteCandidate(root, id, { name, actor, dryRun })

  // 非 proposed / promoted 的状态错误走用法错误（exit 2），并按需求说明当前状态。
  if (result.reason === 'invalid_status') throw new UsageError(result.message || '候选状态不允许 promote')

  if (json) {
    printJson(result)
    if (!result.success) process.exitCode = 1
    return
  }

  if (result.action === 'promoted' && result.success) {
    printAction('promoted', {
      candidate: result.candidate_id,
      asset: `${result.assetRef?.kind}/${result.assetRef?.name}`,
      queue: result.queuePath || '-',
      timestamp: result.timestamp || '-',
      actor: result.provenance?.actor ?? 'human',
    })
    rawOut('')
    printPromoteGates(result)
    return
  }
  if (result.action === 'dry_run' && result.success) {
    printPromoteDryRun(result)
    return
  }
  printPromoteRejected(result)
  process.exitCode = 1
}

function printBatchTable(batches: BatchRecord[]): void {
  if (batches.length === 0) {
    rawOut('（没有批次记录）')
    return
  }
  printDataTable(
    ['BATCH_ID', 'TRACE_ID', 'FINISHED_AT', 'DURATION_MS', 'CALLS', 'TOKENS(in/out/total)', 'PROPOSED', 'DISCARDED', 'SKIPPED'],
    batches.map((batch) => [
      batch.batch_id,
      batch.trace_id,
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
  const traceId = strFlag('trace', args)
  const limit = parseLimit(args)
  const batches = listBatches(root, { traceId, limit })
  if (args.flags.json) {
    printJson(batches)
    return
  }
  printBatchTable(batches)
}

function handleBatch(root: string, args: CliArgs): void {
  const id = args.positional[0]
  if (!id) throw new UsageError('缺少参数 batch_id：ocean eval batch <batch_id> [--json]')
  if (!BATCH_ID_RE.test(id)) throw new UsageError(invalidBatchIdMessage)
  const batch = readBatch(root, id)
  if (!batch) throw new Error(batchNotFoundMessage)
  if (args.flags.json) {
    printJson(batch)
    return
  }
  printDataTable(['Field', 'Value'], [
    ['batch_id', batch.batch_id],
    ['kind', batch.kind],
    ['trace_id', batch.trace_id],
    ['startedAt', batch.startedAt],
    ['finishedAt', batch.finishedAt],
    ['durationMs', String(batch.durationMs)],
    ['configHash', batch.configHash],
    ['model.providerId', batch.model.providerId],
    ['model.model', batch.model.model],
    ['model.source', batch.model.source ?? '(未记录)'],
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

const intFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

function formatInt(value: number): string {
  return intFormatter.format(Math.round(value))
}

function formatDecimal(value: number, digits: number): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value)
}

function withSign(value: number, text: string): string {
  if (value > 0) return `+${text}`
  if (value < 0) return `-${text}`
  return text
}

function formatMetricValue(metric: CompareMetric, value: number | null): string {
  if (value === null) return '—'
  switch (metric.unit) {
    case 'count':
    case 'tokens':
    case 'milliseconds':
      return formatInt(value)
    case 'tokensPerCandidate':
    case 'tokensPerCall':
      return formatDecimal(value, 1)
    case 'ratio':
      return `${formatDecimal(value * 100, 1)}%`
    case 'multiple':
      return `${formatDecimal(value, 2)}×`
  }
}

function formatMetricDiff(metric: CompareMetric, value: number | null): string {
  if (value === null) return '—'
  switch (metric.unit) {
    case 'count':
    case 'tokens':
    case 'milliseconds':
      return withSign(value, formatInt(Math.abs(value)))
    case 'tokensPerCandidate':
    case 'tokensPerCall':
      return withSign(value, formatDecimal(Math.abs(value), 1))
    case 'ratio':
      return withSign(value, `${formatDecimal(Math.abs(value) * 100, 1)} pp`)
    case 'multiple':
      return withSign(value, `${formatDecimal(Math.abs(value), 2)}×`)
  }
}

function formatChangeRate(value: number | null): string {
  if (value === null) return '—'
  return withSign(value, `${formatDecimal(Math.abs(value) * 100, 1)}%`)
}

function printComparability(comparison: BatchComparison): void {
  rawOut('一、可比性判定')
  const checks = [
    comparison.comparability.sameTrace,
    comparison.comparability.sameModelPrompt,
    comparison.comparability.sameConfigScale,
  ]
  checks.forEach((check, index) => {
    rawOut(`${index + 1}. ${check.label}：${check.detail}`)
  })
}

function printCompareTable(comparison: BatchComparison): void {
  const rows: string[][] = []
  const pushMetric = (metric: CompareMetric): void => {
    rows.push([
      metric.label,
      formatMetricValue(metric, metric.a),
      formatMetricValue(metric, metric.b),
      formatMetricDiff(metric, metric.diff),
      formatChangeRate(metric.changeRate),
    ])
  }

  for (const key of COMPARE_METRIC_ORDER) {
    pushMetric(comparison.metrics[key])
    if (key === 'discardedTotal') {
      for (const metric of comparison.discardedByReason) pushMetric(metric)
    }
  }

  rawOut('二、指标对比（A=左，B=右；差值=B-A，变化率=(B-A)/A）')
  rawOut(table(['指标', 'A', 'B', '差值', '变化率'], rows, {
    align: ['left', 'right', 'right', 'right', 'right'],
  }))
  rawOut('变化率显示 — 表示 A=0 或该项不可计算；产出率为比例，差值以百分点（pp）展示，变化率仍是相对 A 的百分比。')
  rawOut('输入放大 A/B 仅在各自 outputTokens>0 时给出，差值与变化率仅在三项可比性均为是时给出。')
}

function isBatchComparable(batch: BatchRecord): boolean {
  return Boolean(
    batch.model &&
    batch.anchors &&
    batch.results &&
    batch.totals &&
    batch.config &&
    typeof batch.config === 'object' &&
    Array.isArray(batch.results.discarded) &&
    typeof batch.configHash === 'string' &&
    typeof batch.durationMs === 'number' &&
    typeof batch.model.model === 'string' &&
    typeof batch.model.promptVersion === 'string' &&
    typeof batch.anchors.attempted === 'number' &&
    typeof batch.results.proposed === 'number' &&
    typeof batch.totals.calls === 'number' &&
    typeof batch.totals.inputTokens === 'number' &&
    typeof batch.totals.outputTokens === 'number' &&
    typeof batch.totals.totalTokens === 'number',
  )
}

function readBatchForCompare(root: string, id: string): BatchRecord {
  if (!BATCH_ID_RE.test(id)) throw new UsageError(`${invalidBatchIdMessage}: ${id}`)
  const batch = readBatch(root, id)
  if (!batch || !isBatchComparable(batch)) throw new Error(`${batchNotFoundMessage}: ${id}`)
  return batch
}

function handleCompare(root: string, args: CliArgs): void {
  const idA = args.positional[0]
  const idB = args.positional[1]
  if (!idA || !idB) {
    throw new UsageError('缺少参数 batch_a / batch_b：ocean eval compare <batch_a> <batch_b> [--json]')
  }
  const a = readBatchForCompare(root, idA)
  const b = readBatchForCompare(root, idB)
  const comparison = compareBatches(a, b)

  if (args.flags.json) {
    printJson(comparison)
    return
  }

  rawOut('ocean eval compare')
  rawOut(`A: ${comparison.a.batchId} | trace=${comparison.a.traceId} | model=${comparison.a.model} | prompt=${comparison.a.promptVersion} | configHash=${comparison.a.configHash} | attempted=${comparison.a.attempted}`)
  rawOut(`B: ${comparison.b.batchId} | trace=${comparison.b.traceId} | model=${comparison.b.model} | prompt=${comparison.b.promptVersion} | configHash=${comparison.b.configHash} | attempted=${comparison.b.attempted}`)
  const selfWarning = comparison.warnings.find((warning) => warning.code === 'self_compare')
  if (selfWarning) rawOut(`提示：${selfWarning.message}`)
  rawOut('')

  printComparability(comparison)
  rawOut('')
  printCompareTable(comparison)
  rawOut('')
  rawOut('三、提示')
  rawOut(comparison.disclaimer)
}

/** 组内二级子命令：ocean eval <group> <sub> ... 把 sub 从 positional 提到 subcommand。 */
function groupArgs(args: CliArgs): CliArgs {
  return { ...args, subcommand: args.positional[0] ?? '', positional: args.positional.slice(1) }
}

async function handleTrace(root: string, args: CliArgs): Promise<void> {
  const sub = groupArgs(args)
  switch (sub.subcommand) {
    case 'ingest':
      await handleIngest(root, sub)
      break
    case 'scan':
      await handleScan(root, sub)
      break
    case 'list':
      handleList(root, sub)
      break
    case 'show':
      handleShow(root, sub)
      break
    case 'anchor':
      handleAnchor(root, sub)
      break
    case 'anchors':
      handleAnchors(root, sub)
      break
    case 'extract':
      await handleExtract(root, sub)
      break
    default:
      throw new UsageError(`未知的 trace 子命令: ${sub.subcommand || '(缺少)'}\n可用：ingest | scan | list | show | anchor | anchors | extract\n运行 'ocean eval --help' 查看详细用法。`)
  }
}

function handleCandidateGroup(root: string, args: CliArgs): void {
  const sub = groupArgs(args)
  switch (sub.subcommand) {
    case 'list':
      handleCandidateList(root, sub)
      break
    case 'show':
      handleCandidateShow(root, sub)
      break
    case 'promote':
      handleCandidatePromote(root, sub)
      break
    default:
      throw new UsageError(`未知的 candidate 子命令: ${sub.subcommand || '(缺少)'}\n可用：list | show | promote\n运行 'ocean eval --help' 查看详细用法。`)
  }
}

// ---------------------------------------------------------------------------
// tasks：评测定义（PR9）
// ---------------------------------------------------------------------------

const EVAL_TASKS_USAGE = 'ocean eval create <name> --from-trace <id> [--from-trace <id>]... [--window N] [--limit N] [--model <provider>/<model>] [--json]'

function parseNonNegativeInt(value: string, label: string): number {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) throw new UsageError(`${label} 需要非负整数（如 --window 3）`)
  return Number(trimmed)
}

function evalTaskTableHeaders(): string[] {
  return ['NAME', 'TRACES', 'UPDATED_AT']
}

function handleEvalTaskCreate(root: string, args: CliArgs): void {
  const name = requirePositional(args, 0, '<name>', EVAL_TASKS_USAGE)
  const rawTraces = args.flagsMulti?.['from-trace'] ?? []
  if (rawTraces.some((value) => value === '')) {
    throw new UsageError('--from-trace 缺少值：ocean eval create <name> --from-trace <trace_id>')
  }
  if (rawTraces.length === 0) {
    throw new UsageError('至少需要一个 --from-trace <trace_id>')
  }
  const windowRaw = strFlag('window', args)
  const windowValue = windowRaw === undefined ? undefined : parseNonNegativeInt(windowRaw, '--window')
  const limit = parseLimit(args)
  const model = strFlag('model', args)
  // 写定义前先确保 .ocean/.gitignore 放行 eval/tasks；自定义规则只警告不改
  const gitignore = ensureGitignore(root)
  if (gitignore.custom && !gitignore.hasEvalTasksWhitelist) {
    process.stderr.write('警告: .ocean/.gitignore 含自定义规则，未自动升级，请手动加入 !eval/tasks/**\n')
  } else if (gitignore.error) {
    process.stderr.write(`警告: ${gitignore.error}\n`)
  }
  let task
  try {
    task = createEvalTask(root, name, { traces: rawTraces, window: windowValue, limit, model })
  } catch (error: any) {
    if (error instanceof EvalTaskConflictError || error instanceof EvalTaskValidationError) {
      throw new UsageError(error.message)
    }
    throw error
  }
  if (args.flags.json) {
    printJson(evalTaskPublic(task))
    return
  }
  printDataTable(['Field', 'Value'], [
    ['name', task.name],
    ['traces', task.traces.join(', ')],
    ['author', task.author],
    ['path', path.join('.ocean', 'eval', 'tasks', `${task.name}.md`)],
  ])
}

function handleEvalTaskList(root: string, args: CliArgs): void {
  const tasks = listEvalTasks(root)
  if (args.flags.json) {
    printJson(tasks.map(evalTaskSummary))
    return
  }
  printDataTable(
    evalTaskTableHeaders(),
    tasks.map((task) => [task.name, String(task.traces.length), task.updatedAt]),
  )
}

function readEvalTaskForCli(root: string, name: string) {
  try {
    return readEvalTask(root, name)
  } catch (error: any) {
    if (error instanceof EvalTaskValidationError) throw new Error(error.message)
    throw error
  }
}

function handleEvalTaskShow(root: string, args: CliArgs): void {
  const name = requirePositional(args, 0, '<name>', 'ocean eval show <name> [--json]')
  const task = readEvalTaskForCli(root, name)
  if (!task) throw new Error(`评测定义不存在: ${name}`)
  if (args.flags.json) {
    printJson(evalTaskPublic(task))
    return
  }
  // show 原样输出文件：frontmatter 与正文都不做二次排版。
  rawOut(task.raw.endsWith('\n') ? task.raw.slice(0, -1) : task.raw)
}

function handleEvalTaskSearch(root: string, args: CliArgs): void {
  const keyword = requirePositional(args, 0, '<keyword>', 'ocean eval search <keyword> [--json]')
  const matched = searchEvalTasks(root, keyword)
  if (args.flags.json) {
    printJson(matched.map(evalTaskPublic))
    return
  }
  printDataTable(
    evalTaskTableHeaders(),
    matched.map((task) => [task.name, String(task.traces.length), task.updatedAt]),
  )
}

function printEvalRunSkipped(skipped: { trace_id: string; reason: string }[]): void {
  if (skipped.length === 0) return
  rawOut('')
  rawOut('skipped:')
  printDataTable(['TRACE_ID', 'REASON'], skipped.map((item) => [item.trace_id, item.reason]))
}

function printEvalTaskDryRun(result: EvalRunDryRunResult): void {
  rawOut(`eval: ${result.eval}`)
  rawOut(`taskHash: ${result.taskHash}`)
  rawOut('dry-run：只展示计划，不调用模型、不写候选与批次')
  printDataTable(
    ['TRACE_ID', 'ANCHORS', 'TOTAL_ANCHORS', 'MODEL', 'MODEL_SOURCE'],
    result.planned.map((item) => [
      item.trace_id,
      String(item.anchors),
      String(item.totalAnchors),
      item.model || '(未配置)',
      item.modelSource,
    ]),
  )
  printEvalRunSkipped(result.skipped)
}

function printEvalRunResult(result: EvalRunResult): void {
  rawOut(`eval: ${result.eval}`)
  rawOut(`taskHash: ${result.taskHash}`)
  if (result.batches.length === 0) {
    rawOut('（没有生成批次）')
  } else {
    printDataTable(
      ['TRACE_ID', 'BATCH_ID', 'PROPOSED', 'DISCARDED', 'TOKENS'],
      result.batches.map((batch) => [
        batch.trace_id,
        batch.batch_id,
        String(batch.proposed),
        String(batch.discarded),
        String(batch.tokens),
      ]),
    )
  }
  printEvalRunSkipped(result.skipped)
}

async function handleEvalTaskRun(root: string, args: CliArgs): Promise<void> {
  const name = requirePositional(args, 0, '<name>', 'ocean eval run <name> [--dry-run] [--limit N] [--json]')
  const dryRun = switchFlag('dry-run', args)
  const limit = parseLimit(args)
  let result: EvalRunResult | EvalRunDryRunResult
  try {
    result = await runEvalTask(root, name, { dryRun, limit })
  } catch (error: any) {
    if (error instanceof ModelSelectError) throw new UsageError(error.message)
    if (error instanceof EvalTaskValidationError) throw new Error(error.message)
    throw error
  }
  const dryRunResult = 'dryRun' in result
  if (args.flags.json) {
    printJson(result)
  } else if (dryRunResult) {
    printEvalTaskDryRun(result as EvalRunDryRunResult)
  } else {
    printEvalRunResult(result as EvalRunResult)
  }
  if (!dryRunResult && (result as EvalRunResult).batches.length === 0 && result.skipped.length > 0) {
    process.exitCode = 1
  }
}

export async function handleEval(root: string, args: CliArgs): Promise<void> {
  switch (args.subcommand) {
    case 'trace':
      await handleTrace(root, args)
      break
    case 'candidate':
      handleCandidateGroup(root, args)
      break
    case 'batches':
      handleBatches(root, args)
      break
    case 'batch':
      handleBatch(root, args)
      break
    case 'compare':
      handleCompare(root, args)
      break
    case 'create':
      handleEvalTaskCreate(root, args)
      break
    case 'list':
      handleEvalTaskList(root, args)
      break
    case 'show':
      handleEvalTaskShow(root, args)
      break
    case 'search':
      handleEvalTaskSearch(root, args)
      break
    case 'run':
      await handleEvalTaskRun(root, args)
      break
    case 'strength':
      handleEvalStrength(root, args)
      break
    default:
      throw new UsageError(`未知的 eval 子命令: ${args.subcommand || '(缺少)'}\n可用：trace | candidate | batches | batch | compare | create | list | show | search | run | strength\n运行 'ocean eval --help' 查看详细用法。`)
  }
}

// ── ocean eval strength：资产后验强度账本（record / list / show） ──────────────
// 业务规则（分值、id 幂等、list_full、retired 建议）全部在 core/eval-strength.ts；
// 这一层只做参数解析与输出格式，保证与 #155 语义一致。
function parseStrengthRef(value: string, usage: string): { kind: ReturnType<typeof parseAssetRef>['kind']; name: string } {
  try {
    return parseAssetRef(value)
  } catch (e: any) {
    throw new UsageError(`${e?.message ?? String(e)}\n用法: ${usage}`)
  }
}

function printWarnings(warnings: string[]): void {
  for (const warning of warnings) process.stderr.write(`警告: ${warning}\n`)
}

function strengthEventArg(args: CliArgs): StrengthEventName {
  const value = strFlag('event', args)
  if (!value) {
    throw new UsageError(`缺少 --event（${STRENGTH_EVENT_NAMES.join(' | ')}）`)
  }
  if (!isStrengthEventName(value)) {
    throw new UsageError(`--event 只接受 ${STRENGTH_EVENT_NAMES.join(' | ')}，收到: ${value}`)
  }
  return value
}

export function evalStrengthHelp(): string {
  return `ocean eval strength — 资产后验强度账本（append-only 文件日志）

账本: .ocean/eval/strength.jsonl
配置: .ocean/setting/eval.json（不存在时使用内置默认值）

子命令:
  record <kind>/<name> --event <create|agree|edit|disagree> [flags...]
  list [--json]
  show <kind>/<name> [--json]

record flag:
  --event <name>              必填：create(+2) | agree(+1) | edit(+1) | disagree(-1)
  --commit <sha>              该资产对应的 7-40 位十六进制提交（可选，缺省为空串）
  --actor human|agent:<id>    记录人（可选，缺省 human）
  --note <text>               备注（可选）
  --id <id>                   事件 id（可选；重复 id 不重复计分）
  --json                      JSON 格式输出

分值规则:
  create +2、agree +1、edit +1、disagree -1；
  活跃条目数达到配置 strength.maxEntries 时（list_full），agree / disagree 使用
  strength.listFullPenalty（默认 -3）。

退役建议:
  score <= retireThreshold（默认 0）时状态为 retired；只输出建议，不删除或修改任何资产文件。

通用 flag:
  --json                       JSON 格式输出
  --root <path>                覆盖项目根目录`
}

function handleEvalStrength(root: string, args: CliArgs): void {
  const cmd = args.positional[0]
  const json = args.flags.json === true
  switch (cmd) {
    case 'record': {
      const usage = 'ocean eval strength record <kind>/<name> --event <create|agree|edit|disagree>'
      const refText = requirePositional(args, 1, 'kind/name', usage)
      const asset = parseStrengthRef(refText, usage)
      const event = strengthEventArg(args)
      let actor: string
      let assetCommit: string
      let id: string
      try {
        actor = normalizeActor(strFlag('actor', args))
        assetCommit = normalizeAssetCommit(strFlag('commit', args))
        id = normalizeEventId(strFlag('id', args))
      } catch (e: any) {
        throw new UsageError(e?.message ?? String(e))
      }
      const note = strFlag('note', args) ?? ''
      const result = recordStrength(root, { asset, event, actor, assetCommit, note, id })
      printWarnings(result.warnings)
      if (json) {
        printJson({
          recorded: result.recorded,
          duplicate: result.duplicate,
          event: result.event,
          asset: result.asset,
          warnings: result.warnings,
        })
        break
      }
      const action = result.duplicate ? '已存在（未重复计分）' : `已记录 ${result.event.event}`
      printDataTable(
        ['状态', '资产', '事件 id', 'delta', '分值', '事件数', 'status'],
        [[action, assetKey(result.asset), result.event.id, String(result.event.delta), String(result.asset.score), String(result.asset.eventCount), result.asset.status]],
      )
      if (result.asset.status === 'retired') {
        rawOut(`退役建议: status=retired（score=${result.asset.score} <= 阈值）；仅建议，未修改资产文件`)
      }
      break
    }
    case 'list': {
      const result = listStrength(root)
      printWarnings(result.warnings)
      if (json) {
        printJson(result.assets)
        break
      }
      printDataTable(
        ['类型', '资产', '分值', '事件数', 'status', '最近事件'],
        result.assets.map((item) => [item.kind, item.name, String(item.score), String(item.eventCount), item.status, item.lastTs || '-']),
      )
      break
    }
    case 'show': {
      const usage = 'ocean eval strength show <kind>/<name>'
      const refText = requirePositional(args, 1, 'kind/name', usage)
      const asset = parseStrengthRef(refText, usage)
      const result = showStrength(root, asset)
      printWarnings(result.warnings)
      if (json) {
        printJson({ asset: result.asset, events: result.events, warnings: result.warnings })
        break
      }
      printDataTable(
        ['资产', '分值', '事件数', 'status', '最近事件'],
        [[assetKey(result.asset), String(result.asset.score), String(result.asset.eventCount), result.asset.status, result.asset.lastTs || '-']],
      )
      if (result.asset.status === 'retired') {
        rawOut(`退役建议: status=retired（score=${result.asset.score} <= 阈值）；仅建议，未修改资产文件`)
      }
      if (result.events.length === 0) {
        rawOut('（该资产暂无强度事件）')
        break
      }
      rawOut('')
      printDataTable(
        ['时间', '事件', 'delta', 'actor', 'commit', '备注', '事件 id'],
        result.events.map((event) => [
          event.ts,
          event.event,
          String(event.delta),
          event.actor,
          event.assetCommit || '-',
          event.note || '-',
          event.id,
        ]),
      )
      break
    }
    default:
      if (!cmd) {
        out(evalStrengthHelp())
        return
      }
      throw new UsageError(`未知的 eval strength 子命令: ${cmd}\n运行 'ocean eval strength --help' 查看详细用法。`)
  }
}
