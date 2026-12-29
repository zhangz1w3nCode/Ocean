import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { adaptCodex, adaptPi, type TraceEvent } from '../run-record'
import { ingestTrace, listTraces, showTrace } from '../run-store'
import { collectJsonl } from '../../source/cli/eval'

const fixture = (name: string): string[] =>
  fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf-8').split(/\r?\n/)

const codexEvents = (): TraceEvent[] => adaptCodex(fixture('run-codex.jsonl')).events

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-run-store-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('run-store', () => {
  it('写入 meta.json 与 events.jsonl，重复 ingest 不新增行', async () => {
    const events = codexEvents()
    const first = await ingestTrace(root, events, { source_file: 'fixture.jsonl', damaged: 0 })
    expect(first).toMatchObject({ trace_id: 'codex-fixture-run', added: 7, skipped: 0, total: 7 })

    const dir = path.join(root, '.ocean', 'traces', 'codex-fixture-run')
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf-8'))
    expect(meta).toMatchObject({
      trace_id: 'codex-fixture-run',
      harness: 'codex',
      event_count: 7,
      first_seq: 1,
      last_seq: 7,
      source_file: 'fixture.jsonl',
    })
    const before = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf-8')
    expect(fs.readdirSync(dir).filter((name) => name.includes('.tmp-'))).toEqual([])

    const second = await ingestTrace(root, events, { source_file: 'fixture.jsonl', damaged: 0 })
    expect(second).toMatchObject({ added: 0, skipped: 7, total: 7 })
    const after = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf-8')
    expect(after).toBe(before)
    expect(after.trim().split('\n')).toHaveLength(7)
  })

  it('同进程并发 ingest 串行，账本仍然只有一份', async () => {
    const events = codexEvents()
    const results = await Promise.all([
      ingestTrace(root, events),
      ingestTrace(root, events),
      ingestTrace(root, events),
    ])
    expect(results.reduce((sum, item) => sum + item.added, 0)).toBe(7)
    const stored = fs.readFileSync(path.join(root, '.ocean', 'traces', 'codex-fixture-run', 'events.jsonl'), 'utf-8')
    expect(stored.trim().split('\n')).toHaveLength(7)
  })

  it('落盘后的 seq 连续；show --limit 取最近 N 条', async () => {
    await ingestTrace(root, codexEvents())
    const stored = fs.readFileSync(path.join(root, '.ocean', 'traces', 'codex-fixture-run', 'events.jsonl'), 'utf-8')
    const seqs = stored.trim().split('\n').map((line) => JSON.parse(line).seq)
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7])

    const tail = showTrace(root, 'codex-fixture-run', 2)
    expect(tail?.events.map((event) => event.seq)).toEqual([6, 7])
    expect(tail?.meta.event_count).toBe(7)
  })

  it('listTraces 读取 meta 并返回数组', async () => {
    await ingestTrace(root, codexEvents())
    await ingestTrace(root, adaptPi(fixture('run-pi.jsonl')).events)
    const traces = listTraces(root)
    expect(traces).toHaveLength(2)
    expect(traces.map((trace) => trace.trace_id).sort()).toEqual(['codex-fixture-run', 'pi-fixture-run'])
  })

  it('scan 文件收集：递归 .jsonl，跳过非 jsonl 与符号链接', () => {
    const scanRoot = path.join(root, 'scan')
    const outside = path.join(root, 'outside')
    fs.mkdirSync(path.join(scanRoot, 'sub'), { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(scanRoot, 'a.jsonl'), fs.readFileSync(path.join(__dirname, 'fixtures', 'run-codex.jsonl')))
    fs.writeFileSync(path.join(scanRoot, 'sub', 'b.jsonl'), fs.readFileSync(path.join(__dirname, 'fixtures', 'run-pi.jsonl')))
    fs.writeFileSync(path.join(scanRoot, 'note.txt'), 'ignore me')
    fs.writeFileSync(path.join(outside, 'outside.jsonl'), '{"type":"session"}\n')
    fs.symlinkSync(outside, path.join(scanRoot, 'link'), 'dir')
    fs.symlinkSync(path.join(outside, 'outside.jsonl'), path.join(scanRoot, 'linked.jsonl'))

    const files = collectJsonl(scanRoot).map((file) => path.relative(scanRoot, file))
    expect(files).toEqual(['a.jsonl', path.join('sub', 'b.jsonl')])
  })
})
