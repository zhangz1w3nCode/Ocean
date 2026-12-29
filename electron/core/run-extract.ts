// Run 事实抽取（自我进化链路第 3 步：anchor → candidate）。
//
// 设计要点（schema 前置、LLM 只填事实、类型由规则算）：
// - 模型只输出 claim / scope / evidence_quote / flags / confidence，绝不输出结论类型。
// - 类型由 decideCandidateType 按固定顺序判定；再按类型校验必填字段，缺一降级 undetermined。
// - evidence_quote 必须是锚点窗口内某条事件 content 的逐字子串；否则整条 candidate 作废
//   （status=discarded + discardReason），这条硬校验不放宽。
// - 每条候选单独落盘到 .ocean/candidates/<candidate_id>.json；不写数据库、不碰其它资产。
// - 模型传输完全复用 llm_review.ts 的 resolveLlmProvider + requestChatCompletion
//   （provider 解析、OpenAI/Anthropic 分支、超时、用量归一），本模块不实现 HTTP 客户端。
import * as fs from 'node:fs'
import type { LlmChatUsage } from './llm_review'
import {
  LLM_REVIEW_DEFAULT_TIMEOUT_MS,
  LlmReviewUnavailableError,
  requestChatCompletion,
  resolveLlmProvider,
  type ResolvedProvider,
} from './llm_review'
import type { RunAnchor } from './run-anchor'
import {
  candidateId,
  writeCandidate,
  type CandidateFlags,
  type CandidateType,
  type RunCandidate,
} from './run-candidate'
import { readExtractConfig, type ExtractConfig } from './run-extract-config'
import { sha256, type RunEvent } from './run-record'
import { metaPath, readEventsTolerant, readRunAnchors } from './run-store'

/** CLI 层可识别的抽取错误（配置/前置条件问题，不是模型响应问题）。 */
export class ExtractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExtractError'
  }
}

/** 模型响应不是合法 JSON 或字段结构非法；调用方落盘 discarded 而不是中断整批。 */
export class ExtractJsonError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExtractJsonError'
  }
}

// ---------------------------------------------------------------------------
// Prompt 与 payload
// ---------------------------------------------------------------------------

const EXTRACT_INSTRUCTIONS = `你是自我进化链路的事实抽取器。下面给你一个锚点（失败、纠正、验证或决策）以及它前后若干条 run 事件。请只从窗口内提取事实，不要推断窗口里不存在的结论。

只输出一个 JSON 对象，不要 markdown 代码块，不要解释，不要输出 type 字段。`

const EXTRACT_SCHEMA_DIRECTIVE = `JSON 字段必须齐全：
{
  "claim": "一句话事实（从窗口归纳，不得编造）",
  "scope": "适用范围的描述（项目/模块/路径/命令/环境）；无法判断时输出空字符串",
  "evidence_quote": "逐字复制窗口内某一条事件 content 的连续子串；不得改写、不得跨事件拼接",
  "flags": {
    "imperative": false,
    "has_reproduction": false,
    "has_steps": false,
    "has_tool_list": false,
    "has_io_contract": false,
    "is_task_state": false,
    "is_role_definition": false
  },
  "confidence": 0.0
}

flags 判定口径：
- imperative: 窗口里出现明确的命令式规则或要求（必须/禁止/always/never 等）
- has_reproduction: 包含可复现问题所需的环境、输入或步骤
- has_steps: 包含可执行的步骤序列
- has_tool_list: 包含需要或使用的工具/命令清单
- has_io_contract: 描述节点或接口的输入输出契约
- is_task_state: 描述任务当前状态或进度
- is_role_definition: 描述角色或职责定义
confidence 为 0 到 1 的数字。`

/** promptVersion 只由模板与输出格式约束决定；改模板必须换版本。 */
export const EXTRACT_PROMPT_VERSION = sha256(`${EXTRACT_INSTRUCTIONS}\n${EXTRACT_SCHEMA_DIRECTIVE}`).slice(0, 12)

/** 单条事件进 prompt 的内容上限；截断只影响输入，不影响 evidence 校验（校验用原文）。 */
export const EXTRACT_EVENT_CONTENT_LIMIT = 8000

export interface ExtractWindowEvent {
  seq: number
  ts: string
  role: string | null
  kind: string
  tool: string | null
  status: string
  content: string
  contentTruncated: boolean
}

export interface ExtractPayload {
  anchor: RunAnchor
  windowStart: number
  windowEnd: number
  events: ExtractWindowEvent[]
}

/** dry-run 输出的 payload 摘要：足够排查，不含完整 prompt 正文。 */
export interface ExtractPayloadSummary {
  anchor_id: string
  kind: string
  startSeq: number
  endSeq: number
  windowStart: number
  windowEnd: number
  eventSeqs: number[]
  truncatedSeqs: number[]
  promptChars: number
  maxTokens: number
  temperature: number
}

export function buildExtractPayload(
  anchor: RunAnchor,
  events: readonly RunEvent[],
  config: Pick<ExtractConfig, 'windowBefore' | 'windowAfter'>,
): ExtractPayload {
  const windowStart = anchor.startSeq - config.windowBefore
  const windowEnd = anchor.endSeq + config.windowAfter
  const selected = events
    .filter((event) => event.seq >= windowStart && event.seq <= windowEnd)
    .sort((a, b) => a.seq - b.seq)
  return {
    anchor,
    windowStart,
    windowEnd,
    events: selected.map((event) => {
      const raw = typeof event.content === 'string' ? event.content : ''
      const truncated = raw.length > EXTRACT_EVENT_CONTENT_LIMIT
      return {
        seq: event.seq,
        ts: event.ts,
        role: event.role,
        kind: event.kind,
        tool: event.tool,
        status: event.status,
        content: truncated ? raw.slice(0, EXTRACT_EVENT_CONTENT_LIMIT) : raw,
        contentTruncated: truncated,
      }
    }),
  }
}

function renderAnchor(anchor: RunAnchor): string {
  const lines = [
    '## 锚点',
    `anchor_id: ${anchor.anchor_id}`,
    `kind: ${anchor.kind}`,
    `range: ${anchor.startSeq}..${anchor.endSeq}`,
    `evidenceSeqs: ${anchor.evidenceSeqs.join(',')}`,
    `ruleId: ${anchor.ruleId}`,
    `detail: ${anchor.detail}`,
  ]
  if (anchor.recovered) lines.push('recovered: true')
  return lines.join('\n')
}

function renderEvents(payload: ExtractPayload): string {
  const blocks = payload.events.map((event) => {
    const meta = [
      `seq ${event.seq}`,
      event.ts,
      `role=${event.role ?? '-'}`,
      `kind=${event.kind}`,
      `tool=${event.tool ?? '-'}`,
      `status=${event.status}`,
    ].join(' | ')
    const truncated = event.contentTruncated ? ' | truncated=true' : ''
    return `### ${meta}${truncated}\n${event.content}`
  })
  return ['## 窗口事件', ...blocks].join('\n\n')
}

export function renderExtractPrompt(payload: ExtractPayload): string {
  return [EXTRACT_INSTRUCTIONS, EXTRACT_SCHEMA_DIRECTIVE, renderAnchor(payload.anchor), renderEvents(payload)].join('\n\n')
}

export function summarizePayload(
  payload: ExtractPayload,
  prompt: string,
  config: Pick<ExtractConfig, 'maxTokens' | 'temperature'>,
): ExtractPayloadSummary {
  return {
    anchor_id: payload.anchor.anchor_id,
    kind: payload.anchor.kind,
    startSeq: payload.anchor.startSeq,
    endSeq: payload.anchor.endSeq,
    windowStart: payload.windowStart,
    windowEnd: payload.windowEnd,
    eventSeqs: payload.events.map((event) => event.seq),
    truncatedSeqs: payload.events.filter((event) => event.contentTruncated).map((event) => event.seq),
    promptChars: prompt.length,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
  }
}

// ---------------------------------------------------------------------------
// 模型客户端（可注入；单测禁止真实网络）
// ---------------------------------------------------------------------------

export interface ExtractModelRequest {
  runId: string
  anchorId: string
  providerId: string
  model: string
  promptVersion: string
  temperature: number
  maxTokens: number
  timeoutMs: number
  prompt: string
}

export interface ExtractModelResponse {
  content: string
  usage?: LlmChatUsage | null
}

export interface ExtractModelClient {
  complete(request: ExtractModelRequest): Promise<ExtractModelResponse>
}

/** 生产客户端：完全复用 llm_review 的传输层。 */
export function createLlmExtractClient(provider: ResolvedProvider): ExtractModelClient {
  return {
    async complete(request) {
      const response = await requestChatCompletion(provider, {
        prompt: request.prompt,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        timeoutMs: request.timeoutMs,
        includeTimeoutHint: false,
        includeEmptyHint: false,
      })
      return { content: response.content, usage: response.usage }
    },
  }
}

// ---------------------------------------------------------------------------
// 解析与类型规则
// ---------------------------------------------------------------------------

export interface ExtractFacts {
  claim: string
  scope: string
  evidence_quote: string
  flags: CandidateFlags
  confidence: number
}

function emptyFlags(): CandidateFlags {
  return {
    imperative: false,
    has_reproduction: false,
    has_steps: false,
    has_tool_list: false,
    has_io_contract: false,
    is_task_state: false,
    is_role_definition: false,
  }
}

export function emptyExtractFacts(): ExtractFacts {
  return { claim: '', scope: '', evidence_quote: '', flags: emptyFlags(), confidence: 0 }
}

function stripCodeFence(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
}

/** 严格解析模型输出；容忍 markdown 代码块与前后附带文字，但最终必须是 JSON 对象。 */
export function parseExtractFacts(raw: string): ExtractFacts {
  const text = stripCodeFence(String(raw ?? ''))
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch (first) {
    // 退化：截取第一个 { 到最后一个 }，应对「说明文字 + JSON + 说明文字」
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) {
      throw new ExtractJsonError(`invalid json: ${(first as Error).message}`)
    }
    try {
      parsed = JSON.parse(text.slice(start, end + 1))
    } catch (second) {
      throw new ExtractJsonError(`invalid json: ${(second as Error).message}`)
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ExtractJsonError('invalid schema: 顶层必须是 JSON 对象')
  }
  if (typeof parsed.claim !== 'string' || parsed.claim.trim() === '') {
    throw new ExtractJsonError('invalid schema: claim 必须是非空字符串')
  }
  const rawFlags = parsed.flags && typeof parsed.flags === 'object' && !Array.isArray(parsed.flags)
    ? parsed.flags as Record<string, unknown>
    : {}
  const flags = emptyFlags()
  for (const key of Object.keys(flags) as (keyof CandidateFlags)[]) {
    flags[key] = rawFlags[key] === true
  }
  const confidence = typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
    ? Math.min(1, Math.max(0, parsed.confidence))
    : 0
  return {
    claim: parsed.claim.trim(),
    scope: typeof parsed.scope === 'string' ? parsed.scope.trim() : '',
    evidence_quote: typeof parsed.evidence_quote === 'string' ? parsed.evidence_quote : '',
    flags,
    confidence,
  }
}

/** 固定顺序；模型不参与。 */
export function decideCandidateType(flags: CandidateFlags): CandidateType {
  if (flags.imperative) return 'rule'
  if (flags.has_reproduction) return 'knowledge'
  if (flags.has_steps) return flags.has_tool_list ? 'skill' : 'resource'
  if (flags.has_io_contract) return 'node'
  if (flags.is_task_state) return 'memory'
  return 'undetermined'
}

export interface TypeDecision {
  type: CandidateType
  downgradedFrom?: CandidateType
  downgradeReason?: string
}

function downgrade(from: CandidateType, reason: string): TypeDecision {
  return { type: 'undetermined', downgradedFrom: from, downgradeReason: reason }
}

/**
 * 类型 + 必填字段校验。
 * - rule 需要反例证据：引用的事件必须落在锚点 evidenceSeqs 内，且锚点本身是 tool_failure /
 *   user_correction（这两类锚才是「反例」）。
 * - knowledge 需要非空 scope（evidence_quote 已由硬校验保证命中窗口）。
 * - skill 需要 has_steps + has_tool_list，node 需要 has_io_contract：由类型判定顺序天然满足，
 *   这里仍显式检查，方便将来放宽 decideCandidateType 时不丢约束。
 */
export function resolveCandidateType(
  facts: ExtractFacts,
  evidenceSeq: number | null,
  anchor: RunAnchor,
): TypeDecision {
  const base = decideCandidateType(facts.flags)
  if (base === 'undetermined') return { type: 'undetermined' }
  if (base === 'knowledge') {
    if (facts.scope.trim() === '') return downgrade(base, 'missing_scope')
    if (evidenceSeq === null) return downgrade(base, 'missing_evidence')
  }
  if (base === 'rule') {
    const counterexampleAnchor = anchor.kind === 'tool_failure' || anchor.kind === 'user_correction'
    const cited = evidenceSeq !== null && anchor.evidenceSeqs.includes(evidenceSeq)
    if (!counterexampleAnchor || !cited) return downgrade(base, 'missing_counterexample_evidence')
  }
  if (base === 'skill') {
    if (!facts.flags.has_steps) return downgrade(base, 'missing_has_steps')
    if (!facts.flags.has_tool_list) return downgrade(base, 'missing_has_tool_list')
  }
  if (base === 'node' && !facts.flags.has_io_contract) return downgrade(base, 'missing_has_io_contract')
  if (base === 'memory' && !facts.flags.is_task_state) return downgrade(base, 'missing_is_task_state')
  return { type: base }
}

/**
 * 证据指针硬校验：必须在窗口事件的原始 content 里逐字命中（区分大小写）。
 * 优先在锚点 evidenceSeqs 里找，其次按 seq 升序找窗口其余事件。
 */
export function findEvidenceSeq(anchor: RunAnchor, events: readonly RunEvent[], quote: string): number | null {
  if (typeof quote !== 'string' || quote === '') return null
  const bySeq = new Map<number, RunEvent>()
  for (const event of events) bySeq.set(event.seq, event)
  const ordered: number[] = []
  const seen = new Set<number>()
  for (const seq of anchor.evidenceSeqs) {
    if (!seen.has(seq)) { seen.add(seq); ordered.push(seq) }
  }
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (!seen.has(event.seq)) { seen.add(event.seq); ordered.push(event.seq) }
  }
  for (const seq of ordered) {
    const event = bySeq.get(seq)
    if (!event) continue
    const content = typeof event.content === 'string' ? event.content : ''
    if (content.includes(quote)) return seq
  }
  return null
}

// ---------------------------------------------------------------------------
// 抽取执行
// ---------------------------------------------------------------------------

export interface ExtractRunOptions {
  anchorId?: string
  limit?: number
  dryRun?: boolean
  /** 注入的模型客户端；不传则按 .ocean/llm-config.json 创建真实客户端。 */
  client?: ExtractModelClient
}

export interface ExtractRunError {
  anchor_id: string
  message: string
}

export interface ExtractUsageSummary {
  callsWithUsage: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export interface ExtractRunResult {
  run_id: string
  enabled: boolean
  dry_run: boolean
  providerId: string
  model: string
  promptVersion: string
  temperature: number
  maxTokens: number
  window: { before: number; after: number }
  maxCandidatesPerRun: number
  totalAnchors: number
  selectedAnchors: number
  calls: number
  payloads: ExtractPayloadSummary[]
  candidates: RunCandidate[]
  errors: ExtractRunError[]
  usage: ExtractUsageSummary
}

function emptyUsage(): ExtractUsageSummary {
  return { callsWithUsage: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 }
}

function buildCandidate(
  runId: string,
  anchor: RunAnchor,
  facts: ExtractFacts,
  evidenceSeq: number | null,
  decision: TypeDecision,
  model: ExtractModelRequest,
  status: 'proposed' | 'discarded',
  discardReason?: string,
): RunCandidate {
  const candidate: RunCandidate = {
    candidate_id: candidateId(runId, anchor.anchor_id, EXTRACT_PROMPT_VERSION),
    run_id: runId,
    anchor_id: anchor.anchor_id,
    type: decision.type,
    claim: facts.claim,
    scope: facts.scope,
    evidence: { seq: evidenceSeq, quote: facts.evidence_quote },
    model: {
      providerId: model.providerId,
      model: model.model,
      promptVersion: EXTRACT_PROMPT_VERSION,
      temperature: model.temperature,
    },
    status,
    flags: facts.flags,
    confidence: facts.confidence,
  }
  if (discardReason) candidate.discardReason = discardReason
  if (decision.downgradedFrom) {
    candidate.typeDowngradedFrom = decision.downgradedFrom
    candidate.typeDowngradeReason = decision.downgradeReason
  }
  return candidate
}

function selectAnchors(
  anchors: RunAnchor[],
  config: ExtractConfig,
  options: ExtractRunOptions,
): RunAnchor[] {
  let pool = [...anchors].sort((a, b) =>
    a.startSeq - b.startSeq
    || a.endSeq - b.endSeq
    || a.anchor_id.localeCompare(b.anchor_id))
  if (options.anchorId !== undefined) {
    pool = pool.filter((anchor) => anchor.anchor_id === options.anchorId)
    if (pool.length === 0) throw new ExtractError(`锚点不存在: ${options.anchorId}`)
  }
  const limit = options.limit === undefined ? config.maxCandidatesPerRun : Math.min(options.limit, config.maxCandidatesPerRun)
  return pool.slice(0, Math.max(0, limit))
}

/**
 * 抽取一个 run 的锚点。dryRun 只构建 payload 摘要，不创建客户端、不发网络请求、不写候选。
 * 模型错误（超时/HTTP/非 JSON）按锚点隔离：写一条 discarded candidate 并记入 errors，
 * 不影响其它锚点。
 */
export async function extractRun(
  root: string,
  runId: string,
  options: ExtractRunOptions = {},
): Promise<ExtractRunResult> {
  const config = readExtractConfig(root)
  const dryRun = options.dryRun === true
  const result: ExtractRunResult = {
    run_id: runId,
    enabled: config.enabled,
    dry_run: dryRun,
    providerId: config.providerId,
    model: config.model,
    promptVersion: EXTRACT_PROMPT_VERSION,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    window: { before: config.windowBefore, after: config.windowAfter },
    maxCandidatesPerRun: config.maxCandidatesPerRun,
    totalAnchors: 0,
    selectedAnchors: 0,
    calls: 0,
    payloads: [],
    candidates: [],
    errors: [],
    usage: emptyUsage(),
  }
  if (!config.enabled) return result

  if (!fs.existsSync(metaPath(root, runId))) {
    throw new ExtractError(`run 不存在: ${runId}`)
  }
  const anchors = readRunAnchors(root, runId)
  if (anchors.length === 0) {
    throw new ExtractError(`run ${runId} 还没有锚点：请先运行 ocean run anchor ${runId}`)
  }
  result.totalAnchors = anchors.length
  const selected = selectAnchors(anchors, config, options)
  result.selectedAnchors = selected.length
  const { events } = readEventsTolerant(root, runId)

  let provider: ResolvedProvider | null = null
  let client = options.client
  if (!dryRun) {
    if (!client) {
      provider = resolveLlmProvider(root, config.providerId, config.model)
      if (!provider) {
        throw new ExtractError('未找到可用的 LLM provider：请检查 .ocean/llm-config.json，或在 .ocean/setting/extract.json 指定 providerId/model')
      }
      client = createLlmExtractClient(provider)
    }
    result.providerId = provider?.id || config.providerId
    result.model = provider?.model || config.model
  } else {
    // dry-run 不强制要求 llm-config，但能解析时显示真实 provider/model，便于排查
    provider = resolveLlmProvider(root, config.providerId, config.model)
    result.providerId = provider?.id || config.providerId
    result.model = provider?.model || config.model
  }

  for (const anchor of selected) {
    const payload = buildExtractPayload(anchor, events, config)
    // 证据校验只看窗口内事件（用未截断原文），防止模型引用窗口外内容。
    const windowEvents = events.filter((event) => event.seq >= payload.windowStart && event.seq <= payload.windowEnd)
    const prompt = renderExtractPrompt(payload)
    result.payloads.push(summarizePayload(payload, prompt, config))
    if (dryRun) continue

    const request: ExtractModelRequest = {
      runId,
      anchorId: anchor.anchor_id,
      providerId: result.providerId,
      model: result.model,
      promptVersion: EXTRACT_PROMPT_VERSION,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
      timeoutMs: LLM_REVIEW_DEFAULT_TIMEOUT_MS,
      prompt,
    }
    result.calls++

    let response: ExtractModelResponse
    try {
      response = await client!.complete(request)
    } catch (error: any) {
      const message = error instanceof LlmReviewUnavailableError || error instanceof Error
        ? error.message
        : String(error)
      const candidate = buildCandidate(
        runId, anchor, emptyExtractFacts(), null, { type: 'undetermined' }, request,
        'discarded', `model_error: ${message}`,
      )
      writeCandidate(root, candidate)
      result.candidates.push(candidate)
      result.errors.push({ anchor_id: anchor.anchor_id, message })
      continue
    }

    if (response.usage) {
      result.usage.callsWithUsage++
      result.usage.inputTokens += response.usage.inputTokens ?? 0
      result.usage.outputTokens += response.usage.outputTokens ?? 0
      result.usage.totalTokens += response.usage.totalTokens ?? 0
    }

    let facts: ExtractFacts
    try {
      facts = parseExtractFacts(response.content)
    } catch (error: any) {
      const reason = error instanceof ExtractJsonError ? error.message : `invalid json: ${error?.message ?? String(error)}`
      const candidate = buildCandidate(
        runId, anchor, emptyExtractFacts(), null, { type: 'undetermined' }, request,
        'discarded', reason,
      )
      writeCandidate(root, candidate)
      result.candidates.push(candidate)
      continue
    }

    const evidenceSeq = findEvidenceSeq(anchor, windowEvents, facts.evidence_quote)
    if (evidenceSeq === null) {
      const candidate = buildCandidate(
        runId, anchor, facts, null, { type: decideCandidateType(facts.flags) }, request,
        'discarded', 'evidence_quote_not_in_window',
      )
      writeCandidate(root, candidate)
      result.candidates.push(candidate)
      continue
    }

    const decision = resolveCandidateType(facts, evidenceSeq, anchor)
    const candidate = buildCandidate(runId, anchor, facts, evidenceSeq, decision, request, 'proposed')
    writeCandidate(root, candidate)
    result.candidates.push(candidate)
  }

  return result
}
