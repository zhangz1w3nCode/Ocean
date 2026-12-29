import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * ocean eval CLI 子进程回归。ocean.ts 入口直接调用 main()，不能 import；
 * 与 cli-reference.test.ts 一样依赖 build:electron 产物，不存在时整组跳过。
 */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)
const fixtures = path.join(__dirname, 'fixtures')

const projects: string[] = []

const root = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-run-cli-'))
  projects.push(dir)
  fs.mkdirSync(path.join(dir, '.ocean'), { recursive: true })
  return dir
}

const run = (project: string, args: string[], input?: string) => {
  const r = spawnSync(process.execPath, [CLI, '--root', project, ...args], {
    cwd: project,
    encoding: 'utf-8',
    input,
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

afterEach(() => {
  for (const project of projects.splice(0)) fs.rmSync(project, { recursive: true, force: true })
})

describe.skipIf(!CLI_EXISTS)('ocean eval trace（子进程）', () => {
  it('ingest → list → show，重复 ingest 幂等，list 的 --json 是数组', () => {
    const project = root()
    const file = path.join(fixtures, 'run-codex.jsonl')
    const first = run(project, ['eval', 'trace', 'ingest', file, '--json'])
    expect(first.code).toBe(0)
    const firstJson = JSON.parse(first.stdout)
    expect(firstJson).toMatchObject({ harness: 'codex', trace_id: 'codex-fixture-run', added: 7, damaged: 0 })

    const second = run(project, ['eval', 'trace', 'ingest', file, '--json'])
    expect(second.code).toBe(0)
    expect(JSON.parse(second.stdout)).toMatchObject({ added: 0, skipped: 7, total: 7 })

    const list = run(project, ['eval', 'trace', 'list', '--json'])
    expect(list.code).toBe(0)
    const runs = JSON.parse(list.stdout)
    expect(Array.isArray(runs)).toBe(true)
    expect(runs).toHaveLength(1)
    expect(runs[0].event_count).toBe(7)

    const show = run(project, ['eval', 'trace', 'show', 'codex-fixture-run', '--json', '--limit', '2'])
    expect(show.code).toBe(0)
    const detail = JSON.parse(show.stdout)
    expect(detail.events.map((event: any) => event.seq)).toEqual([6, 7])
    expect(detail.meta.event_count).toBe(7)
  })

  it('scan 目录 → 两个 trace；--harness 与 auto 识别都可用', () => {
    const project = root()
    const scanDir = path.join(project, 'sessions')
    fs.mkdirSync(scanDir, { recursive: true })
    fs.copyFileSync(path.join(fixtures, 'run-codex.jsonl'), path.join(scanDir, 'a.jsonl'))
    fs.copyFileSync(path.join(fixtures, 'run-pi.jsonl'), path.join(scanDir, 'b.jsonl'))
    fs.writeFileSync(path.join(scanDir, 'ignored.txt'), 'not a session')

    const scanned = run(project, ['eval', 'trace', 'scan', '--dir', scanDir, '--json'])
    expect(scanned.code).toBe(0)
    const results = JSON.parse(scanned.stdout)
    expect(results).toHaveLength(2)
    expect(results.map((item: any) => item.harness).sort()).toEqual(['codex', 'pi'])

    const list = run(project, ['eval', 'trace', 'list', '--json'])
    expect(JSON.parse(list.stdout)).toHaveLength(2)

    const again = run(project, ['eval', 'trace', 'scan', '--dir', scanDir, '--json'])
    expect(JSON.parse(again.stdout).every((item: any) => item.added === 0)).toBe(true)
  })

  it('stdin ingest 与 --since 过滤', () => {
    const project = root()
    const stdin = run(project, ['eval', 'trace', 'ingest', '-', '--json'], fs.readFileSync(path.join(fixtures, 'run-pi.jsonl'), 'utf-8'))
    expect(stdin.code).toBe(0)
    expect(JSON.parse(stdin.stdout)).toMatchObject({ harness: 'pi', trace_id: 'pi-fixture-run', added: 6 })

    const scanDir = path.join(project, 'sessions')
    fs.mkdirSync(scanDir, { recursive: true })
    const oldFile = path.join(scanDir, 'old.jsonl')
    const newFile = path.join(scanDir, 'new.jsonl')
    fs.copyFileSync(path.join(fixtures, 'run-codex.jsonl'), oldFile)
    fs.copyFileSync(path.join(fixtures, 'run-pi.jsonl'), newFile)
    fs.utimesSync(oldFile, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))

    const since = run(project, ['eval', 'trace', 'scan', '--dir', scanDir, '--since', '2026-01-01', '--json'])
    expect(since.code).toBe(0)
    expect(JSON.parse(since.stdout)).toHaveLength(1)
    expect(JSON.parse(since.stdout)[0].harness).toBe('pi')
  })

  it('auto 识别失败的输入返回用法错误且不写 runs', () => {
    const project = root()
    const bad = path.join(project, 'bad.jsonl')
    fs.writeFileSync(bad, '{"type":"message"}\n')
    const r = run(project, ['eval', 'trace', 'ingest', bad, '--json'])
    expect(r.code).toBe(2)
    expect(fs.existsSync(path.join(project, '.ocean', 'traces'))).toBe(false)
  })
})

describe.skipIf(!CLI_EXISTS)('ocean eval trace anchor（子进程）', () => {
  it('anchor → anchors：默认幂等、--force 重算 id 稳定、anchors.jsonl 每行合法 JSON', () => {
    const project = root()
    const ingested = run(project, ['eval', 'trace', 'ingest', path.join(fixtures, 'run-codex.jsonl'), '--json'])
    expect(ingested.code).toBe(0)

    const eventsFile = path.join(project, '.ocean', 'traces', 'codex-fixture-run', 'events.jsonl')
    const eventsBefore = fs.readFileSync(eventsFile, 'utf-8')

    const first = run(project, ['eval', 'trace', 'anchor', 'codex-fixture-run', '--json'])
    expect(first.code).toBe(0)
    const firstJson = JSON.parse(first.stdout)
    expect(firstJson).toMatchObject({ trace_id: 'codex-fixture-run', written: true, total: 1, damaged_events: 0 })
    expect(firstJson.counts.tool_failure).toBe(1)
    expect(firstJson.anchors).toHaveLength(1)
    const ids = firstJson.anchors.map((anchor: any) => anchor.anchor_id)

    const second = run(project, ['eval', 'trace', 'anchor', 'codex-fixture-run', '--json'])
    expect(second.code).toBe(0)
    const secondJson = JSON.parse(second.stdout)
    expect(secondJson.written).toBe(false)
    expect(secondJson.anchors.map((anchor: any) => anchor.anchor_id)).toEqual(ids)

    const forced = run(project, ['eval', 'trace', 'anchor', 'codex-fixture-run', '--force', '--json'])
    expect(forced.code).toBe(0)
    const forcedJson = JSON.parse(forced.stdout)
    expect(forcedJson.written).toBe(true)
    expect(forcedJson.anchors.map((anchor: any) => anchor.anchor_id)).toEqual(ids)

    const listed = run(project, ['eval', 'trace', 'anchors', '--json'])
    expect(listed.code).toBe(0)
    expect(Array.isArray(JSON.parse(listed.stdout))).toBe(true)
    expect(JSON.parse(listed.stdout).map((anchor: any) => anchor.anchor_id)).toEqual(ids)

    const one = run(project, ['eval', 'trace', 'anchors', 'codex-fixture-run', '--json'])
    expect(one.code).toBe(0)
    expect(JSON.parse(one.stdout)).toHaveLength(1)

    const lines = fs.readFileSync(path.join(project, '.ocean', 'traces', 'codex-fixture-run', 'anchors.jsonl'), 'utf-8')
      .trim().split(/\n/)
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow()
    expect(fs.readFileSync(eventsFile, 'utf-8')).toBe(eventsBefore)
  })

  it('无锚点时 anchors --json 返回空数组；--all --since 过滤后也是空数组', () => {
    const project = root()
    const session = path.join(project, 'quiet.jsonl')
    fs.writeFileSync(session, [
      JSON.stringify({ timestamp: '2026-12-29T00:00:00.000Z', type: 'session_meta', payload: { id: 'quiet-run', cwd: '/tmp', cli_version: 'test' } }),
      JSON.stringify({ timestamp: '2026-12-29T00:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] } }),
      JSON.stringify({ timestamp: '2026-12-29T00:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '你好，有什么可以帮你？' }] } }),
      '',
    ].join('\n'))
    expect(run(project, ['eval', 'trace', 'ingest', session, '--json']).code).toBe(0)
    expect(run(project, ['eval', 'trace', 'anchor', 'quiet-run', '--json']).code).toBe(0)

    const anchors = run(project, ['eval', 'trace', 'anchors', '--json'])
    expect(anchors.code).toBe(0)
    expect(JSON.parse(anchors.stdout)).toEqual([])

    const filtered = run(project, ['eval', 'trace', 'anchor', '--all', '--since', '2099-01-01', '--json'])
    expect(filtered.code).toBe(0)
    expect(JSON.parse(filtered.stdout)).toEqual([])

    const emptyProject = root()
    const canary = run(emptyProject, ['eval', 'trace', 'anchors', '--json'])
    expect(canary.code).toBe(0)
    expect(Array.isArray(JSON.parse(canary.stdout))).toBe(true)
    expect(JSON.parse(canary.stdout)).toEqual([])
  })
})

describe.skipIf(!CLI_EXISTS)('ocean eval trace extract / candidate（子进程）', () => {
  it('--dry-run 只输出 payload 摘要，不调用模型、不写候选', () => {
    const project = root()
    expect(run(project, ['eval', 'trace', 'ingest', path.join(fixtures, 'run-codex.jsonl'), '--json']).code).toBe(0)
    expect(run(project, ['eval', 'trace', 'anchor', 'codex-fixture-run', '--json']).code).toBe(0)

    const settingDir = path.join(project, '.ocean', 'setting')
    fs.mkdirSync(settingDir, { recursive: true })
    fs.writeFileSync(path.join(settingDir, 'extract.json'), JSON.stringify({
      enabled: true,
      providerId: 'cli-test',
      model: 'cli-test-model',
      temperature: 0,
      maxTokens: 256,
      windowBefore: 3,
      windowAfter: 3,
      maxCandidatesPerRun: 5,
    }))

    const dry = run(project, ['eval', 'trace', 'extract', 'codex-fixture-run', '--dry-run', '--json'])
    expect(dry.code).toBe(0)
    const result = JSON.parse(dry.stdout)
    expect(result.calls).toBe(0)
    expect(result.payloads).toHaveLength(1)
    expect(result.candidates).toEqual([])
    expect(result.providerId).toBe('cli-test')
    expect(result.model).toBe('cli-test-model')
    expect(fs.existsSync(path.join(project, '.ocean', 'candidates'))).toBe(false)
    // dry-run 不落批次记录
    expect(fs.existsSync(path.join(project, '.ocean', 'eval', 'batches'))).toBe(false)
  })

  it('candidate list / show 可读；--trace 过滤；非法 candidate_id 报错', () => {
    const project = root()
    const candidatesDir = path.join(project, '.ocean', 'candidates')
    fs.mkdirSync(candidatesDir, { recursive: true })
    const id = 'cand-0123456789abcdef'
    fs.writeFileSync(path.join(candidatesDir, `${id}.json`), JSON.stringify({
      candidate_id: id,
      trace_id: 'run-x',
      anchor_id: 'anchor-x',
      type: 'knowledge',
      claim: 'claim',
      scope: 'scope',
      evidence: { seq: 1, quote: 'q' },
      model: { providerId: 'p', model: 'm', promptVersion: 'abc123', temperature: 0 },
      status: 'proposed',
    }, null, 2))

    const all = run(project, ['eval', 'candidate', 'list', '--json'])
    expect(all.code).toBe(0)
    expect(JSON.parse(all.stdout)).toHaveLength(1)

    const filtered = run(project, ['eval', 'candidate', 'list', '--trace', 'run-x', '--json'])
    expect(filtered.code).toBe(0)
    expect(JSON.parse(filtered.stdout).map((c: any) => c.candidate_id)).toEqual([id])

    const none = run(project, ['eval', 'candidate', 'list', '--trace', 'run-y', '--json'])
    expect(none.code).toBe(0)
    expect(JSON.parse(none.stdout)).toEqual([])

    const one = run(project, ['eval', 'candidate', 'show', id, '--json'])
    expect(one.code).toBe(0)
    expect(JSON.parse(one.stdout)).toMatchObject({ candidate_id: id, type: 'knowledge' })

    const bad = run(project, ['eval', 'candidate', 'show', '../escape', '--json'])
    expect(bad.code).toBe(1)
    expect(bad.stderr).toContain('非法的 candidate_id')
  })

  it('candidates 默认只显示 proposed；--include-discarded / --include-ephemeral 可放开', () => {
    const project = root()
    const candidatesDir = path.join(project, '.ocean', 'candidates')
    fs.mkdirSync(candidatesDir, { recursive: true })
    const write = (id: string, status: 'proposed' | 'discarded', ephemeral: boolean): void => {
      fs.writeFileSync(path.join(candidatesDir, `${id}.json`), JSON.stringify({
        candidate_id: id,
        trace_id: 'run-x',
        anchor_id: `anchor-${id.slice(-4)}`,
        type: 'memory',
        claim: '测试结果为 34 个通过',
        scope: 'repo',
        evidence: { seq: 1, quote: 'q' },
        model: { providerId: 'p', model: 'm', promptVersion: 'abc123', temperature: 0 },
        status,
        ephemeral,
        ...(status === 'discarded' && !ephemeral ? { discardReason: 'evidence_quote_not_in_window' } : {}),
        ...(ephemeral ? { discardReason: 'ephemeral_observation' } : {}),
      }, null, 2))
    }
    const proposedId = 'cand-1111111111111111'
    const discardedId = 'cand-2222222222222222'
    const ephemeralId = 'cand-3333333333333333'
    write(proposedId, 'proposed', false)
    write(discardedId, 'discarded', false)
    write(ephemeralId, 'discarded', true)

    const ids = (args: string[]): string[] => {
      const r = run(project, ['eval', 'candidate', 'list', ...args, '--json'])
      expect(r.code).toBe(0)
      return JSON.parse(r.stdout).map((candidate: any) => candidate.candidate_id)
    }

    expect(ids([])).toEqual([proposedId])
    expect(ids(['--include-discarded'])).toEqual([proposedId, discardedId, ephemeralId])
    expect(ids(['--include-ephemeral'])).toEqual([proposedId, ephemeralId])
    expect(ids(['--include-discarded', '--include-ephemeral'])).toEqual([proposedId, discardedId, ephemeralId])
  })

  it('没有锚点时 extract 报错且不写候选', () => {
    const project = root()
    expect(run(project, ['eval', 'trace', 'ingest', path.join(fixtures, 'run-codex.jsonl'), '--json']).code).toBe(0)
    const settingDir = path.join(project, '.ocean', 'setting')
    fs.mkdirSync(settingDir, { recursive: true })
    fs.writeFileSync(path.join(settingDir, 'extract.json'), JSON.stringify({ enabled: true, providerId: 'p', model: 'm' }))
    const result = run(project, ['eval', 'trace', 'extract', 'codex-fixture-run', '--json'])
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('还没有锚点')
    expect(fs.existsSync(path.join(project, '.ocean', 'candidates'))).toBe(false)
  })

  it('batches / batch 可读；--trace 过滤；倒序；非法 batch_id 用法错误', () => {
    const project = root()
    const dir = path.join(project, '.ocean', 'eval', 'batches')
    fs.mkdirSync(dir, { recursive: true })
    const write = (id: string, traceId: string, finishedAt: string, skipped: unknown[] = []): void => {
      fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
        batch_id: id,
        kind: 'extract',
        trace_id: traceId,
        startedAt: finishedAt,
        finishedAt,
        durationMs: 1,
        config: { windowBefore: 3 },
        configHash: '0123456789ab',
        model: { providerId: 'p', model: 'm', promptVersion: 'v1' },
        anchors: { considered: 1, attempted: 1, skipped },
        calls: [{ anchor_id: 'a1', inputTokens: 10, outputTokens: 5, durationMs: 100 }],
        results: { proposed: 1, discarded: [], ephemeral: 0 },
        totals: { calls: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      }, null, 2))
    }
    write('batch-aaaaaaaaaaaaaaa1', 'run-x', '2026-12-29T10:00:01.000Z')
    write('batch-aaaaaaaaaaaaaaa2', 'run-x', '2026-12-29T10:00:03.000Z', [{ anchor_id: 'a-skip', reason: 'fake_reason' }])
    write('batch-aaaaaaaaaaaaaaa3', 'run-y', '2026-12-29T10:00:02.000Z')
    fs.writeFileSync(path.join(dir, 'batch-broken00.json'), '{ not json')

    const all = run(project, ['eval', 'batches', '--json'])
    expect(all.code).toBe(0)
    expect(JSON.parse(all.stdout).map((batch: any) => batch.batch_id)).toEqual([
      'batch-aaaaaaaaaaaaaaa2',
      'batch-aaaaaaaaaaaaaaa3',
      'batch-aaaaaaaaaaaaaaa1',
    ])

    const filtered = run(project, ['eval', 'batches', '--trace', 'run-x', '--json'])
    expect(filtered.code).toBe(0)
    expect(JSON.parse(filtered.stdout).map((batch: any) => batch.batch_id)).toEqual([
      'batch-aaaaaaaaaaaaaaa2',
      'batch-aaaaaaaaaaaaaaa1',
    ])

    const limited = run(project, ['eval', 'batches', '--limit', '1', '--json'])
    expect(JSON.parse(limited.stdout)).toHaveLength(1)

    const one = run(project, ['eval', 'batch', 'batch-aaaaaaaaaaaaaaa2', '--json'])
    expect(one.code).toBe(0)
    expect(JSON.parse(one.stdout)).toMatchObject({
      batch_id: 'batch-aaaaaaaaaaaaaaa2',
      anchors: { skipped: [{ anchor_id: 'a-skip', reason: 'fake_reason' }] },
      totals: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    })

    const bad = run(project, ['eval', 'batch', 'not-a-batch'])
    expect(bad.code).toBe(2)
    expect(bad.stderr).toContain('非法的 batch_id')
  })
})
