// 抽取批次账本（自我进化链路：extract 每次执行的调用/结果/用量快照）。
//
// 目录：<project>/.ocean/eval/batches/<batch_id>.json（与任务约定的数据布局一致；
// CLI 入口挂在 `ocean eval batches` / `ocean eval batch` 下。
// 设计约束：
// - append-only：同 batch_id 已存在时绝不覆盖；用 tmp + 硬链接独占创建，天然抗并发。
// - 读取全部容错：坏文件/半截文件跳过，单个损坏不影响批次列表。
// - config 用泛型快照：直接记录 readExtractConfig(root) 的整个返回对象，
//   基座没有预算字段时就只记现有字段；上游新增字段后自动进入快照，无需改这里。
// - calls 只由 extract 真实发生的模型调用产生；预算 skip 的锚点不会出现在 calls 里。
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { sha256 } from './run-record'
import type { ExtractTraceResult } from './run-extract'

export const BATCH_KIND = 'extract' as const

/** batch_id 只允许 batch- 前缀 + 字母/数字/._-，防止路径穿越。 */
export const BATCH_ID_RE = /^batch-[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/

// 会进入 i18n 主错误字典的中文文案（变量名带 message，extract-electron-error-strings 归到 ipc-error）。
// CLI 适配层 import 后包成 UsageError 或 stderr 告警，文案因此落在被扫描的 electron/core 而不是被排除的 CLI 目录。
export const invalidBatchIdMessage = '非法的 batch_id（要求以 batch- 开头，且只含字母、数字、. _ -）'
export const batchNotFoundMessage = '批次记录不存在或无法解析'
export const batchAlreadyExistsMessage = '批次记录已存在；append-only 不覆盖'

export type BatchConfig = Record<string, unknown>

export interface BatchCall {
  anchor_id: string
  inputTokens: number
  outputTokens: number
  durationMs: number
}

export interface BatchSkippedAnchor {
  anchor_id: string
  reason: string
}

export interface BatchDiscarded {
  candidate_id: string
  reason: string
}

export interface BatchModel {
  providerId: string
  model: string
  promptVersion: string
  /** 模型来源：cli | task | setting | default；旧批次可能没有该字段。 */
  source?: ExtractTraceResult['modelSource']
}

export interface BatchAnchors {
  considered: number
  attempted: number
  skipped: BatchSkippedAnchor[]
}

export interface BatchResults {
  proposed: number
  discarded: BatchDiscarded[]
  ephemeral: number
}

export interface BatchTotals {
  calls: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export interface BatchRecord {
  batch_id: string
  kind: typeof BATCH_KIND
  trace_id: string
  /** 评测定义名；仅 `ocean eval run` 产出的批次带该字段。 */
  eval?: string
  /** 评测定义 frontmatter 的 sha256 前 12 位；仅 `ocean eval run` 产出的批次带该字段。 */
  taskHash?: string
  startedAt: string
  finishedAt: string
  durationMs: number
  config: BatchConfig
  configHash: string
  model: BatchModel
  anchors: BatchAnchors
  calls: BatchCall[]
  results: BatchResults
  totals: BatchTotals
}

export interface BatchTiming {
  startedAt: string
  finishedAt: string
  durationMs: number
}

/** 递归排序对象键后再序列化：同配置在任何键顺序下都得到同一个字符串，configHash 因此稳定。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

/** config 的 sha256 前 12 位（键排序后计算）。 */
export function configHash(config: unknown): string {
  return sha256(stableStringify(config)).slice(0, 12)
}

/** 由 trace_id + startedAt + configHash 决定 batch_id：同一输入同一毫秒重跑会撞 id，正好触发 append-only 保护。 */
export function makeBatchId(traceId: string, startedAt: string, hash: string): string {
  return `batch-${sha256(JSON.stringify([traceId, startedAt, hash])).slice(0, 16)}`
}

export function batchesDir(root: string): string {
  return path.join(root, '.ocean', 'eval', 'batches')
}

export function batchPath(root: string, id: string): string {
  if (!BATCH_ID_RE.test(id)) throw new Error(invalidBatchIdMessage)
  return path.join(batchesDir(root), `${id}.json`)
}

/** 只在 extract 结果里带 skipReason 时记录；reason 原样透传，不硬编码具体预算原因。 */
function collectSkipped(result: ExtractTraceResult): BatchSkippedAnchor[] {
  const skipped: BatchSkippedAnchor[] = []
  for (const payload of result.payloads ?? []) {
    // 兼容上游（#159 输入预算）在 payload 摘要上附加的 skipReason；基座没有该字段时天然为空。
    const candidate = payload as unknown as { anchor_id?: unknown; skipReason?: unknown }
    if (typeof candidate.skipReason === 'string' && candidate.skipReason.length > 0) {
      skipped.push({ anchor_id: String(candidate.anchor_id ?? ''), reason: candidate.skipReason })
    }
  }
  return skipped
}

function collectCalls(result: ExtractTraceResult): BatchCall[] {
  // callDetails 只在实际调用模型的分支里累加；skip 的锚点在调用前就被 continue 掉，不会进入这里。
  const details = result.callDetails ?? []
  return details.map((call) => ({
    anchor_id: call.anchor_id,
    inputTokens: call.inputTokens,
    outputTokens: call.outputTokens,
    durationMs: call.durationMs,
  }))
}

/** 从一次 extract 结果构造批次记录。config 由调用方传入 readExtractConfig(root) 的完整返回值。 */
export function buildBatch(
  result: ExtractTraceResult,
  config: BatchConfig,
  timing: BatchTiming,
): BatchRecord {
  const hash = configHash(config)
  const calls = collectCalls(result)
  const skipped = collectSkipped(result)
  const proposed = result.candidates.filter((candidate) => candidate.status === 'proposed').length
  const ephemeral = result.candidates.filter((candidate) => candidate.ephemeral === true).length
  const discarded: BatchDiscarded[] = result.candidates
    .filter((candidate) => candidate.status === 'discarded')
    .map((candidate) => ({
      candidate_id: candidate.candidate_id,
      reason: candidate.discardReason ?? candidate.lowConfidenceReason ?? 'discarded',
    }))
  return {
    batch_id: makeBatchId(result.trace_id, timing.startedAt, hash),
    kind: BATCH_KIND,
    trace_id: result.trace_id,
    startedAt: timing.startedAt,
    finishedAt: timing.finishedAt,
    durationMs: timing.durationMs,
    config,
    configHash: hash,
    model: {
      providerId: result.providerId,
      model: result.model,
      promptVersion: result.promptVersion,
      source: result.modelSource,
    },
    anchors: {
      // considered = 本次批次实际纳入考虑（--limit/maxCandidatesPerRun 截断后）的锚点数；
      // 非 dry-run 时满足 considered = attempted + skipped。
      considered: result.selectedAnchors,
      attempted: calls.length,
      skipped,
    },
    calls,
    results: { proposed, discarded, ephemeral },
    totals: {
      calls: calls.length,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      totalTokens: result.usage.totalTokens,
    },
  }
}

export interface WriteBatchResult {
  written: boolean
  path: string
  reason?: 'exists'
}

/** tmp + 硬链接独占落盘：目标已存在时 linkSync 抛 EEXIST，绝不覆盖。 */
function appendOnlyWrite(file: string, content: string): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  try {
    const fd = fs.openSync(tmp, 'w')
    try {
      fs.writeFileSync(fd, content, 'utf-8')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.linkSync(tmp, file)
    return true
  } catch (error: any) {
    if (error?.code === 'EEXIST') return false
    throw error
  } finally {
    try { fs.rmSync(tmp, { force: true }) } catch {}
  }
}

/** append-only 写入一条批次；已存在同 id 返回 written=false，不覆盖、不抛错。 */
export function writeBatch(root: string, batch: BatchRecord): WriteBatchResult {
  const file = batchPath(root, batch.batch_id)
  const content = JSON.stringify(batch, null, 2) + '\n'
  const written = appendOnlyWrite(file, content)
  return written ? { written: true, path: file } : { written: false, path: file, reason: 'exists' }
}

function parseBatchFile(file: string): BatchRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (typeof parsed.batch_id !== 'string' || typeof parsed.trace_id !== 'string') return null
    return parsed as BatchRecord
  } catch {
    return null
  }
}

export function readBatch(root: string, id: string): BatchRecord | null {
  let file: string
  try {
    file = batchPath(root, id)
  } catch {
    return null
  }
  return parseBatchFile(file)
}

export interface ListBatchesOptions {
  traceId?: string
  limit?: number
}

/** 列出批次；坏文件跳过，按 finishedAt 倒序（同刻按 batch_id 倒序稳定排列）。 */
export function listBatches(root: string, options: ListBatchesOptions = {}): BatchRecord[] {
  const dir = batchesDir(root)
  if (!fs.existsSync(dir)) return []
  const batches: BatchRecord[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    if (!entry.name.endsWith('.json')) continue
    const id = entry.name.slice(0, -'.json'.length)
    if (!BATCH_ID_RE.test(id)) continue
    const batch = parseBatchFile(path.join(dir, entry.name))
    if (!batch) continue
    if (options.traceId !== undefined && batch.trace_id !== options.traceId) continue
    batches.push(batch)
  }
  batches.sort((a, b) => {
    const byFinished = String(b.finishedAt ?? '').localeCompare(String(a.finishedAt ?? ''))
    return byFinished !== 0 ? byFinished : String(b.batch_id ?? '').localeCompare(String(a.batch_id ?? ''))
  })
  return options.limit === undefined ? batches : batches.slice(0, Math.max(0, options.limit))
}
