// Trace record 采集与归一（自我进化链路第 1 步）。
//
// 输入：Codex / Pi 的本地会话 JSONL 行；输出：统一事件数组。
// 这里只做「读得懂、洗得干净、序号稳定」，不做打锚、事实抽取、审核或任何写库动作。
//
// 统一事件字段（所有事件都带，缺省值用 null / ok / 0）：
//   trace_id, harness, harness_version, project_root, seq, ts, role, kind,
//   tool, args_digest, status, duration_ms, content
//
// kind 枚举里 user_correction / test_result 预留给后续 PR；本 PR 只产出
// message / tool_call / tool_result / error，避免用不可靠的启发式制造假事件。
import * as crypto from 'node:crypto'

export const TRACE_HARNESSES = ['codex', 'pi'] as const
export type TraceHarness = (typeof TRACE_HARNESSES)[number]

export const TRACE_EVENT_KINDS = [
  'message',
  'tool_call',
  'tool_result',
  'error',
  'user_correction',
  'test_result',
] as const
export type TraceEventKind = (typeof TRACE_EVENT_KINDS)[number]

export type TraceEventRole = 'user' | 'assistant' | 'tool'
export type TraceEventStatus = 'ok' | 'failed'

export interface TraceEvent {
  trace_id: string
  harness: TraceHarness
  harness_version: string
  project_root: string
  seq: number
  ts: string
  role: TraceEventRole | null
  kind: TraceEventKind
  tool: string | null
  args_digest: string | null
  status: TraceEventStatus
  duration_ms: number | null
  content: string
}

export interface AdaptResult {
  events: TraceEvent[]
  /** JSON 损坏 / 不是对象 / 缺少 type 的行数；已跳过，不抛异常。 */
  damaged: number
}

const REDACTED = '[REDACTED]'

/**
 * 密钥脱敏。覆盖：
 * - PEM 私钥块（多行，RSA/EC/OPENSSH 等变体整块抹掉）
 * - Bearer token（裸 token，以及被单/双引号包裹的形式）
 * - JWT（三段 base64url，header 以 eyJ 开头）
 * - AWS access key id（AKIA + 16 位大写字母数字）
 * - GitLab PAT（glpat-）、Slack token（xox[baprs]-）
 * - sk- 长串（含 sk-proj- 之类）
 * - ghp_ / gho_ / ghs_（同时兼容 ghu_ / ghr_）
 * - api_key= / api_key: 形式
 *
 * 替换保留字段名（api_key=、Bearer），只抹掉值，方便后续排查时仍能看出这里原本有密钥。
 * 匹配顺序从「最结构化 / 最长」到「最宽泛」，避免短规则先吃掉属于长规则的内容。
 */
export function redactSecrets(text: string): string {
  let out = String(text ?? '')
  // PEM 私钥块：从 BEGIN 到 END 整块替换（含换行），优先于其它规则。
  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, REDACTED)
  // Bearer：带引号与裸 token 两种写法，保留 `Bearer ` 前缀只抹值。
  out = out.replace(/\bBearer\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|[A-Za-z0-9._~+/=-]+)/gi, `Bearer ${REDACTED}`)
  // JWT：header.payload.signature 三段 base64url。
  out = out.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, REDACTED)
  // AWS access key id。
  out = out.replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED)
  // GitLab / Slack 令牌。
  out = out.replace(/\bglpat-[A-Za-z0-9_-]{20,}\b/g, REDACTED)
  out = out.replace(/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, REDACTED)
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, REDACTED)
  out = out.replace(/\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, REDACTED)
  out = out.replace(/\bapi_key\b\s*[=:]\s*["']?[A-Za-z0-9._~+/=-]{4,}["']?/gi, `api_key=${REDACTED}`)
  return out
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

/** 只看第一条非空行：session_meta → codex；session → pi。 */
export function detectHarness(lines: string[]): TraceHarness | null {
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line)
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
      if (obj.type === 'session_meta') return 'codex'
      if (obj.type === 'session') return 'pi'
      return null
    } catch {
      return null
    }
  }
  return null
}

export function adaptLines(lines: string[], harness: TraceHarness): AdaptResult {
  return harness === 'codex' ? adaptCodex(lines) : adaptPi(lines)
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

/** 尚未补齐 trace 级元数据的事件草稿。 */
type Draft = Omit<TraceEvent, 'trace_id' | 'harness' | 'harness_version' | 'project_root' | 'seq'>

function finalize(
  drafts: Draft[],
  harness: TraceHarness,
  meta: { trace_id: string; harness_version: string; project_root: string },
): TraceEvent[] {
  return drafts.map((draft, index) => ({
    trace_id: meta.trace_id,
    harness,
    harness_version: meta.harness_version,
    project_root: meta.project_root,
    seq: index + 1,
    ...draft,
  }))
}

function asTimestamp(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback
}

function toMs(ts: string): number | null {
  const ms = Date.parse(ts)
  return Number.isFinite(ms) ? ms : null
}

/** Codex 的 content 数组：input_text / output_text / text。 */
function codexContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const text = (item as any).text
    if (typeof text === 'string' && text) parts.push(text)
  }
  return parts.join('\n')
}

/** Pi 的 content 数组：text；thinking / toolCall 由调用方单独处理。 */
function piContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    if ((item as any).type !== 'text') continue
    const text = (item as any).text
    if (typeof text === 'string' && text) parts.push(text)
  }
  return parts.join('\n')
}

function stringifyArgs(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value ?? {})
  } catch {
    return String(value ?? '')
  }
}

/** Codex function_call_output 的状态：显式状态优先，其次看 shell 退出码。 */
function codexOutputStatus(payload: any, output: string): TraceEventStatus {
  if (payload && (payload.status === 'failed' || payload.status === 'error' || payload.error)) return 'failed'
  const match = /Process exited with code\s+(-?\d+)/i.exec(output) || /Exit code:\s*(-?\d+)/i.exec(output)
  if (match && match[1] !== '0') return 'failed'
  return 'ok'
}

function fallbackTraceId(harness: TraceHarness, lines: string[]): string {
  return `${harness}-${sha256(lines.join('\n')).slice(0, 16)}`
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

export function adaptCodex(lines: string[]): AdaptResult {
  let damaged = 0
  let meta: any = null
  let lastTs = new Date(0).toISOString()
  const drafts: Draft[] = []
  const calls = new Map<string, { tsMs: number | null; digest: string; tool: string }>()

  for (const raw of lines) {
    if (!raw.trim()) continue
    let obj: any
    try {
      obj = JSON.parse(raw)
    } catch {
      damaged++
      continue
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      damaged++
      continue
    }
    if (typeof obj.type !== 'string') {
      damaged++
      continue
    }

    const ts = asTimestamp(obj.timestamp, lastTs)
    lastTs = ts

    if (obj.type === 'session_meta') {
      meta = obj.payload && typeof obj.payload === 'object' ? obj.payload : {}
      continue
    }
    if (obj.type !== 'response_item' && obj.type !== 'event_msg') continue

    const payload = obj.payload
    if (!payload || typeof payload !== 'object') {
      damaged++
      continue
    }

    if (obj.type === 'event_msg') {
      if (payload.type === 'error' || payload.type === 'stream_error') {
        const content = typeof payload.message === 'string'
          ? payload.message
          : typeof payload.error === 'string'
            ? payload.error
            : 'error'
        drafts.push({
          ts,
          role: null,
          kind: 'error',
          tool: null,
          args_digest: null,
          status: 'failed',
          duration_ms: null,
          content: redactSecrets(content),
        })
      }
      continue
    }

    switch (payload.type) {
      case 'message': {
        const role = payload.role
        if (role !== 'user' && role !== 'assistant') break
        const content = codexContentText(payload.content)
        if (!content.trim()) break
        drafts.push({
          ts,
          role,
          kind: 'message',
          tool: null,
          args_digest: null,
          status: 'ok',
          duration_ms: null,
          content: redactSecrets(content),
        })
        break
      }
      case 'function_call': {
        const tool = typeof payload.name === 'string' && payload.name ? payload.name : 'unknown'
        const argsRaw = stringifyArgs(payload.arguments)
        const digest = sha256(argsRaw)
        const callId = typeof payload.call_id === 'string'
          ? payload.call_id
          : typeof payload.id === 'string'
            ? payload.id
            : ''
        if (callId) calls.set(callId, { tsMs: toMs(ts), digest, tool })
        drafts.push({
          ts,
          role: 'assistant',
          kind: 'tool_call',
          tool,
          args_digest: digest,
          status: 'ok',
          duration_ms: null,
          content: redactSecrets(argsRaw),
        })
        break
      }
      case 'function_call_output': {
        const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
        const call = callId ? calls.get(callId) : undefined
        const output = typeof payload.output === 'string' ? payload.output : stringifyArgs(payload.output)
        const resultMs = toMs(ts)
        drafts.push({
          ts,
          role: 'tool',
          kind: 'tool_result',
          tool: call?.tool ?? (typeof payload.name === 'string' ? payload.name : null),
          args_digest: call?.digest ?? null,
          status: codexOutputStatus(payload, output),
          duration_ms: call?.tsMs != null && resultMs != null ? Math.max(0, resultMs - call.tsMs) : null,
          content: redactSecrets(output),
        })
        break
      }
      default:
        break
    }
  }

  const traceId = typeof meta?.id === 'string' && meta.id
    ? meta.id
    : typeof meta?.session_id === 'string' && meta.session_id
      ? meta.session_id
      : fallbackTraceId('codex', lines)
  const events = finalize(drafts, 'codex', {
    trace_id: traceId,
    harness_version: typeof meta?.cli_version === 'string' ? meta.cli_version : '',
    project_root: typeof meta?.cwd === 'string' ? meta.cwd : '',
  })
  return { events, damaged }
}

// ---------------------------------------------------------------------------
// Pi
// ---------------------------------------------------------------------------

export function adaptPi(lines: string[]): AdaptResult {
  let damaged = 0
  let meta: any = null
  let lastTs = new Date(0).toISOString()
  const drafts: Draft[] = []
  const calls = new Map<string, { tsMs: number | null; digest: string; tool: string }>()

  for (const raw of lines) {
    if (!raw.trim()) continue
    let obj: any
    try {
      obj = JSON.parse(raw)
    } catch {
      damaged++
      continue
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      damaged++
      continue
    }
    if (typeof obj.type !== 'string') {
      damaged++
      continue
    }

    const ts = asTimestamp(obj.timestamp, lastTs)
    lastTs = ts

    if (obj.type === 'session') {
      meta = obj
      continue
    }
    if (obj.type !== 'message') continue

    const message = obj.message
    if (!message || typeof message !== 'object') {
      damaged++
      continue
    }

    const role = message.role
    if (role === 'user') {
      const content = piContentText(message.content)
      if (!content.trim()) continue
      drafts.push({
        ts,
        role: 'user',
        kind: 'message',
        tool: null,
        args_digest: null,
        status: 'ok',
        duration_ms: null,
        content: redactSecrets(content),
      })
      continue
    }

    if (role === 'assistant') {
      const content = piContentText(message.content)
      if (content.trim()) {
        drafts.push({
          ts,
          role: 'assistant',
          kind: 'message',
          tool: null,
          args_digest: null,
          status: 'ok',
          duration_ms: typeof message.durationMs === 'number' ? message.durationMs : null,
          content: redactSecrets(content),
        })
      }
      if (Array.isArray(message.content)) {
        for (const item of message.content) {
          if (!item || typeof item !== 'object' || item.type !== 'toolCall') continue
          const tool = typeof item.name === 'string' && item.name ? item.name : 'unknown'
          const argsRaw = stringifyArgs(item.arguments)
          const digest = sha256(argsRaw)
          if (typeof item.id === 'string' && item.id) {
            calls.set(item.id, { tsMs: toMs(ts), digest, tool })
          }
          drafts.push({
            ts,
            role: 'assistant',
            kind: 'tool_call',
            tool,
            args_digest: digest,
            status: 'ok',
            duration_ms: null,
            content: redactSecrets(argsRaw),
          })
        }
      }
      if (message.stopReason === 'error') {
        const content = typeof message.errorMessage === 'string' && message.errorMessage
          ? message.errorMessage
          : 'error'
        drafts.push({
          ts,
          role: null,
          kind: 'error',
          tool: null,
          args_digest: null,
          status: 'failed',
          duration_ms: typeof message.durationMs === 'number' ? message.durationMs : null,
          content: redactSecrets(content),
        })
      }
      continue
    }

    if (role === 'toolResult') {
      const callId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
      const call = callId ? calls.get(callId) : undefined
      const content = piContentText(message.content)
      const resultMs = toMs(ts)
      drafts.push({
        ts,
        role: 'tool',
        kind: 'tool_result',
        tool: call?.tool ?? (typeof message.toolName === 'string' ? message.toolName : null),
        args_digest: call?.digest ?? null,
        status: message.isError === true ? 'failed' : 'ok',
        duration_ms: call?.tsMs != null && resultMs != null ? Math.max(0, resultMs - call.tsMs) : null,
        content: redactSecrets(content),
      })
      continue
    }
    // system / bashExecution 等不在本 PR 的事件范围内。
  }

  const traceId = typeof meta?.id === 'string' && meta.id ? meta.id : fallbackTraceId('pi', lines)
  const events = finalize(drafts, 'pi', {
    trace_id: traceId,
    // Pi 会话首行只有 session format version（当前为 3），没有 app 版本；如实记录该字段。
    harness_version: meta?.version != null ? String(meta.version) : '',
    project_root: typeof meta?.cwd === 'string' ? meta.cwd : '',
  })
  return { events, damaged }
}
