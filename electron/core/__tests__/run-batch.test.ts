import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  BATCH_ID_RE,
  batchesDir,
  buildBatch,
  configHash,
  listBatches,
  makeBatchId,
  readBatch,
  stableStringify,
  writeBatch,
  type BatchTiming,
  type BatchRecord,
} from '../run-batch'
import type { ExtractTraceResult } from '../run-extract'

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-run-batch-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

const TIMING: BatchTiming = {
  startedAt: '2026-12-29T10:00:00.000Z',
  finishedAt: '2026-12-29T10:00:01.250Z',
  durationMs: 1250,
}

const BASE_CONFIG = {
  enabled: true,
  providerId: 'fake-provider',
  model: 'fake-model',
  temperature: 0,
  maxTokens: 1024,
  windowBefore: 3,
  windowAfter: 3,
  maxCandidatesPerRun: 5,
}

function fakeResult(overrides: Partial<ExtractTraceResult> = {}): ExtractTraceResult {
  return {
    trace_id: 'run-batch-fixture',
    enabled: true,
    dry_run: false,
    providerId: 'fake-provider',
    model: 'fake-model',
    modelSource: 'setting',
    providerName: 'Fake',
    providerDefaultModel: 'fake-model',
    promptVersion: 'extract-v1',
    temperature: 0,
    maxTokens: 1024,
    window: { before: 3, after: 3 },
    maxCandidatesPerRun: 5,
    totalAnchors: 2,
    selectedAnchors: 2,
    calls: 1,
    callDetails: [{ anchor_id: 'anchor-call', inputTokens: 11, outputTokens: 4, durationMs: 7 }],
    payloads: [],
    candidates: [],
    errors: [],
    usage: { callsWithUsage: 1, inputTokens: 11, outputTokens: 4, totalTokens: 15 },
    ...overrides,
  }
}

function candidate(partial: Record<string, unknown>): any {
  return {
    trace_id: 'run-batch-fixture',
    anchor_id: 'anchor-call',
    type: 'knowledge',
    claim: 'c',
    scope: 's',
    evidence: { seq: 1, quote: 'q' },
    model: { providerId: 'p', model: 'm', promptVersion: 'v', temperature: 0 },
    flags: {},
    confidence: 0.5,
    ...partial,
  }
}

describe('run-batch 结构 / configHash', () => {
  it('写出的 batch 结构与字段口径正确', () => {
    const result = fakeResult({
      candidates: [
        candidate({ candidate_id: 'cand-1', status: 'proposed' }),
        candidate({ candidate_id: 'cand-2', status: 'discarded', discardReason: 'evidence_quote_not_in_window' }),
        candidate({ candidate_id: 'cand-3', status: 'discarded', ephemeral: true, discardReason: 'ephemeral_observation' }),
      ],
    })
    const batch = buildBatch(result, BASE_CONFIG, TIMING)

    expect(batch.kind).toBe('extract')
    expect(batch.trace_id).toBe('run-batch-fixture')
    expect(batch.startedAt).toBe(TIMING.startedAt)
    expect(batch.finishedAt).toBe(TIMING.finishedAt)
    expect(batch.durationMs).toBe(1250)
    expect(batch.model).toEqual({ providerId: 'fake-provider', model: 'fake-model', promptVersion: 'extract-v1', source: 'setting' })
    expect(batch.anchors).toEqual({ considered: 2, attempted: 1, skipped: [] })
    expect(batch.calls).toEqual([{ anchor_id: 'anchor-call', inputTokens: 11, outputTokens: 4, durationMs: 7 }])
    expect(batch.results.proposed).toBe(1)
    expect(batch.results.discarded.map((item) => item.candidate_id)).toEqual(['cand-2', 'cand-3'])
    expect(batch.results.discarded[0].reason).toBe('evidence_quote_not_in_window')
    expect(batch.results.ephemeral).toBe(1)
    expect(batch.totals).toEqual({ calls: 1, inputTokens: 11, outputTokens: 4, totalTokens: 15 })
    expect(batch.configHash).toBe(configHash(BASE_CONFIG))

    const written = writeBatch(root, batch)
    expect(written.written).toBe(true)
    const onDisk = JSON.parse(fs.readFileSync(written.path, 'utf-8'))
    expect(Object.keys(onDisk)).toEqual([
      'batch_id', 'kind', 'trace_id', 'startedAt', 'finishedAt', 'durationMs',
      'config', 'configHash', 'model', 'anchors', 'calls', 'results', 'totals',
    ])
    expect(onDisk).toMatchObject({
      batch_id: batch.batch_id,
      kind: 'extract',
      trace_id: 'run-batch-fixture',
      configHash: batch.configHash,
    })
    expect(readBatch(root, batch.batch_id)).toEqual(batch)
  })

  it('configHash 对同配置（不同键顺序）稳定，对改动敏感', () => {
    const a = { windowBefore: 3, nested: { z: 1, a: 2 }, windowAfter: 3 }
    const b = { windowAfter: 3, windowBefore: 3, nested: { a: 2, z: 1 } }
    expect(stableStringify(a)).toBe(stableStringify(b))
    expect(configHash(a)).toBe(configHash(b))
    expect(configHash(a)).toMatch(/^[0-9a-f]{12}$/)
    expect(configHash({ ...a, windowBefore: 4 })).not.toBe(configHash(a))
    // 预算字段被纳入泛型快照后，hash 会随字段变化
    expect(configHash({ ...a, maxInputTokensEstimate: 8000 })).not.toBe(configHash(a))
  })

  it('泛型快照：带预算字段的 config 原样落盘，不依赖基座字段', () => {
    const config = {
      ...BASE_CONFIG,
      maxEventChars: 8000,
      headChars: 6000,
      tailChars: 2000,
      maxWindowChars: 12000,
      maxInputTokensEstimate: 8000,
    }
    const batch = buildBatch(fakeResult(), config, TIMING)
    expect(batch.config).toEqual(config)
    expect((batch.config as any).maxInputTokensEstimate).toBe(8000)
    expect(batch.configHash).toBe(configHash(config))
  })
})

describe('run-batch calls / skipped 口径', () => {
  it('calls 只含真实调用；skip 锚点（存在 reason）不进 calls', () => {
    const result = fakeResult({
      selectedAnchors: 2,
      callDetails: [{ anchor_id: 'anchor-call', inputTokens: 11, outputTokens: 4, durationMs: 7 }],
      payloads: [
        { anchor_id: 'anchor-skip', skipReason: 'fake_skip_reason' } as any,
        { anchor_id: 'anchor-call' } as any,
      ],
    })
    const batch = buildBatch(result, BASE_CONFIG, TIMING)
    expect(batch.anchors.skipped).toEqual([{ anchor_id: 'anchor-skip', reason: 'fake_skip_reason' }])
    expect(batch.calls.map((call) => call.anchor_id)).toEqual(['anchor-call'])
    expect(batch.calls.some((call) => call.anchor_id === 'anchor-skip')).toBe(false)
    expect(batch.anchors.attempted).toBe(1)
    // considered = attempted + skipped
    expect(batch.anchors.considered).toBe(batch.anchors.attempted + batch.anchors.skipped.length)
  })

  it('基座没有 skipReason 时 skipped 为空，calls 与 usage 一致', () => {
    const result = fakeResult({
      payloads: [{ anchor_id: 'anchor-call' } as any],
    })
    const batch = buildBatch(result, BASE_CONFIG, TIMING)
    expect(batch.anchors.skipped).toEqual([])
    const sumIn = batch.calls.reduce((n, call) => n + call.inputTokens, 0)
    const sumOut = batch.calls.reduce((n, call) => n + call.outputTokens, 0)
    expect(sumIn).toBe(batch.totals.inputTokens)
    expect(sumOut).toBe(batch.totals.outputTokens)
    expect(batch.totals.calls).toBe(batch.calls.length)
  })
})

describe('run-batch append-only / 查询', () => {
  it('同 batch_id 不覆盖：第二次写入返回 written=false 且文件不变', () => {
    const batch = buildBatch(fakeResult(), BASE_CONFIG, TIMING)
    const first = writeBatch(root, batch)
    expect(first.written).toBe(true)
    const original = fs.readFileSync(first.path, 'utf-8')

    const second = writeBatch(root, { ...batch, trace_id: 'changed-run' } as BatchRecord)
    expect(second.written).toBe(false)
    expect(second.reason).toBe('exists')
    expect(second.path).toBe(first.path)
    expect(fs.readFileSync(first.path, 'utf-8')).toBe(original)
    expect(JSON.parse(original).trace_id).toBe('run-batch-fixture')
  })

  it('列表按 finishedAt 倒序，支持 --trace 过滤与 --limit', () => {
    const mk = (startedAt: string, finishedAt: string, traceId = 'run-batch-fixture'): BatchRecord => {
      const result = fakeResult({ trace_id: traceId })
      return buildBatch(result, BASE_CONFIG, { startedAt, finishedAt, durationMs: 1 })
    }
    writeBatch(root, mk('2026-12-29T10:00:00.000Z', '2026-12-29T10:00:03.000Z'))
    writeBatch(root, mk('2026-12-29T10:00:01.000Z', '2026-12-29T10:00:01.000Z'))
    writeBatch(root, mk('2026-12-29T10:00:02.000Z', '2026-12-29T10:00:02.000Z', 'run-other'))

    const all = listBatches(root)
    expect(all.map((batch) => batch.finishedAt)).toEqual([
      '2026-12-29T10:00:03.000Z',
      '2026-12-29T10:00:02.000Z',
      '2026-12-29T10:00:01.000Z',
    ])
    expect(listBatches(root, { limit: 2 })).toHaveLength(2)
    const filtered = listBatches(root, { traceId: 'run-other' })
    expect(filtered).toHaveLength(1)
    expect(filtered[0].trace_id).toBe('run-other')
  })

  it('坏文件容错：坏 JSON / 缺字段 / 非 batch 文件都被跳过', () => {
    const good = buildBatch(fakeResult(), BASE_CONFIG, TIMING)
    const written = writeBatch(root, good)
    const dir = batchesDir(root)
    fs.writeFileSync(path.join(dir, 'batch-brokenjson.json'), '{ not json')
    fs.writeFileSync(path.join(dir, 'batch-nofields.json'), JSON.stringify({ foo: 1 }))
    fs.writeFileSync(path.join(dir, 'batch-notjson.txt'), 'ignore')
    fs.writeFileSync(path.join(dir, 'not-a-batch.json'), JSON.stringify(good))

    const listed = listBatches(root)
    expect(listed).toHaveLength(1)
    expect(listed[0].batch_id).toBe(good.batch_id)
    expect(readBatch(root, 'batch-brokenjson')).toBeNull()
    expect(readBatch(root, 'batch-nofields')).toBeNull()
    expect(readBatch(root, 'not-a-batch')).toBeNull()
    expect(fs.existsSync(written.path)).toBe(true)
  })
})

describe('run-batch batch_id', () => {
  it('batch- 前缀 + 稳定生成 + 通过正则', () => {
    const hash = configHash(BASE_CONFIG)
    const id = makeBatchId('run-batch-fixture', TIMING.startedAt, hash)
    expect(id).toBe(makeBatchId('run-batch-fixture', TIMING.startedAt, hash))
    expect(BATCH_ID_RE.test(id)).toBe(true)
    expect(BATCH_ID_RE.test('not-a-batch')).toBe(false)
    expect(BATCH_ID_RE.test('batch-../escape')).toBe(false)
  })
})

describe('batch.model.source', () => {
  it('三取值 cli / setting / default 原样落盘', () => {
    for (const source of ['cli', 'setting', 'default'] as const) {
      const batch = buildBatch(fakeResult({ modelSource: source }), BASE_CONFIG, TIMING)
      expect(batch.model.source).toBe(source)
    }
  })

  it('task（PR9 预留）类型也可落盘', () => {
    const batch = buildBatch(fakeResult({ modelSource: 'task' }), BASE_CONFIG, TIMING)
    expect(batch.model.source).toBe('task')
  })
})
