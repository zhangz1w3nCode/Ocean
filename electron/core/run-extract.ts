// Run 事实抽取（自我进化链路第 3 步：anchor → candidate）。
//
// 设计要点（schema 前置、LLM 只填事实、类型由规则算）：
// - 模型只输出 claim / scope / evidence_quote / flags / confidence，绝不输出结论类型。
// - 类型由 decideCandidateType 按固定顺序判定；再按类型校验必填字段，缺一降级 undetermined。
// - 代码侧另有一致性守卫（不依赖 prompt）：六个类型 flag 全真/全假按低置信 undetermined；
//   claim 无祈使词却 imperative=true 时降为 false 并记 flagAdjustments。
// - evidence_quote 必须是模型实际看到的文本（截断后、且未被窗口预算丢弃的某条事件 content）
//   的逐字子串；否则整条 candidate 作废（status=discarded + discardReason），这条硬校验不放宽。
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
import type { AnchorKind, RunAnchor } from './run-anchor'
import {
  candidateId,
  writeCandidate,
  type CandidateFlags,
  type CandidateType,
  type FlagAdjustment,
  type RunCandidate,
} from './run-candidate'
import { DEFAULT_EXTRACT_CONFIG, readExtractConfig, type ExtractConfig } from './run-extract-config'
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

注意：flags 判断的是「你输出的这条 claim 本身是不是某种形态」，不是「窗口里是否出现过某种内容」。窗口里出现过命令、步骤或工具，并不代表 claim 就是规则/步骤/工具清单。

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

flags 判定口径（判断的是「你输出的这条 claim 本身是不是 X 的形态」，不是「窗口里是否出现过 X」）：
- imperative：仅当 claim 本身是祈使句/规则句（含有 必须/禁止/务必/不得/严禁/应当/always/never 等）时为 true；claim 只是在描述某次失败、某条命令或某个事实时一律 false。
- has_reproduction：仅当 claim 本身包含复现所需的环境、命令或输入时为 true；只说“X 失败了”而没有复现要素时 false。
- has_steps：仅当 claim 本身是一个有序步骤序列时为 true；窗口里发生过多个事件不等于 claim 有步骤。
- has_tool_list：仅当 claim 本身需要或列出工具/命令清单时为 true。
- has_io_contract：仅当 claim 本身声明了输入与输出（契约）时为 true。
- is_task_state：仅当 claim 本身描述某次任务的状态或进度时为 true。
- is_role_definition：仅当 claim 本身定义角色或职责时为 true。
一致性要求：六个类型 flag（imperative/has_reproduction/has_steps/has_tool_list/has_io_contract/is_task_state）不应全部为 true，也不应全部为 false；出现这种情况说明你把「窗口里出现过」误当成「claim 是」，请逐项按 claim 重判。多数单点描述的 claim 只有 1 个 flag 为 true。
confidence 为 0 到 1 的数字。`

const EXTRACT_FEW_SHOT = `## 判例（few-shot）：每条都判断 claim 本身，不判断窗口里出现什么

### 判例 1（rule）
窗口：
seq 1 | role=user | 内容：这个仓库构建老是失败
seq 2 | role=assistant | 内容：构建前必须先确认 package.json 位于仓库根目录，禁止在子目录直接构建
seq 3 | kind=tool_result | status=failed | 内容：ENOENT: no such file or directory, open 'package.json'
正确输出：
{"claim":"构建前必须先确认 package.json 位于仓库根目录，禁止在子目录直接构建","scope":"仓库根目录","evidence_quote":"构建前必须先确认 package.json 位于仓库根目录，禁止在子目录直接构建","flags":{"imperative":true,"has_reproduction":false,"has_steps":false,"has_tool_list":false,"has_io_contract":false,"is_task_state":false,"is_role_definition":false},"confidence":0.9}

### 判例 2（knowledge；窗口里有命令，但结论不是规则）
窗口：
seq 1 | kind=tool_call | tool=exec_command | 内容：rg 'a==b' README.md
seq 2 | kind=tool_result | status=failed | 内容：zsh:1: == not found
seq 3 | role=assistant | 内容：未加引号的 == 被 zsh 当成语法了
正确输出：
{"claim":"在 zsh 下把 == 作为未加引号的命令行参数会报 zsh:1: == not found，加引号后不再报错","scope":"zsh + exec_command","evidence_quote":"zsh:1: == not found","flags":{"imperative":false,"has_reproduction":true,"has_steps":false,"has_tool_list":false,"has_io_contract":false,"is_task_state":false,"is_role_definition":false},"confidence":0.85}

### 判例 3（skill）
窗口：
seq 1 | role=user | 内容：怎么在本地验证服务起来了
seq 2 | role=assistant | 内容：先看端口占用，再启动 dev server，最后 curl /health 确认返回 200
正确输出：
{"claim":"本地服务健康检查步骤：先查端口占用，再启动 dev server，最后 curl /health 确认返回 200","scope":"本地开发环境","evidence_quote":"先看端口占用，再启动 dev server，最后 curl /health 确认返回 200","flags":{"imperative":false,"has_reproduction":false,"has_steps":true,"has_tool_list":true,"has_io_contract":false,"is_task_state":false,"is_role_definition":false},"confidence":0.8}

### 判例 4（resource）
窗口：
seq 1 | role=assistant | 内容：重命名知识卡片：打开卡片 -> 修改 title 字段 -> 保存并刷新
正确输出：
{"claim":"重命名知识卡片的步骤：打开卡片，修改 title 字段，保存并刷新","scope":"知识卡片","evidence_quote":"打开卡片 -> 修改 title 字段 -> 保存并刷新","flags":{"imperative":false,"has_reproduction":false,"has_steps":true,"has_tool_list":false,"has_io_contract":false,"is_task_state":false,"is_role_definition":false},"confidence":0.75}`

/** promptVersion 只由模板与输出格式约束决定；改模板必须换版本。 */
export const EXTRACT_PROMPT_VERSION = sha256(`${EXTRACT_INSTRUCTIONS}\n${EXTRACT_SCHEMA_DIRECTIVE}\n${EXTRACT_FEW_SHOT}`).slice(0, 12)

/**
 * 单条事件进 prompt 的字符上限默认值（实际值以 .ocean/setting/extract.json 的
 * maxEventChars 为准）。保留为导出常量只为向后兼容。
 */
export const EXTRACT_EVENT_CONTENT_LIMIT = DEFAULT_EXTRACT_CONFIG.maxEventChars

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
  /** 因窗口字符预算被丢弃的事件 seq，按实际丢弃顺序（先 tool_result ok，再按 seq 从旧到新丢 assistant）。 */
  droppedSeqs: number[]
  /** 窗口内被头尾截断的事件 seq（含随后又被丢弃的事件）。 */
  truncatedSeqs: number[]
  /** 丢弃后事件正文合计仍超过 maxWindowChars：该锚点应跳过、不调用模型。 */
  overWindowBudget: boolean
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
  droppedSeqs: number[]
  truncatedSeqs: number[]
  promptChars: number
  maxTokens: number
  temperature: number
  /** 用固定粗估函数算出的输入 token（口径见 estimateInputTokens）。 */
  estimatedInputTokens: number
  /** 该锚点是否因输入预算被跳过（未调用模型、未写候选）。 */
  skipped: boolean
  skipReason?: string
  /** 模型实际返回的用量（仅真正调用的锚点才有）。 */
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}

export interface TruncateEventConfig {
  maxEventChars: number
  headChars: number
  tailChars: number
}

/**
 * 单条事件头尾截断：保留头部 headChars 与尾部 tailChars，中间插入
 * `…[truncated N chars]…`（N = 实际丢弃字符数）。最终字符串长度不超过 maxEventChars：
 * 截断标记本身也占字符，所以头部优先保留，尾部按剩余空间收缩（必要时再收缩头部），
 * 保证不会因为加标记而突破上限。
 */
export function truncateEventContent(
  raw: string,
  config: TruncateEventConfig,
): { content: string; contentTruncated: boolean; originalChars: number } {
  const text = typeof raw === 'string' ? raw : ''
  const max = Math.max(0, Math.trunc(config.maxEventChars))
  if (text.length <= max) {
    return { content: text, contentTruncated: false, originalChars: text.length }
  }
  let headLen = Math.min(Math.max(0, Math.trunc(config.headChars)), max)
  let tailLen = Math.min(Math.max(0, Math.trunc(config.tailChars)), Math.max(0, max - headLen))
  const marker = (removed: number): string => `…[truncated ${removed} chars]…`
  // 标记长度依赖「被丢弃字符数」，而被丢弃字符数又依赖头/尾长度：迭代到稳定（最多几次）。
  for (let iter = 0; iter < 8; iter++) {
    const removed = text.length - headLen - tailLen
    const mark = marker(removed)
    const overflow = headLen + mark.length + tailLen - max
    if (overflow <= 0) {
      const tail = tailLen > 0 ? text.slice(text.length - tailLen) : ''
      return { content: text.slice(0, headLen) + mark + tail, contentTruncated: true, originalChars: text.length }
    }
    const shrinkTail = Math.min(tailLen, overflow)
    tailLen -= shrinkTail
    const remain = overflow - shrinkTail
    if (remain > 0) headLen = Math.max(0, headLen - remain)
  }
  // 理论上不可达（仅在 maxEventChars 小于标记长度这种极端情况下）：退化为硬截断，仍保证不超限。
  const removed = text.length - Math.min(text.length, max)
  return {
    content: marker(removed).slice(0, max),
    contentTruncated: true,
    originalChars: text.length,
  }
}

const CJK_CHAR_RE = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/

/**
 * 固定的输入 token 粗估：中文 1.5 字符/token（即 1/1.5 token/字），
 * 其余（ASCII/命令/代码等）4 字符/token（即 1/4 token/字）。不追求精确，
 * 只要求口径固定、可单测；调用方用严格大于 maxInputTokensEstimate 判定超限。
 */
export function estimateInputTokens(text: string): number {
  const s = typeof text === 'string' ? text : ''
  let cjk = 0
  let other = 0
  for (const ch of s) {
    if (CJK_CHAR_RE.test(ch)) cjk++
    else other++
  }
  return cjk / 1.5 + other / 4
}

export type ExtractPayloadConfig = Pick<ExtractConfig, 'windowBefore' | 'windowAfter'>
  & Partial<Pick<ExtractConfig, 'maxEventChars' | 'headChars' | 'tailChars' | 'maxWindowChars'>>

export function buildExtractPayload(
  anchor: RunAnchor,
  events: readonly RunEvent[],
  config: ExtractPayloadConfig,
): ExtractPayload {
  const windowStart = anchor.startSeq - config.windowBefore
  const windowEnd = anchor.endSeq + config.windowAfter
  const truncateConfig: TruncateEventConfig = {
    maxEventChars: config.maxEventChars ?? DEFAULT_EXTRACT_CONFIG.maxEventChars,
    headChars: config.headChars ?? DEFAULT_EXTRACT_CONFIG.headChars,
    tailChars: config.tailChars ?? DEFAULT_EXTRACT_CONFIG.tailChars,
  }
  const maxWindowChars = config.maxWindowChars ?? DEFAULT_EXTRACT_CONFIG.maxWindowChars
  const selected = events
    .filter((event) => event.seq >= windowStart && event.seq <= windowEnd)
    .sort((a, b) => a.seq - b.seq)
    .map((event) => {
      const raw = typeof event.content === 'string' ? event.content : ''
      const truncated = truncateEventContent(raw, truncateConfig)
      return {
        seq: event.seq,
        ts: event.ts,
        role: event.role,
        kind: event.kind,
        tool: event.tool,
        status: event.status,
        content: truncated.content,
        contentTruncated: truncated.contentTruncated,
      }
    })

  // 每锚点总字符预算：先把单条截断到 maxEventChars，再按优先级丢事件直到合计 <= maxWindowChars。
  let total = selected.reduce((sum, event) => sum + event.content.length, 0)
  const dropped = new Set<number>()
  if (total > maxWindowChars) {
    const ordered = [...selected].sort((a, b) => a.seq - b.seq)
    // 先丢 tool_result + status=ok，再丢最老的 assistant 消息；user 与 status=failed 永不被丢。
    const tier1 = ordered.filter((event) => event.kind === 'tool_result' && event.status === 'ok')
    const tier2 = ordered.filter((event) => event.role === 'assistant' && event.status !== 'failed')
    for (const event of [...tier1, ...tier2]) {
      if (total <= maxWindowChars) break
      if (dropped.has(event.seq)) continue
      if (event.role === 'user' || event.status === 'failed') continue
      dropped.add(event.seq)
      total -= event.content.length
    }
  }
  const kept = selected.filter((event) => !dropped.has(event.seq))
  return {
    anchor,
    windowStart,
    windowEnd,
    events: kept,
    droppedSeqs: [...dropped],
    truncatedSeqs: selected.filter((event) => event.contentTruncated).map((event) => event.seq),
    overWindowBudget: total > maxWindowChars,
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
  return [EXTRACT_INSTRUCTIONS, EXTRACT_SCHEMA_DIRECTIVE, EXTRACT_FEW_SHOT, renderAnchor(payload.anchor), renderEvents(payload)].join('\n\n')
}

export function summarizePayload(
  payload: ExtractPayload,
  prompt: string,
  config: Pick<ExtractConfig, 'maxTokens' | 'temperature'>,
  skipReason?: string,
): ExtractPayloadSummary {
  const summary: ExtractPayloadSummary = {
    anchor_id: payload.anchor.anchor_id,
    kind: payload.anchor.kind,
    startSeq: payload.anchor.startSeq,
    endSeq: payload.anchor.endSeq,
    windowStart: payload.windowStart,
    windowEnd: payload.windowEnd,
    eventSeqs: payload.events.map((event) => event.seq),
    droppedSeqs: [...payload.droppedSeqs],
    truncatedSeqs: [...payload.truncatedSeqs],
    promptChars: prompt.length,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    estimatedInputTokens: Math.round(estimateInputTokens(prompt) * 100) / 100,
    skipped: skipReason !== undefined,
  }
  if (skipReason !== undefined) summary.skipReason = skipReason
  return summary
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

/** 参与类型判定的六个 flag；is_role_definition 不决定类型，不参与退化判断。 */
const TYPE_DECISION_FLAGS: (keyof CandidateFlags)[] = [
  'imperative',
  'has_reproduction',
  'has_steps',
  'has_tool_list',
  'has_io_contract',
  'is_task_state',
]

/** claim 里出现这些词时，才认为它有祈使/规则语义。 */
const IMPERATIVE_WORDING_RE = /(必须|禁止|务必|不得|严禁|切勿|应当|\balways\b|\bnever\b|\bmust\b|\bshall\b|\brequired\b|\bforbidden\b|do not|don't)/i

export function hasImperativeWording(claim: string): boolean {
  return IMPERATIVE_WORDING_RE.test(typeof claim === 'string' ? claim : '')
}

/**
 * verification 锚的「瞬时观测」信号：本次运行的计数/状态词。
 * 只收可确定指向一次运行结果的词（测试结果、N 个通过/失败/跳过、全部通过、耗时、退出码），
 * 不把裸的「失败/通过」当成信号，避免把一般性知识误判为一次性观测。
 */
const EPHEMERAL_RESULT_SIGNAL_RE = /(测试结果|运行结果|执行结果|测试汇总|\d+\s*个?\s*(?:通过|失败|跳过)|(?:全部|均|统统|都)(?:通过|失败|跳过)|\d+\s*(?:passed|failed|skipped)|\b(?:passed|failed|skipped)\b|耗时|退出码|退出状态|\bexit\s*code\b|\bduration\b)/i

/**
 * 因果/条件解释词：claim 一旦带有解释，就不再是「只描述本次运行结果」，
 * 即使含有计数/状态词也必须保留为正常候选。
 */
const EPHEMERAL_CAUSAL_RE = /(因为|由于|原因是|只要|一旦|条件|如果|假如|若(?=.{0,40}(?:则|就|会|必然|一定|失败|成功))|\bbecause\b|\bif\b)/i

/**
 * 抽取出口的价值过滤：verification 锚点上只描述本次运行结果的 claim 是一次性观测，
 * 不是可复用资产。判定完全由锚点类型 + claim 文本决定，确定性、可单测。
 *
 * 只有同时满足以下条件才返回 true：
 * 1. anchorKind === 'verification'（非 verification 锚点一律不判，避免误伤）；
 * 2. claim 命中本次运行结果的计数/状态词；
 * 3. claim 不含因果或条件解释词（例如「因为/由于/条件是」）。
 *
 * 反例（必须保留）：verification 锚点上的 claim 带因果/条件解释（如
 * 「X 条件下这条测试必然失败，因为 Y」）→ false，仍按原映射进入候选。
 */
export function isEphemeralObservation(claim: string, anchorKind: AnchorKind): boolean {
  if (anchorKind !== 'verification') return false
  const text = typeof claim === 'string' ? claim : ''
  if (text.trim() === '') return false
  if (EPHEMERAL_CAUSAL_RE.test(text)) return false
  return EPHEMERAL_RESULT_SIGNAL_RE.test(text)
}

export interface FlagConsistency {
  /** 参与类型判定的有效 flags（一致性纠偏后的值）。 */
  flags: CandidateFlags
  /** 六个类型 flag 全真/全假时为低置信原因，否则 null。 */
  lowConfidenceReason: 'all_flags_true' | 'all_flags_false' | null
  /** 一致性改写记录。 */
  flagAdjustments: FlagAdjustment[]
}

/**
 * 代码侧一致性守卫（不依赖 prompt 是否遵守）：
 * - 六个类型 flag 全为 true 或全为 false：整组标记已失真，按低置信原因强制 undetermined。
 *   退化判断基于模型「原始」flags（在 imperative 纠偏之前快照），因此即使随后纠偏了 imperative，
 *   只要原始六个 flag 全真/全假，仍会记 lowConfidenceReason 并按 undetermined 处理。
 * - claim 没有祈使词却 imperative=true：降为 false 并记录，避免「描述事实」被固定顺序判成 rule。
 *   该纠偏无论是否退化都执行并记录；最终下发的 flags 是纠偏后的有效值。
 */
export function applyFlagConsistency(claim: string, rawFlags: CandidateFlags): FlagConsistency {
  const allTrue = TYPE_DECISION_FLAGS.every((flag) => rawFlags[flag] === true)
  const allFalse = TYPE_DECISION_FLAGS.every((flag) => rawFlags[flag] === false)
  const flags = { ...rawFlags }
  const flagAdjustments: FlagAdjustment[] = []
  if (flags.imperative && !hasImperativeWording(claim)) {
    flags.imperative = false
    flagAdjustments.push({ flag: 'imperative', from: true, to: false, reason: 'imperative_without_imperative_wording' })
  }
  const lowConfidenceReason: FlagConsistency['lowConfidenceReason'] =
    allTrue ? 'all_flags_true' : allFalse ? 'all_flags_false' : null
  return { flags, lowConfidenceReason, flagAdjustments }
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
  /** 退化 flag（全真/全假）强制 undetermined 的原因。 */
  lowConfidenceReason?: string
  /** 一致性守卫后的有效 flags，供 buildCandidate 落盘。 */
  effectiveFlags?: CandidateFlags
  /** 一致性改写记录。 */
  flagAdjustments?: FlagAdjustment[]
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
  const consistency = applyFlagConsistency(facts.claim, facts.flags)
  const effectiveFlags = consistency.flags
  const flagAdjustments = consistency.flagAdjustments.length > 0 ? consistency.flagAdjustments : undefined
  const withMeta = (decision: TypeDecision): TypeDecision => ({ ...decision, effectiveFlags, flagAdjustments })
  if (consistency.lowConfidenceReason) {
    return withMeta({ type: 'undetermined', lowConfidenceReason: consistency.lowConfidenceReason })
  }
  const base = decideCandidateType(effectiveFlags)
  if (base === 'undetermined') return withMeta({ type: 'undetermined' })
  if (base === 'knowledge') {
    if (facts.scope.trim() === '') return withMeta(downgrade(base, 'missing_scope'))
    if (evidenceSeq === null) return withMeta(downgrade(base, 'missing_evidence'))
  }
  if (base === 'rule') {
    const counterexampleAnchor = anchor.kind === 'tool_failure' || anchor.kind === 'user_correction'
    const cited = evidenceSeq !== null && anchor.evidenceSeqs.includes(evidenceSeq)
    if (!counterexampleAnchor || !cited) return withMeta(downgrade(base, 'missing_counterexample_evidence'))
  }
  if (base === 'skill') {
    if (!effectiveFlags.has_steps) return withMeta(downgrade(base, 'missing_has_steps'))
    if (!effectiveFlags.has_tool_list) return withMeta(downgrade(base, 'missing_has_tool_list'))
  }
  if (base === 'node' && !effectiveFlags.has_io_contract) return withMeta(downgrade(base, 'missing_has_io_contract'))
  if (base === 'memory' && !effectiveFlags.is_task_state) return withMeta(downgrade(base, 'missing_is_task_state'))
  return withMeta({ type: base })
}

/** 证据已判废时的类型标签：不走反例校验，仅应用一致性守卫，便于排查。 */
function decideTypeWithoutEvidenceValidation(facts: ExtractFacts): TypeDecision {
  const consistency = applyFlagConsistency(facts.claim, facts.flags)
  const flagAdjustments = consistency.flagAdjustments.length > 0 ? consistency.flagAdjustments : undefined
  if (consistency.lowConfidenceReason) {
    return {
      type: 'undetermined',
      lowConfidenceReason: consistency.lowConfidenceReason,
      effectiveFlags: consistency.flags,
      flagAdjustments,
    }
  }
  return { type: decideCandidateType(consistency.flags), effectiveFlags: consistency.flags, flagAdjustments }
}

/**
 * 证据指针硬校验：必须在模型实际看到的文本里逐字命中（区分大小写）。
 * 调用方传入的应是截断后、且未被窗口预算丢弃的事件（与 prompt 内容一致），
 * 而不是原始事件——这样模型引用被截断掉或已被丢弃的内容时会被判废。
 * 优先在锚点 evidenceSeqs 里找，其次按 seq 升序找窗口其余事件。
 */
export function findEvidenceSeq(
  anchor: RunAnchor,
  events: readonly { seq: number; content: string }[],
  quote: string,
): number | null {
  if (typeof quote !== 'string' || quote === '') return null
  const bySeq = new Map<number, { seq: number; content: string }>()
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
  /** 因输入预算（窗口字符或 token 粗估超限）被跳过、未调用模型的锚点数。 */
  skipped: number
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
  ephemeral = false,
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
    ephemeral,
    flags: decision.effectiveFlags ?? facts.flags,
    confidence: facts.confidence,
  }
  if (discardReason) candidate.discardReason = discardReason
  if (decision.lowConfidenceReason) candidate.lowConfidenceReason = decision.lowConfidenceReason
  if (decision.flagAdjustments) candidate.flagAdjustments = decision.flagAdjustments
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
    skipped: 0,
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
    const prompt = renderExtractPrompt(payload)
    // 输入预算护栏：窗口字符仍超预算，或 token 粗估超限 → 跳过该锚点，不调用模型、不写候选。
    const skipReason = payload.overWindowBudget
      ? 'window_over_budget'
      : estimateInputTokens(prompt) > config.maxInputTokensEstimate
        ? 'input_tokens_over_budget'
        : undefined
    const summary = summarizePayload(payload, prompt, config, skipReason)
    result.payloads.push(summary)
    if (skipReason !== undefined) {
      result.skipped++
      continue
    }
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
      summary.inputTokens = response.usage.inputTokens ?? 0
      summary.outputTokens = response.usage.outputTokens ?? 0
      summary.totalTokens = response.usage.totalTokens ?? 0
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

    // 证据校验只看模型实际看到的文本（截断后、丢弃后）；引用被截掉/被丢弃的内容一律判废。
    const evidenceSeq = findEvidenceSeq(anchor, payload.events, facts.evidence_quote)
    if (evidenceSeq === null) {
      const candidate = buildCandidate(
        runId, anchor, facts, null, decideTypeWithoutEvidenceValidation(facts), request,
        'discarded', 'evidence_quote_not_in_window',
      )
      writeCandidate(root, candidate)
      result.candidates.push(candidate)
      continue
    }

    const decision = resolveCandidateType(facts, evidenceSeq, anchor)
    // 价值过滤：verification 锚点上只描述本次运行结果的瞬时观测不进候选池。
    // 类型仍按原映射保留（便于追溯），但整条 candidate 记为 discarded + ephemeral。
    const ephemeral = isEphemeralObservation(facts.claim, anchor.kind)
    const candidate = buildCandidate(
      runId, anchor, facts, evidenceSeq, decision, request,
      ephemeral ? 'discarded' : 'proposed',
      ephemeral ? 'ephemeral_observation' : undefined,
      ephemeral,
    )
    writeCandidate(root, candidate)
    result.candidates.push(candidate)
  }

  return result
}
