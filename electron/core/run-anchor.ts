// Trace anchor 打锚（自我进化链路第 2 步）。
//
// 输入：core/run-record.ts 归一后的 trace 事件数组；输出：锚点数组。
// 这里是纯函数：不读文件、不写文件、不调用模型；同一输入重算必须得到同一组锚点
// 与同一组 anchor_id（只由 trace_id + kind + startSeq + endSeq 决定）。
//
// 四类规则：
//   tool_failure      tool_result 且 status=failed；其后 3 个事件内同 tool 成功则 recovered=true
//   user_correction   role=user 且命中纠正词；区间向前回溯最多 5 个事件
//   verification      kind=test_result，或 tool_result 内容命中测试通过特征
//   decision          assistant 消息同时命中决策词与多选项线索（heuristic）
//
// 词表默认值在这里；项目可用 .ocean/setting/anchors.json 覆盖（见 run-anchor-config.ts）。
import { TRACE_EVENT_KINDS, sha256, type TraceEvent } from './run-record'

export const ANCHOR_KINDS = ['tool_failure', 'user_correction', 'verification', 'decision'] as const
export type AnchorKind = (typeof ANCHOR_KINDS)[number]

export const ANCHOR_CONFIDENCES = ['rule', 'heuristic'] as const
export type AnchorConfidence = (typeof ANCHOR_CONFIDENCES)[number]

export interface TraceAnchor {
  anchor_id: string
  trace_id: string
  kind: AnchorKind
  startSeq: number
  endSeq: number
  evidenceSeqs: number[]
  ruleId: string
  confidence: AnchorConfidence
  detail: string
  recovered?: boolean
}

/** 词表：用户配置与内置默认共用同一结构；单个列表为空表示显式关闭该线索。 */
export interface AnchorVocabulary {
  userCorrectionKeywords: string[]
  decisionKeywords: string[]
  decisionOptionCues: string[]
  verificationPassPatterns: string[]
}

export const TOOL_FAILURE_RECOVER_WINDOW = 3
export const USER_CORRECTION_LOOKBACK = 5

export const DEFAULT_ANCHOR_VOCABULARY: AnchorVocabulary = {
  // 纠正信号：只收明确指向「上一轮理解/结果有误」的说法，避免把正常需求里的「不要」误判成纠正。
  userCorrectionKeywords: [
    '不对',
    '错了',
    '不是这样',
    '不是这个意思',
    '纠正一下',
    '我说的是',
    '我是说',
    '重新做',
    '别这样',
    'wrong',
    "that's not",
    'incorrect',
    'i meant',
    'i said',
  ],
  // 决策词 + 多选项线索必须同时命中，才记为 heuristic 决策锚。
  decisionKeywords: [
    '决定',
    '选择',
    '选定',
    '采用',
    '就用',
    '就按',
    '决定用',
    '结论是',
    '我选',
    'decision',
    'decided',
    'choose',
    'chose',
    'go with',
    "let's use",
    "we'll use",
    'plan is',
  ],
  decisionOptionCues: [
    '还是',
    '或者',
    '选项',
    '二选一',
    '三选一',
    '权衡',
    '取舍',
    'vs',
    'versus',
    'either',
    'alternatively',
    'trade-off',
  ],
  // 测试通过特征：按不区分大小写的正则匹配 tool_result 内容。
  // passed 要求带数字或 tests 语境，PASS 要求出现在行首，避免文档正文里的同名英文单词误报。
  verificationPassPatterns: [
    '\\b\\d+\\s+(?:tests?\\s+)?passed\\b',
    '\\b(?:all\\s+)?tests?\\s+passed\\b',
    '\\b0\\s+failed\\b',
    '(?:^|\\n)\\s*PASS\\b',
    '✓',
  ],
}

function cleanList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

/**
 * 归一化外部词表（.ocean/setting/anchors.json 的解析结果）。
 * 缺失/类型错误的字段回落到内置默认；显式空数组保留为空（允许关闭某条线索）。
 */
export function normalizeAnchorVocabulary(input: unknown): AnchorVocabulary {
  const raw = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
  const pick = (key: keyof AnchorVocabulary): string[] =>
    cleanList(raw[key]) ?? [...DEFAULT_ANCHOR_VOCABULARY[key]]
  return {
    userCorrectionKeywords: pick('userCorrectionKeywords'),
    decisionKeywords: pick('decisionKeywords'),
    decisionOptionCues: pick('decisionOptionCues'),
    verificationPassPatterns: pick('verificationPassPatterns'),
  }
}

export function defaultAnchorVocabulary(): AnchorVocabulary {
  return normalizeAnchorVocabulary(DEFAULT_ANCHOR_VOCABULARY)
}

/** anchor_id = sha256(trace_id, kind, startSeq, endSeq) 的前 16 位；只依赖锚点自身坐标。 */
export function anchorId(traceId: string, kind: AnchorKind, startSeq: number, endSeq: number): string {
  return sha256(JSON.stringify([traceId, kind, startSeq, endSeq])).slice(0, 16)
}

function preview(text: string, limit = 120): string {
  const single = String(text ?? '').replace(/\s+/g, ' ').trim()
  return single.length > limit ? `${single.slice(0, limit)}…` : single
}

/**
 * 取用户消息里「人写的」部分：PR1 会把 Orca 注入的 preamble（[Orca: ...]）、
 * skill 正文（<skill>...</skill>）、environment_context 等也归一成 role=user。
 * 这些注入内容里的字词不是用户纠正信号，先剥掉再匹配；剥完为空则不参与纠正判定。
 */
function userAuthoredText(content: string): string {
  let text = content.trim()
  for (let guard = 0; guard < 20; guard++) {
    let changed = false
    const orcaHeader = /^\[Orca:[\s\S]*?\]\s*/i.exec(text)
    if (orcaHeader) {
      text = text.slice(orcaHeader[0].length).trimStart()
      changed = true
    }
    const orcaData = /^<<<[\s\S]*?>>>\s*/.exec(text)
    if (orcaData) {
      text = text.slice(orcaData[0].length).trimStart()
      changed = true
    }
    const tagBlock = /^<(skill|environment_context|user_instructions|permissions_instructions|skills_instructions)>[\s\S]*?<\/\1>\s*/i.exec(text)
    if (tagBlock) {
      text = text.slice(tagBlock[0].length).trimStart()
      changed = true
    }
    if (!changed) break
  }
  if (/^# AGENTS\.md instructions/i.test(text) || /^<permissions instructions>/i.test(text)) return ''
  return text.trim()
}

function hitKeyword(text: string, keywords: string[]): string | null {
  const lower = text.toLowerCase()
  for (const keyword of keywords) {
    if (!keyword) continue
    // 纯 ASCII 词按词边界匹配，避免 vs/pass 之类的短词命中别的单词内部；中文按子串匹配。
    if (/^[\x00-\x7F]+$/.test(keyword)) {
      const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      let re: RegExp
      try {
        re = new RegExp(`(^|[^A-Za-z0-9])${escaped}([^A-Za-z0-9]|$)`, 'i')
      } catch {
        continue
      }
      if (re.test(text)) return keyword
    } else if (lower.includes(keyword.toLowerCase())) {
      return keyword
    }
  }
  return null
}

function hitPattern(text: string, patterns: string[]): string | null {
  for (const pattern of patterns) {
    if (!pattern) continue
    let re: RegExp
    try {
      re = new RegExp(pattern, 'i')
    } catch {
      continue
    }
    if (re.test(text)) return pattern
  }
  return null
}

function isUsableEvent(event: unknown, traceId: string): event is TraceEvent {
  if (!event || typeof event !== 'object') return false
  const value = event as Partial<TraceEvent>
  if (value.trace_id !== traceId) return false
  if (typeof value.seq !== 'number' || !Number.isInteger(value.seq) || value.seq <= 0) return false
  if (typeof value.kind !== 'string' || !(TRACE_EVENT_KINDS as readonly string[]).includes(value.kind)) return false
  if (value.status !== 'ok' && value.status !== 'failed') return false
  if (value.role != null && value.role !== 'user' && value.role !== 'assistant' && value.role !== 'tool') return false
  return true
}

/**
 * 对一次 trace 的事件数组打锚。损坏事件（非对象、seq 非法、kind/status 非法、
 * trace_id 不匹配、seq 重复）直接跳过，不抛异常，也不影响其余事件。
 */
export function buildAnchors(
  traceId: string,
  events: readonly TraceEvent[],
  vocabulary: AnchorVocabulary = DEFAULT_ANCHOR_VOCABULARY,
): TraceAnchor[] {
  const vocab = normalizeAnchorVocabulary(vocabulary)
  const seen = new Set<number>()
  const usable: TraceEvent[] = []
  for (const event of events) {
    if (!isUsableEvent(event, traceId)) continue
    if (seen.has(event.seq)) continue
    seen.add(event.seq)
    usable.push(event)
  }
  usable.sort((a, b) => a.seq - b.seq)

  const anchors: TraceAnchor[] = []
  const push = (
    kind: AnchorKind,
    startSeq: number,
    endSeq: number,
    evidenceSeqs: number[],
    ruleId: string,
    confidence: AnchorConfidence,
    detail: string,
    recovered?: boolean,
  ): void => {
    const anchor: TraceAnchor = {
      anchor_id: anchorId(traceId, kind, startSeq, endSeq),
      trace_id: traceId,
      kind,
      startSeq,
      endSeq,
      evidenceSeqs,
      ruleId,
      confidence,
      detail,
    }
    if (recovered) anchor.recovered = true
    anchors.push(anchor)
  }

  for (let i = 0; i < usable.length; i++) {
    const event = usable[i]
    const content = typeof event.content === 'string' ? event.content : ''

    // tool_failure：失败的工具结果；之后 3 个有效事件内同 tool 成功即视为已恢复。
    if (event.kind === 'tool_result' && event.status === 'failed') {
      let recovered = false
      for (let j = i + 1; j <= i + TOOL_FAILURE_RECOVER_WINDOW && j < usable.length; j++) {
        const next = usable[j]
        if (next.kind === 'tool_result' && next.status === 'ok' && event.tool != null && next.tool === event.tool) {
          recovered = true
          break
        }
      }
      const tool = event.tool ?? '(unknown)'
      const suffix = recovered ? `；其后 ${TOOL_FAILURE_RECOVER_WINDOW} 个事件内同工具成功` : ''
      push('tool_failure', event.seq, event.seq, [event.seq], 'tool_failure.failed.v1', 'rule',
        `工具 ${tool} 失败：${preview(content) || '(无输出)'}${suffix}`, recovered)
    }

    // user_correction：用户纠正；区间包含该消息与前 5 个事件，便于后续抽取「纠正前上下文」。
    if (event.role === 'user') {
      const authored = userAuthoredText(content)
      const keyword = authored ? hitKeyword(authored, vocab.userCorrectionKeywords) : null
      if (keyword) {
        const first = Math.max(0, i - USER_CORRECTION_LOOKBACK)
        const context = usable.slice(first, i + 1)
        const startSeq = context[0].seq
        const evidenceSeqs = context.map((item) => item.seq)
        push('user_correction', startSeq, event.seq, evidenceSeqs, 'user_correction.keyword.v1', 'rule',
          `用户纠正（命中「${keyword}」）：${preview(authored) || '(无内容)'}`)
      }
    }

    // verification：显式 test_result 事件，或工具输出命中测试通过特征。
    if (event.kind === 'test_result') {
      push('verification', event.seq, event.seq, [event.seq], 'verification.test_result.v1', 'rule',
        `测试结果事件（status=${event.status}）：${preview(content) || '(无输出)'}`)
    } else if (event.kind === 'tool_result') {
      const pattern = hitPattern(content, vocab.verificationPassPatterns)
      if (pattern) {
        push('verification', event.seq, event.seq, [event.seq], 'verification.pass_pattern.v1', 'rule',
          `工具输出命中测试通过特征 ${pattern}：${preview(content) || '(无输出)'}`)
      }
    }

    // decision：assistant 消息同时命中决策词与多选项线索；启发式，confidence=heuristic。
    if (event.kind === 'message' && event.role === 'assistant') {
      const decisionKeyword = hitKeyword(content, vocab.decisionKeywords)
      const optionCue = hitKeyword(content, vocab.decisionOptionCues)
      if (decisionKeyword && optionCue) {
        push('decision', event.seq, event.seq, [event.seq], 'decision.keyword_option.v1', 'heuristic',
          `决策线索（决策词「${decisionKeyword}」+ 多选项「${optionCue}」）：${preview(content) || '(无内容)'}`)
      }
    }
  }

  return anchors.sort((a, b) =>
    a.startSeq - b.startSeq
    || a.endSeq - b.endSeq
    || a.kind.localeCompare(b.kind)
    || a.anchor_id.localeCompare(b.anchor_id))
}
