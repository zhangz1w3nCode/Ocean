import { describe, expect, it } from 'vitest'
import { configHash, type BatchRecord } from '../run-batch'
import {
  COMPARE_DISCLAIMER,
  LIMIT_NOT_IN_CONFIG_HASH_NOTE,
  compareBatches,
  configDiffKeys,
} from '../run-compare'

const BASE_CONFIG = {
  enabled: true,
  providerId: 'p',
  model: 'm',
  promptVersion: 'v1',
  windowBefore: 3,
  windowAfter: 3,
  maxCandidatesPerRun: 5,
}

function batch(overrides: Partial<BatchRecord> = {}): BatchRecord {
  const config = overrides.config ?? BASE_CONFIG
  return {
    batch_id: 'batch-a',
    kind: 'extract',
    trace_id: 'trace-a',
    startedAt: '2026-12-30T00:00:00.000Z',
    finishedAt: '2026-12-30T00:00:01.000Z',
    durationMs: 1000,
    config,
    configHash: configHash(config),
    model: { providerId: 'p', model: 'm', promptVersion: 'v1' },
    anchors: { considered: 3, attempted: 2, skipped: [] },
    calls: [
      { anchor_id: 'a1', inputTokens: 50, outputTokens: 20, durationMs: 10 },
      { anchor_id: 'a2', inputTokens: 50, outputTokens: 20, durationMs: 10 },
    ],
    results: {
      proposed: 2,
      discarded: [{ candidate_id: 'c1', reason: 'evidence_quote_not_in_window' }],
      ephemeral: 0,
    },
    totals: { calls: 2, inputTokens: 100, outputTokens: 40, totalTokens: 140 },
    ...overrides,
  }
}

describe('run-compare 可比性判定', () => {
  it('三条全部相同 → 三档均判是，并显式说明 --limit 不在 configHash 里', () => {
    const result = compareBatches(batch(), batch({ batch_id: 'batch-b' }))
    expect(result.comparability.sameTrace.ok).toBe(true)
    expect(result.comparability.sameModelPrompt.ok).toBe(true)
    expect(result.comparability.sameConfigScale.ok).toBe(true)
    expect(result.comparability.comparable).toBe(true)
    expect(result.comparability.sameTrace.detail).toContain('是 ✓')
    expect(result.comparability.sameModelPrompt.detail).toContain('是 ✓')
    expect(result.comparability.sameConfigScale.detail).toContain('是 ✓')
    expect(result.comparability.sameConfigScale.detail).toContain(LIMIT_NOT_IN_CONFIG_HASH_NOTE)
  })

  it('同 trace 为否 → 明确标出跨 trace，仅供参考', () => {
    const result = compareBatches(batch(), batch({ batch_id: 'batch-b', trace_id: 'trace-b' }))
    expect(result.comparability.sameTrace.ok).toBe(false)
    expect(result.comparability.sameTrace.detail).toContain('否 ✗')
    expect(result.comparability.sameTrace.detail).toContain('跨 trace，仅供参考')
    expect(result.warnings.map((warning) => warning.code)).toContain('cross_trace')
    expect(result.metrics.inputAmplification.a).toBeCloseTo(2.5, 8)
    expect(result.metrics.inputAmplification.b).toBeCloseTo(2.5, 8)
    expect(result.metrics.inputAmplification.diff).toBeNull()
    expect(result.metrics.inputAmplification.changeRate).toBeNull()
  })

  it('同模型同提示词为否 → 指出模型/提示词变化，不可归因', () => {
    const result = compareBatches(
      batch(),
      batch({ batch_id: 'batch-b', model: { providerId: 'p', model: 'm2', promptVersion: 'v2' } }),
    )
    expect(result.comparability.sameModelPrompt.ok).toBe(false)
    expect(result.comparability.sameModelPrompt.detail).toContain('model 不同')
    expect(result.comparability.sameModelPrompt.detail).toContain('promptVersion 不同')
    expect(result.comparability.sameModelPrompt.detail).toContain('换了模型/提示词，不可归因')
  })

  it('同配置同规模为否 → 列出 config 差异键，并同时核对 attempted', () => {
    const configB = { ...BASE_CONFIG, windowBefore: 5, windowAfter: 5 }
    const result = compareBatches(batch(), batch({ batch_id: 'batch-b', config: configB }))
    expect(result.comparability.sameConfigScale.ok).toBe(false)
    expect(result.comparability.sameConfigScale.configHashSame).toBe(false)
    expect(result.comparability.sameConfigScale.attemptedSame).toBe(true)
    expect(result.comparability.sameConfigScale.configDiffKeys).toEqual([
      'config.windowAfter',
      'config.windowBefore',
    ])
    expect(result.comparability.sameConfigScale.detail).toContain('config.windowBefore')
    expect(result.comparability.sameConfigScale.detail).toContain('config.windowAfter')
    expect(result.metrics.inputAmplification.a).toBeCloseTo(2.5, 8)
    expect(result.metrics.inputAmplification.b).toBeCloseTo(2.5, 8)
    expect(result.metrics.inputAmplification.diff).toBeNull()
  })

  it('configHash 相同但 attempted 不同 → 仍判否，并说明 --limit 不进 configHash', () => {
    const result = compareBatches(
      batch(),
      batch({ batch_id: 'batch-b', anchors: { considered: 5, attempted: 4, skipped: [] } }),
    )
    expect(result.comparability.sameConfigScale.configHashSame).toBe(true)
    expect(result.comparability.sameConfigScale.attemptedSame).toBe(false)
    expect(result.comparability.sameConfigScale.ok).toBe(false)
    expect(result.comparability.sameConfigScale.detail).toContain('anchors.attempted 不同')
    expect(result.comparability.sameConfigScale.detail).toContain('--limit 不进 configHash')
  })

  it('configDiffKeys 递归列出嵌套键，数组按整体差异处理', () => {
    expect(configDiffKeys({ a: { b: 1 }, list: [1, 2] }, { a: { b: 2 }, list: [1, 3] })).toEqual([
      'config.a.b',
      'config.list',
    ])
  })
})

describe('run-compare 指标计算', () => {
  it('calls / tokens / duration 的差值与变化率符号正确', () => {
    const result = compareBatches(
      batch(),
      batch({
        batch_id: 'batch-b',
        durationMs: 1500,
        totals: { calls: 3, inputTokens: 150, outputTokens: 90, totalTokens: 240 },
      }),
    )
    expect(result.metrics.calls).toMatchObject({ a: 2, b: 3, diff: 1, changeRate: 0.5 })
    expect(result.metrics.inputTokens).toMatchObject({ a: 100, b: 150, diff: 50, changeRate: 0.5 })
    expect(result.metrics.outputTokens).toMatchObject({ a: 40, b: 90, diff: 50, changeRate: 1.25 })
    expect(result.metrics.totalTokens).toMatchObject({ a: 140, b: 240, diff: 100 })
    expect(result.metrics.totalTokens.changeRate).toBeCloseTo(100 / 140, 8)
    expect(result.metrics.durationMs).toMatchObject({ a: 1000, b: 1500, diff: 500, changeRate: 0.5 })
  })

  it('proposed=0 → 每候选成本为 null；calls=0 → 单次输入为 null', () => {
    const result = compareBatches(
      batch({
        results: { proposed: 0, discarded: [], ephemeral: 0 },
        totals: { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        anchors: { considered: 0, attempted: 0, skipped: [] },
      }),
      batch({
        batch_id: 'batch-b',
        results: { proposed: 1, discarded: [], ephemeral: 0 },
        totals: { calls: 1, inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        anchors: { considered: 1, attempted: 1, skipped: [] },
      }),
    )
    expect(result.metrics.costPerProposedCandidate).toMatchObject({
      a: null,
      b: 120,
      diff: null,
      changeRate: null,
    })
    expect(result.metrics.inputPerCall).toMatchObject({
      a: null,
      b: 100,
      diff: null,
      changeRate: null,
    })
    expect(result.metrics.proposedYieldRate).toMatchObject({
      a: null,
      b: 1,
      diff: null,
      changeRate: null,
    })
  })

  it('产出率 / 输入放大按公式计算，outputTokens=0 时放大比为 null', () => {
    const result = compareBatches(
      batch(),
      batch({
        batch_id: 'batch-b',
        anchors: { considered: 4, attempted: 4, skipped: [] },
        results: { proposed: 3, discarded: [], ephemeral: 0 },
        totals: { calls: 2, inputTokens: 200, outputTokens: 0, totalTokens: 200 },
      }),
    )
    expect(result.metrics.proposedYieldRate.a).toBe(1)
    expect(result.metrics.proposedYieldRate.b).toBe(0.75)
    expect(result.metrics.proposedYieldRate.diff).toBe(-0.25)
    expect(result.metrics.proposedYieldRate.changeRate).toBe(-0.25)
    expect(result.metrics.inputAmplification.a).toBeCloseTo(2.5, 8)
    expect(result.metrics.inputAmplification.b).toBeNull()
    expect(result.metrics.inputAmplification.diff).toBeNull()
  })

  it('丢弃数按 reason 分组，并覆盖只在单侧出现的 reason', () => {
    const result = compareBatches(
      batch(),
      batch({
        batch_id: 'batch-b',
        results: {
          proposed: 1,
          discarded: [
            { candidate_id: 'c1', reason: 'evidence_quote_not_in_window' },
            { candidate_id: 'c2', reason: 'low_confidence' },
          ],
          ephemeral: 0,
        },
      }),
    )
    expect(result.metrics.discardedTotal).toMatchObject({ a: 1, b: 2, diff: 1, changeRate: 1 })
    expect(result.discardedByReason.map((metric) => metric.key)).toEqual([
      'discarded.reason.evidence_quote_not_in_window',
      'discarded.reason.low_confidence',
    ])
    expect(result.discardedByReason[0]).toMatchObject({ a: 1, b: 1, diff: 0, changeRate: 0 })
    expect(result.discardedByReason[1]).toMatchObject({ a: 0, b: 1, diff: 1, changeRate: null })
  })

  it('自比仍允许，差值归零并给出友好提示', () => {
    const result = compareBatches(batch(), batch())
    expect(result.selfCompare).toBe(true)
    expect(result.metrics.totalTokens).toMatchObject({ a: 140, b: 140, diff: 0, changeRate: 0 })
    expect(result.warnings.some((warning) => warning.code === 'self_compare')).toBe(true)
    expect(result.disclaimer).toBe(COMPARE_DISCLAIMER)
  })
})

describe('run-compare JSON 结构', () => {
  it('序列化后包含可比性、指标、差值、丢弃分组与固定提示', () => {
    const result = JSON.parse(JSON.stringify(compareBatches(batch(), batch({ batch_id: 'batch-b' }))))
    expect(result).toMatchObject({
      a: { batchId: 'batch-a', traceId: 'trace-a' },
      b: { batchId: 'batch-b', traceId: 'trace-a' },
      selfCompare: false,
      comparability: {
        sameTrace: { ok: true },
        sameModelPrompt: { ok: true },
        sameConfigScale: { ok: true, configHashSame: true, attemptedSame: true },
        comparable: true,
      },
      metrics: {
        calls: { a: 2, b: 2, diff: 0, changeRate: 0 },
        totalTokens: { a: 140, b: 140, diff: 0, changeRate: 0 },
      },
      discardedByReason: [{ key: 'discarded.reason.evidence_quote_not_in_window', a: 1, b: 1 }],
      disclaimer: COMPARE_DISCLAIMER,
    })
  })
})
