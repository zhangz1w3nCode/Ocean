// 抽取批次对比：只读 BatchRecord，不采集、不调用模型。
//
// 这里只做纯计算，CLI 负责读文件与排版。输出刻意保留原始数值（JSON 可直接给桌面端复用），
// 千分位、百分比与表格对齐全部留在适配层。
import { stableStringify, type BatchRecord } from './run-batch'

export const COMPARE_DISCLAIMER = '本对比只反映成本与产出量，不含质量判断：记录里没有人工评分或对错标签。'
export const CROSS_TRACE_NOTICE = '跨 trace，仅供参考：窗口内容不同会让 token 差很多（实测同配置跨 trace 差 69%）。'
export const MODEL_PROMPT_NOTICE = '换了模型/提示词，不可归因。'
export const LIMIT_NOT_IN_CONFIG_HASH_NOTE = '--limit 不进 configHash；configHash 相同不代表规模相同，必须同时比较 anchors.attempted。'
export const CONFIG_SCALE_NOTICE = '配置或规模不同，成本差异不能直接归因。'
export const selfCompareNotice = (batchId: string): string => `A 与 B 是同一批次（${batchId}），本次为自比；所有差值应为 0。`

export type CompareMetricKey =
  | 'calls'
  | 'inputTokens'
  | 'outputTokens'
  | 'totalTokens'
  | 'costPerProposedCandidate'
  | 'inputPerCall'
  | 'proposedYieldRate'
  | 'discardedTotal'
  | 'durationMs'
  | 'inputAmplification'

export type CompareMetricUnit =
  | 'count'
  | 'tokens'
  | 'tokensPerCandidate'
  | 'tokensPerCall'
  | 'ratio'
  | 'milliseconds'
  | 'multiple'

export interface CompareMetric {
  key: string
  label: string
  unit: CompareMetricUnit
  a: number | null
  b: number | null
  diff: number | null
  changeRate: number | null
  note?: string
}

export interface BatchSummary {
  batchId: string
  traceId: string
  startedAt: string
  finishedAt: string
  durationMs: number
  providerId: string
  model: string
  promptVersion: string
  configHash: string
  considered: number
  attempted: number
  proposed: number
  discarded: number
  ephemeral: number
  calls: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export interface ComparabilityCheck {
  id: 'same_trace' | 'same_model_prompt' | 'same_config_scale'
  label: string
  ok: boolean
  detail: string
}

export interface ConfigScaleCheck extends ComparabilityCheck {
  configHashSame: boolean
  attemptedSame: boolean
  configDiffKeys: string[]
}

export interface CompareWarning {
  code: 'cross_trace' | 'model_or_prompt_changed' | 'config_or_scale_changed' | 'self_compare'
  message: string
}

export interface BatchComparison {
  a: BatchSummary
  b: BatchSummary
  selfCompare: boolean
  comparability: {
    sameTrace: ComparabilityCheck
    sameModelPrompt: ComparabilityCheck
    sameConfigScale: ConfigScaleCheck
    comparable: boolean
  }
  metrics: Record<CompareMetricKey, CompareMetric>
  discardedByReason: CompareMetric[]
  warnings: CompareWarning[]
  disclaimer: string
}

export const COMPARE_METRIC_ORDER: readonly CompareMetricKey[] = [
  'calls',
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'costPerProposedCandidate',
  'inputPerCall',
  'proposedYieldRate',
  'discardedTotal',
  'durationMs',
  'inputAmplification',
]

const METRIC_LABELS: Record<CompareMetricKey, string> = {
  calls: 'calls',
  inputTokens: 'inputTokens',
  outputTokens: 'outputTokens',
  totalTokens: 'totalTokens',
  costPerProposedCandidate: '每候选成本（tokens/候选）',
  inputPerCall: '单次输入（tokens/call）',
  proposedYieldRate: '产出率（proposed/attempted）',
  discardedTotal: '丢弃数（合计）',
  durationMs: 'durationMs',
  inputAmplification: '输入放大（input/output）',
}

const METRIC_UNITS: Record<CompareMetricKey, CompareMetricUnit> = {
  calls: 'count',
  inputTokens: 'tokens',
  outputTokens: 'tokens',
  totalTokens: 'tokens',
  costPerProposedCandidate: 'tokensPerCandidate',
  inputPerCall: 'tokensPerCall',
  proposedYieldRate: 'ratio',
  discardedTotal: 'count',
  durationMs: 'milliseconds',
  inputAmplification: 'multiple',
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function rounded(value: number): number {
  // 只抹掉浮点尾噪；保留足够精度供桌面端继续计算。
  return Number(value.toFixed(8))
}

function metric(
  key: string,
  label: string,
  unit: CompareMetricUnit,
  a: number | null,
  b: number | null,
  note?: string,
): CompareMetric {
  const left = finiteOrNull(a)
  const right = finiteOrNull(b)
  const both = left !== null && right !== null
  const diff = both ? rounded(right - left) : null
  const changeRate = both && left !== 0 ? rounded((right - left) / left) : null
  return {
    key,
    label,
    unit,
    a: left,
    b: right,
    diff,
    changeRate,
    ...(note ? { note } : {}),
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 递归列出 config 差异键；数组按整体值比较，避免把数组差异拆成无意义下标。 */
export function configDiffKeys(a: unknown, b: unknown, prefix = 'config'): string[] {
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    const out: string[] = []
    for (const key of [...keys].sort()) {
      const path = `${prefix}.${key}`
      if (!(key in a) || !(key in b)) out.push(path)
      else out.push(...configDiffKeys(a[key], b[key], path))
    }
    return out
  }
  return stableStringify(a) === stableStringify(b) ? [] : [prefix]
}

function summarize(batch: BatchRecord): BatchSummary {
  return {
    batchId: batch.batch_id,
    traceId: batch.trace_id,
    startedAt: batch.startedAt,
    finishedAt: batch.finishedAt,
    durationMs: batch.durationMs,
    providerId: batch.model.providerId,
    model: batch.model.model,
    promptVersion: batch.model.promptVersion,
    configHash: batch.configHash,
    considered: batch.anchors.considered,
    attempted: batch.anchors.attempted,
    proposed: batch.results.proposed,
    discarded: batch.results.discarded.length,
    ephemeral: batch.results.ephemeral,
    calls: batch.totals.calls,
    inputTokens: batch.totals.inputTokens,
    outputTokens: batch.totals.outputTokens,
    totalTokens: batch.totals.totalTokens,
  }
}

function checkSameTrace(a: BatchRecord, b: BatchRecord): ComparabilityCheck {
  const ok = a.trace_id === b.trace_id
  return {
    id: 'same_trace',
    label: '同 trace',
    ok,
    detail: ok
      ? `是 ✓ — trace_id 相同（${a.trace_id}）。`
      : `否 ✗ — trace_id 不同（A=${a.trace_id} / B=${b.trace_id}）；${CROSS_TRACE_NOTICE}`,
  }
}

function checkSameModelPrompt(a: BatchRecord, b: BatchRecord): ComparabilityCheck {
  const modelSame = a.model.model === b.model.model
  const promptSame = a.model.promptVersion === b.model.promptVersion
  const ok = modelSame && promptSame
  if (ok) {
    return {
      id: 'same_model_prompt',
      label: '同模型同提示词',
      ok,
      detail: `是 ✓ — model 与 promptVersion 相同（${a.model.model} / ${a.model.promptVersion}）。`,
    }
  }
  const parts: string[] = []
  if (!modelSame) parts.push(`model 不同（A=${a.model.model} / B=${b.model.model}）`)
  if (!promptSame) parts.push(`promptVersion 不同（A=${a.model.promptVersion} / B=${b.model.promptVersion}）`)
  return {
    id: 'same_model_prompt',
    label: '同模型同提示词',
    ok,
    detail: `否 ✗ — ${parts.join('；')}；${MODEL_PROMPT_NOTICE}`,
  }
}

function checkSameConfigScale(a: BatchRecord, b: BatchRecord): ConfigScaleCheck {
  const configHashSame = a.configHash === b.configHash
  const attemptedSame = a.anchors.attempted === b.anchors.attempted
  const diffKeys = configDiffKeys(a.config, b.config)
  const ok = configHashSame && attemptedSame
  const configPart = configHashSame
    ? `configHash 相同（${a.configHash}）`
    : `configHash 不同（A=${a.configHash} / B=${b.configHash}）${diffKeys.length > 0 ? `；差异键：${diffKeys.join('、')}` : '；config 内容无可列差异'}`
  const attemptedPart = attemptedSame
    ? `anchors.attempted 相同（${a.anchors.attempted}）`
    : `anchors.attempted 不同（A=${a.anchors.attempted} / B=${b.anchors.attempted}）`

  return {
    id: 'same_config_scale',
    label: '同配置同规模',
    ok,
    configHashSame,
    attemptedSame,
    configDiffKeys: diffKeys,
    detail: ok
      ? `是 ✓ — ${configPart}，${attemptedPart}。${LIMIT_NOT_IN_CONFIG_HASH_NOTE}`
      : `否 ✗ — ${configPart}；${attemptedPart}。${LIMIT_NOT_IN_CONFIG_HASH_NOTE}`,
  }
}

function discardedCounts(batch: BatchRecord): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of batch.results.discarded) {
    const reason = typeof item.reason === 'string' && item.reason.length > 0 ? item.reason : 'unknown'
    counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  return counts
}

/** 两个批次的全部比较结果。a 为左列，b 为右列，差值与变化率均为 B-A / (B-A)/A。 */
export function compareBatches(a: BatchRecord, b: BatchRecord): BatchComparison {
  const sameTrace = checkSameTrace(a, b)
  const sameModelPrompt = checkSameModelPrompt(a, b)
  const sameConfigScale = checkSameConfigScale(a, b)
  const selfCompare = a.batch_id === b.batch_id
  const comparable = sameTrace.ok && sameModelPrompt.ok && sameConfigScale.ok

  const costA = a.results.proposed > 0 ? a.totals.totalTokens / a.results.proposed : null
  const costB = b.results.proposed > 0 ? b.totals.totalTokens / b.results.proposed : null
  const inputPerCallA = a.totals.calls > 0 ? a.totals.inputTokens / a.totals.calls : null
  const inputPerCallB = b.totals.calls > 0 ? b.totals.inputTokens / b.totals.calls : null
  const yieldA = a.anchors.attempted > 0 ? a.results.proposed / a.anchors.attempted : null
  const yieldB = b.anchors.attempted > 0 ? b.results.proposed / b.anchors.attempted : null
  const amplificationA = a.totals.outputTokens > 0 ? a.totals.inputTokens / a.totals.outputTokens : null
  const amplificationB = b.totals.outputTokens > 0 ? b.totals.inputTokens / b.totals.outputTokens : null

  const discardedA = discardedCounts(a)
  const discardedB = discardedCounts(b)
  const reasons = [...new Set([...discardedA.keys(), ...discardedB.keys()])].sort()

  const metrics: Record<CompareMetricKey, CompareMetric> = {
    calls: metric('calls', METRIC_LABELS.calls, METRIC_UNITS.calls, a.totals.calls, b.totals.calls),
    inputTokens: metric('inputTokens', METRIC_LABELS.inputTokens, METRIC_UNITS.inputTokens, a.totals.inputTokens, b.totals.inputTokens),
    outputTokens: metric('outputTokens', METRIC_LABELS.outputTokens, METRIC_UNITS.outputTokens, a.totals.outputTokens, b.totals.outputTokens),
    totalTokens: metric('totalTokens', METRIC_LABELS.totalTokens, METRIC_UNITS.totalTokens, a.totals.totalTokens, b.totals.totalTokens),
    costPerProposedCandidate: metric(
      'costPerProposedCandidate',
      METRIC_LABELS.costPerProposedCandidate,
      METRIC_UNITS.costPerProposedCandidate,
      costA,
      costB,
      'proposed=0 时无法计算。',
    ),
    inputPerCall: metric(
      'inputPerCall',
      METRIC_LABELS.inputPerCall,
      METRIC_UNITS.inputPerCall,
      inputPerCallA,
      inputPerCallB,
      'calls=0 时无法计算。',
    ),
    proposedYieldRate: metric(
      'proposedYieldRate',
      METRIC_LABELS.proposedYieldRate,
      METRIC_UNITS.proposedYieldRate,
      yieldA,
      yieldB,
      'anchors.attempted=0 时无法计算。',
    ),
    discardedTotal: metric(
      'discardedTotal',
      METRIC_LABELS.discardedTotal,
      METRIC_UNITS.discardedTotal,
      a.results.discarded.length,
      b.results.discarded.length,
    ),
    durationMs: metric('durationMs', METRIC_LABELS.durationMs, METRIC_UNITS.durationMs, a.durationMs, b.durationMs),
    inputAmplification: metric(
      'inputAmplification',
      METRIC_LABELS.inputAmplification,
      METRIC_UNITS.inputAmplification,
      amplificationA,
      amplificationB,
      'A/B 仅需各自 outputTokens>0；差值与变化率只在整个对比可归因（三项均为是）时给出。',
    ),
  }

  if (!comparable) {
    metrics.inputAmplification.diff = null
    metrics.inputAmplification.changeRate = null
  }

  const discardedByReason = reasons.map((reason) =>
    metric(
      `discarded.reason.${reason}`,
      `丢弃数（reason=${reason}）`,
      'count',
      discardedA.get(reason) ?? 0,
      discardedB.get(reason) ?? 0,
    ),
  )

  const warnings: CompareWarning[] = []
  if (selfCompare) {
    warnings.push({ code: 'self_compare', message: selfCompareNotice(a.batch_id) })
  }
  if (!sameTrace.ok) warnings.push({ code: 'cross_trace', message: CROSS_TRACE_NOTICE })
  if (!sameModelPrompt.ok) warnings.push({ code: 'model_or_prompt_changed', message: MODEL_PROMPT_NOTICE })
  if (!sameConfigScale.ok) warnings.push({ code: 'config_or_scale_changed', message: CONFIG_SCALE_NOTICE })

  return {
    a: summarize(a),
    b: summarize(b),
    selfCompare,
    comparability: {
      sameTrace,
      sameModelPrompt,
      sameConfigScale,
      comparable,
    },
    metrics,
    discardedByReason,
    warnings,
    disclaimer: COMPARE_DISCLAIMER,
  }
}
