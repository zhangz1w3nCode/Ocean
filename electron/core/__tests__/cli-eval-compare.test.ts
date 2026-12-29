import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import { configHash } from '../run-batch'

/**
 * ocean eval compare CLI 子进程回归。ocean.ts 入口直接调用 main()，不能 import；
 * 依赖 build:electron 产物（electron/dist/bin/ocean.js），不存在时整组跳过。
 */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)

const ROOT_CONFIG = {
  enabled: true,
  providerId: 'fake',
  model: 'fake-model',
  promptVersion: 'extract-v1',
  windowBefore: 3,
  windowAfter: 3,
  maxCandidatesPerRun: 5,
}

function run(project: string, args: string[]) {
  const result = spawnSync(process.execPath, [CLI, '--root', project, ...args], {
    cwd: project,
    encoding: 'utf-8',
    input: '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function writeBatch(
  project: string,
  id: string,
  options: {
    traceId?: string
    config?: Record<string, unknown>
    inputTokens: number
    outputTokens: number
    totalTokens: number
    attempts?: number
    proposed?: number
    discarded?: string[]
  },
): void {
  const config = options.config ?? ROOT_CONFIG
  const attempts = options.attempts ?? 2
  const proposed = options.proposed ?? 1
  const discarded = options.discarded ?? ['evidence_quote_not_in_window']
  const batch = {
    batch_id: id,
    kind: 'extract',
    trace_id: options.traceId ?? 'trace-compare',
    startedAt: '2026-12-30T00:00:00.000Z',
    finishedAt: '2026-12-30T00:00:01.000Z',
    durationMs: 1000,
    config,
    configHash: configHash(config),
    model: { providerId: 'fake', model: 'fake-model', promptVersion: 'extract-v1' },
    anchors: { considered: attempts, attempted: attempts, skipped: [] },
    calls: Array.from({ length: attempts }, (_, index) => ({
      anchor_id: `anchor-${index + 1}`,
      inputTokens: Math.floor(options.inputTokens / Math.max(1, attempts)),
      outputTokens: Math.floor(options.outputTokens / Math.max(1, attempts)),
      durationMs: 10,
    })),
    results: {
      proposed,
      discarded: discarded.map((reason, index) => ({ candidate_id: `cand-${index + 1}`, reason })),
      ephemeral: 0,
    },
    totals: {
      calls: attempts,
      inputTokens: options.inputTokens,
      outputTokens: options.outputTokens,
      totalTokens: options.totalTokens,
    },
  }
  const dir = path.join(project, '.ocean', 'eval', 'batches')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(batch, null, 2) + '\n', 'utf-8')
}

describe.skipIf(!CLI_EXISTS)('CLI eval compare 契约', () => {
  let project: string

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-compare-'))
  })

  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('同 trace 不同 window：判定同配置为否、列出差异键、input 增大，并带固定提示', () => {
    const configB = { ...ROOT_CONFIG, windowBefore: 5, windowAfter: 5 }
    writeBatch(project, 'batch-window3', { inputTokens: 1200, outputTokens: 300, totalTokens: 1500 })
    writeBatch(project, 'batch-window5', {
      config: configB,
      inputTokens: 1800,
      outputTokens: 320,
      totalTokens: 2120,
    })

    const result = run(project, ['eval', 'compare', 'batch-window3', 'batch-window5'])
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('1. 同 trace：是 ✓')
    expect(result.stdout).toContain('2. 同模型同提示词：是 ✓')
    expect(result.stdout).toContain('3. 同配置同规模：否 ✗')
    expect(result.stdout).toContain('config.windowAfter')
    expect(result.stdout).toContain('config.windowBefore')
    expect(result.stdout).toContain('--limit 不进 configHash')
    expect(result.stdout).toContain('inputTokens')
    expect(result.stdout).toContain('1,200')
    expect(result.stdout).toContain('1,800')
    expect(result.stdout).toContain('+600')
    expect(result.stdout).toContain('+50.0%')
    expect(result.stdout.trimEnd().endsWith('本对比只反映成本与产出量，不含质量判断：记录里没有人工评分或对错标签。')).toBe(true)
  })

  it('跨 trace：输出「跨 trace，仅供参考」', () => {
    writeBatch(project, 'batch-trace-a', { traceId: 'trace-a', inputTokens: 1000, outputTokens: 100, totalTokens: 1100 })
    writeBatch(project, 'batch-trace-b', { traceId: 'trace-b', inputTokens: 800, outputTokens: 80, totalTokens: 880 })
    const result = run(project, ['eval', 'compare', 'batch-trace-a', 'batch-trace-b'])
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('同 trace：否 ✗')
    expect(result.stdout).toContain('跨 trace，仅供参考')
    expect(result.stdout).toContain('-200')
    expect(result.stdout).toContain('-20.0%')
  })

  it('--json 输出可复用结构，包含可比性、指标、差值与固定提示', () => {
    writeBatch(project, 'batch-json-a', { inputTokens: 100, outputTokens: 20, totalTokens: 120 })
    writeBatch(project, 'batch-json-b', { inputTokens: 200, outputTokens: 40, totalTokens: 240 })
    const result = run(project, ['eval', 'compare', 'batch-json-a', 'batch-json-b', '--json'])
    expect(result.code, result.stderr).toBe(0)
    const comparison = JSON.parse(result.stdout)
    expect(comparison).toMatchObject({
      a: { batchId: 'batch-json-a', traceId: 'trace-compare' },
      b: { batchId: 'batch-json-b', traceId: 'trace-compare' },
      selfCompare: false,
      comparability: {
        sameTrace: { ok: true },
        sameModelPrompt: { ok: true },
        sameConfigScale: { ok: true, configHashSame: true, attemptedSame: true },
        comparable: true,
      },
      metrics: {
        inputTokens: { a: 100, b: 200, diff: 100, changeRate: 1 },
        totalTokens: { a: 120, b: 240, diff: 120, changeRate: 1 },
      },
      discardedByReason: [{
        key: 'discarded.reason.evidence_quote_not_in_window',
        a: 1,
        b: 1,
        diff: 0,
        changeRate: 0,
      }],
    })
    expect(comparison.metrics.calls).toMatchObject({ a: 2, b: 2, diff: 0, changeRate: 0 })
    expect(comparison.disclaimer).toBe('本对比只反映成本与产出量，不含质量判断：记录里没有人工评分或对错标签。')
  })

  it('自比仍允许并提示；不存在的 batch 明确报错且带 batch_id', () => {
    writeBatch(project, 'batch-self', { inputTokens: 100, outputTokens: 20, totalTokens: 120 })
    const self = run(project, ['eval', 'compare', 'batch-self', 'batch-self'])
    expect(self.code, self.stderr).toBe(0)
    expect(self.stdout).toContain('本次为自比')

    const missing = run(project, ['eval', 'compare', 'batch-missing', 'batch-self'])
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain('batch-missing')
    expect(missing.stderr).toContain('批次记录不存在或无法解析')

    fs.writeFileSync(
      path.join(project, '.ocean', 'eval', 'batches', 'batch-malformed.json'),
      JSON.stringify({ batch_id: 'batch-malformed', trace_id: 'trace-compare' }) + '\n',
      'utf-8',
    )
    const malformed = run(project, ['eval', 'compare', 'batch-malformed', 'batch-self'])
    expect(malformed.code).toBe(1)
    expect(malformed.stderr).toContain('batch-malformed')
    expect(malformed.stderr).toContain('批次记录不存在或无法解析')
  })
})
