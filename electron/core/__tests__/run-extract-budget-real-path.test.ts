// 输入预算护栏的「真实 extract 代码路径」覆盖（不是 dry-run / 单一函数单测）：
//   - 单条超大 tool_result（≥50 万字符）经真实 truncateEventContent 头尾截断；
//   - 窗口超 maxWindowChars 时按优先级丢弃并记 droppedSeqs；
//   - 丢完仍超预算 → extractTrace 以 skipReason=window_over_budget 跳过该锚点，且模型客户端 0 次调用。
//
// 现状说明：预算护栏（maxEventChars/droppedSeqs/skipReason=window_over_budget）目前只存在于
// feat/run-extract（PR #159 的 a6c8efb），尚未并入 feat-evolve-promote（本 PR 基线）。
// 因此本用例做特性探测：护栏不在基线时 skip 并打印原因；一旦并入基线即自动生效。
// 已用 a6c8efb 验证过本用例可通过（见报告）。
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as extractModule from '../run-extract'
import type { ExtractModelClient, ExtractModelRequest } from '../run-extract'
import { DEFAULT_EXTRACT_CONFIG, extractConfigPath } from '../run-extract-config'
import type { TraceEvent } from '../run-record'
import type { TraceAnchor } from '../run-anchor'
import { ingestTrace, writeTraceAnchors } from '../run-store'

const TRACE_ID = 'run-budget-real-path'
const MAX_EVENT_CHARS = 2000
const HEAD_CHARS = 1500
const TAIL_CHARS = 500
const MAX_WINDOW_CHARS = 1000

function hasBudgetGuard(): boolean {
  return typeof (extractModule as any).truncateEventContent === 'function'
    && Object.prototype.hasOwnProperty.call(DEFAULT_EXTRACT_CONFIG, 'maxEventChars')
}

function event(seq: number, overrides: Partial<TraceEvent> = {}): TraceEvent {
  return {
    trace_id: TRACE_ID,
    harness: 'codex',
    harness_version: 'test',
    project_root: '/tmp/ocean-budget',
    seq,
    ts: `2026-12-29T00:00:${String(seq).padStart(2, '0')}.000Z`,
    role: null,
    kind: 'message',
    tool: null,
    args_digest: null,
    status: 'ok',
    duration_ms: null,
    content: '',
    ...overrides,
  }
}

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-budget-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function writeConfig(): void {
  const file = extractConfigPath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    enabled: true,
    providerId: 'fake-provider',
    model: 'fake-model',
    temperature: 0,
    maxTokens: 512,
    windowBefore: 2,
    windowAfter: 1,
    maxCandidatesPerRun: 5,
    maxEventChars: MAX_EVENT_CHARS,
    headChars: HEAD_CHARS,
    tailChars: TAIL_CHARS,
    maxWindowChars: MAX_WINDOW_CHARS,
    // 故意放大 token 上限，确保唯一触发原因是 window_over_budget，而不是 token 粗估
    maxInputTokensEstimate: 1_000_000,
  }, null, 2))
}

describe('输入预算护栏（真实 extract 路径 + 假模型客户端）', () => {
  it('超大 tool_result 头尾截断 / 窗口超预算按优先级丢弃记 droppedSeqs / 丢完仍超 skipReason=window_over_budget 且客户端 0 调用', async (ctx) => {
    if (!hasBudgetGuard()) {
      // 基线（feat-evolve-promote）尚无预算护栏：跳过并打印原因，护栏并入后自动生效
      // eslint-disable-next-line no-console
      console.warn('[skip] 当前基线缺少输入预算护栏（maxEventChars / droppedSeqs / window_over_budget），见 PR #159 feat/run-extract')
      ctx.skip()
      return
    }

    const hugeTail = 'HUGE_RESULT_TAIL'
    const huge = 'X'.repeat(500_000) + hugeTail // 单条 tool_result ≥ 50 万字符
    const events: TraceEvent[] = [
      event(1, { role: 'user', content: '复现这个超长输出问题' }),
      event(2, { role: 'assistant', content: '先看一下日志' }),
      event(3, { kind: 'tool_call', role: 'assistant', tool: 'exec_command', content: 'cat big.log' }),
      event(4, { kind: 'tool_result', role: 'tool', tool: 'exec_command', status: 'failed', content: huge }),
      event(5, { kind: 'tool_result', role: 'tool', tool: 'exec_command', status: 'ok', content: 'Y'.repeat(3000) }),
    ]
    await ingestTrace(root, events)

    const anchor: TraceAnchor = {
      anchor_id: 'budget-anchor-1',
      trace_id: TRACE_ID,
      kind: 'tool_failure',
      startSeq: 4,
      endSeq: 4,
      evidenceSeqs: [4],
      ruleId: 'test-budget',
      detail: '超大 tool_result 触发输入预算',
    }
    writeTraceAnchors(root, TRACE_ID, [anchor])
    writeConfig()

    const calls: ExtractModelRequest[] = []
    const client: ExtractModelClient = {
      async complete(request) {
        calls.push(request)
        return { content: JSON.stringify({ claim: 'x', scope: '', evidence_quote: hugeTail, flags: {}, confidence: 0 }) }
      },
    }

    // 1) 直接调用真实 buildExtractPayload 观察截断后的正文与丢弃记录
    const payload = (extractModule as any).buildExtractPayload(anchor, events, {
      windowBefore: 2,
      windowAfter: 1,
      maxEventChars: MAX_EVENT_CHARS,
      headChars: HEAD_CHARS,
      tailChars: TAIL_CHARS,
      maxWindowChars: MAX_WINDOW_CHARS,
    })

    const hugeInPayload = payload.events.find((e: any) => e.seq === 4)
    expect(hugeInPayload, '超大的 failed tool_result 不应被丢弃（failed 永不丢）').toBeTruthy()
    expect(hugeInPayload.contentTruncated).toBe(true)
    expect(hugeInPayload.content.length).toBeLessThanOrEqual(MAX_EVENT_CHARS)
    // 头尾截断：保留尾部标记，且中间出现截断提示（不是简单 head-only）
    expect(hugeInPayload.content.endsWith(hugeTail)).toBe(true)
    expect(hugeInPayload.content.startsWith('X')).toBe(true)
    expect(hugeInPayload.content).toContain('truncated')

    // 2) 按优先级丢弃：tier1 tool_result(ok) 先丢，failed 绝不丢；丢完仍超预算
    const dropped: number[] = payload.droppedSeqs
    expect(dropped.length).toBeGreaterThan(0)
    expect(dropped).toContain(5) // tool_result status=ok → tier1 先丢
    expect(dropped).not.toContain(4) // failed 永不丢
    expect(payload.overWindowBudget).toBe(true)

    // 3) 真实 extractTrace：跳过该锚点，skipReason=window_over_budget，客户端 0 调用
    const result = await (extractModule as any).extractTrace(root, TRACE_ID, { client, anchorId: anchor.anchor_id })
    expect(result.calls).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.candidates).toHaveLength(0)
    expect(calls).toHaveLength(0)
    expect(result.payloads).toHaveLength(1)
    expect(result.payloads[0].skipReason).toBe('window_over_budget')
    expect(result.payloads[0].truncatedSeqs).toContain(4)
    expect(result.payloads[0].droppedSeqs).toContain(5)
    // 落盘：没有为被跳过的锚点写任何候选
    const candDir = path.join(root, '.ocean', 'candidates')
    const candFiles = fs.existsSync(candDir) ? fs.readdirSync(candDir).filter((n) => n.endsWith('.json')) : []
    expect(candFiles).toHaveLength(0)
  })
})
