// Run record 落盘与幂等。
//
// 目录：<project>/.ocean/runs/<run_id>/meta.json + events.jsonl
//
// 设计约束：
// - 同一 run_id + seq 已存在则跳过；重复 ingest 不新增行、不改写文件（保持 mtime 可见的幂等）。
// - 写文件一律 tmp + rename；events.jsonl / meta.json 都原子替换。
// - 并发安全至少同进程串行：按 run 目录维护 Promise 队列，不同 run 互不阻塞。
// - 这里只写 .ocean/runs，不碰 .ocean 其它资产，也不写数据库。
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { RunEvent, RunHarness } from './run-record'
import type { RunAnchor } from './run-anchor'

export interface RunMeta {
  run_id: string
  harness: RunHarness
  harness_version: string
  project_root: string
  created_at: string
  updated_at: string
  event_count: number
  first_seq: number
  last_seq: number
  first_ts: string | null
  last_ts: string | null
  source_file?: string
  damaged_lines: number
}

export interface IngestResult {
  run_id: string | null
  harness: RunHarness | null
  added: number
  skipped: number
  total: number
  damaged: number
}

export interface IngestOptions {
  source_file?: string
  damaged?: number
}

export interface ShowResult {
  meta: RunMeta
  events: RunEvent[]
}

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function runsDir(root: string): string {
  return path.join(root, '.ocean', 'runs')
}

export function runDir(root: string, runId: string): string {
  if (!RUN_ID_RE.test(runId) || runId === '.' || runId === '..') {
    throw new Error(`非法的 run_id: ${runId}`)
  }
  return path.join(runsDir(root), runId)
}

export function metaPath(root: string, runId: string): string {
  return path.join(runDir(root, runId), 'meta.json')
}

export function eventsPath(root: string, runId: string): string {
  return path.join(runDir(root, runId), 'events.jsonl')
}

export function anchorsPath(root: string, runId: string): string {
  return path.join(runDir(root, runId), 'anchors.jsonl')
}

/** tmp + rename 原子写文本；供 run store 与 candidate store 共用。 */
export function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  try {
    const fd = fs.openSync(tmp, 'w')
    try {
      fs.writeFileSync(fd, content, 'utf-8')
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, file)
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }) } catch {}
    throw error
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T
  } catch {
    return null
  }
}

/**
 * 容错读取 events.jsonl（供打锚重算使用）：坏行/缺少合法 seq 的行跳过并计数，
 * 不抛异常，也不改写 events.jsonl。与 readEvents 的「拒绝覆盖账本」语义分开。
 */
export function readEventsTolerant(root: string, runId: string): { events: RunEvent[]; damaged: number } {
  const file = eventsPath(root, runId)
  if (!fs.existsSync(file)) return { events: [], damaged: 0 }
  const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/)
  const events: RunEvent[] = []
  let damaged = 0
  for (const line of lines) {
    if (!line.trim()) continue
    let parsed: any
    try {
      parsed = JSON.parse(line)
    } catch {
      damaged++
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || typeof parsed.seq !== 'number' || !Number.isInteger(parsed.seq) || parsed.seq <= 0) {
      damaged++
      continue
    }
    events.push(parsed as RunEvent)
  }
  return { events, damaged }
}

/** anchors.jsonl 是否存在（用于 anchor 默认幂等跳过，--force 时才重算覆盖）。 */
export function hasRunAnchors(root: string, runId: string): boolean {
  return fs.existsSync(anchorsPath(root, runId))
}

/** 覆盖写入一个 run 的锚点；没有锚点时写空文件。只碰 anchors.jsonl。 */
export function writeRunAnchors(root: string, runId: string, anchors: RunAnchor[]): void {
  const content = anchors.length
    ? anchors.map((anchor) => JSON.stringify(anchor)).join('\n') + '\n'
    : ''
  atomicWrite(anchorsPath(root, runId), content)
}

/** 容错读取 anchors.jsonl：坏行跳过；文件不存在返回空数组。 */
export function readRunAnchors(root: string, runId: string): RunAnchor[] {
  const file = anchorsPath(root, runId)
  if (!fs.existsSync(file)) return []
  const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/)
  const anchors: RunAnchor[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    let parsed: any
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || typeof parsed.anchor_id !== 'string'
      || typeof parsed.run_id !== 'string'
      || typeof parsed.kind !== 'string'
      || typeof parsed.startSeq !== 'number'
      || typeof parsed.endSeq !== 'number') {
      continue
    }
    anchors.push(parsed as RunAnchor)
  }
  return anchors
}

function readEvents(file: string): RunEvent[] {
  if (!fs.existsSync(file)) return []
  const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/)
  const events: RunEvent[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    let parsed: any
    try {
      parsed = JSON.parse(line)
    } catch {
      throw new Error(`events.jsonl 第 ${i + 1} 行损坏，拒绝覆盖已有账本: ${file}`)
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.seq !== 'number') {
      throw new Error(`events.jsonl 第 ${i + 1} 行缺少合法 seq，拒绝覆盖已有账本: ${file}`)
    }
    events.push(parsed as RunEvent)
  }
  return events
}

function computeMeta(
  root: string,
  runId: string,
  events: RunEvent[],
  previous: RunMeta | null,
  options: IngestOptions,
  addedEvents: number,
): RunMeta {
  const now = new Date().toISOString()
  const first = events[0]
  return {
    run_id: runId,
    harness: first.harness,
    harness_version: first.harness_version,
    project_root: first.project_root,
    created_at: previous?.created_at ?? now,
    updated_at: now,
    event_count: events.length,
    first_seq: events.length ? events[0].seq : 0,
    last_seq: events.length ? events[events.length - 1].seq : 0,
    first_ts: events.length ? events[0].ts : null,
    last_ts: events.length ? events[events.length - 1].ts : null,
    source_file: options.source_file ?? previous?.source_file,
    damaged_lines: (previous?.damaged_lines ?? 0) + (addedEvents > 0 ? options.damaged ?? 0 : 0),
  }
}

function assertContinuous(events: RunEvent[]): void {
  for (let i = 0; i < events.length; i++) {
    if (events[i].seq !== i + 1) {
      throw new Error(`run ${events[i].run_id} 的 seq 不连续：第 ${i + 1} 条是 ${events[i].seq}`)
    }
  }
}

// 同一进程内按 run 目录串行；不同 run 可并行。
const ingestQueues = new Map<string, Promise<unknown>>()

async function doIngest(root: string, events: RunEvent[], options: IngestOptions): Promise<IngestResult> {
  if (events.length === 0) {
    return { run_id: null, harness: null, added: 0, skipped: 0, total: 0, damaged: options.damaged ?? 0 }
  }

  const runId = events[0].run_id
  if (!runId || !RUN_ID_RE.test(runId) || runId === '.' || runId === '..') {
    throw new Error(`非法的 run_id: ${String(runId)}`)
  }
  for (const event of events) {
    if (event.run_id !== runId) throw new Error(`一次 ingest 只能写同一个 run_id：${runId} / ${event.run_id}`)
  }

  const dir = runDir(root, runId)
  const evFile = eventsPath(root, runId)
  const metaFile = metaPath(root, runId)
  const previous = readJson<RunMeta>(metaFile)
  const existing = readEvents(evFile)

  const seen = new Set(existing.map((event) => event.seq))
  const fresh: RunEvent[] = []
  for (const event of events) {
    if (seen.has(event.seq)) continue
    seen.add(event.seq)
    fresh.push(event)
  }

  const skipped = events.length - fresh.length
  if (fresh.length === 0) {
    return {
      run_id: runId,
      harness: events[0].harness,
      added: 0,
      skipped,
      total: existing.length,
      damaged: options.damaged ?? 0,
    }
  }

  const merged = existing.concat(fresh).sort((a, b) => a.seq - b.seq)
  assertContinuous(merged)

  atomicWrite(evFile, merged.map((event) => JSON.stringify(event)).join('\n') + '\n')
  const meta = computeMeta(root, runId, merged, previous, options, fresh.length)
  atomicWrite(metaFile, JSON.stringify(meta, null, 2) + '\n')

  return {
    run_id: runId,
    harness: events[0].harness,
    added: fresh.length,
    skipped,
    total: merged.length,
    damaged: options.damaged ?? 0,
  }
}

/**
 * 幂等写入一个 run 的事件。返回 added / skipped / total。
 * 同一个 run 的并发调用在本进程内按进入顺序串行执行。
 */
export function ingestRun(root: string, events: RunEvent[], options: IngestOptions = {}): Promise<IngestResult> {
  if (events.length === 0) return doIngest(root, events, options)
  const key = runDir(root, events[0].run_id)
  const tail = ingestQueues.get(key) ?? Promise.resolve()
  let queued: Promise<IngestResult>
  queued = tail.catch(() => undefined).then(() => doIngest(root, events, options))
  const guarded = queued.finally(() => {
    if (ingestQueues.get(key) === guarded) ingestQueues.delete(key)
  })
  ingestQueues.set(key, guarded)
  return guarded
}

/** 列出所有 run；按 last_ts 倒序，缺 last_ts 的按 updated_at 倒序。 */
export function listRuns(root: string): RunMeta[] {
  const dir = runsDir(root)
  if (!fs.existsSync(dir)) return []
  const metas: RunMeta[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    if (!RUN_ID_RE.test(entry.name)) continue
    const meta = readJson<RunMeta>(path.join(dir, entry.name, 'meta.json'))
    if (!meta || typeof meta.run_id !== 'string') continue
    metas.push(meta)
  }
  return metas.sort((a, b) => {
    const at = a.last_ts ?? a.updated_at ?? ''
    const bt = b.last_ts ?? b.updated_at ?? ''
    return bt.localeCompare(at) || a.run_id.localeCompare(b.run_id)
  })
}

/** 读取一个 run；limit 为最近 N 条（tail）。不存在返回 null。 */
export function showRun(root: string, runId: string, limit?: number): ShowResult | null {
  const dir = runDir(root, runId)
  if (!fs.existsSync(dir)) return null
  const meta = readJson<RunMeta>(path.join(dir, 'meta.json'))
  if (!meta) return null
  const events = readEvents(path.join(dir, 'events.jsonl'))
  const sliced = typeof limit === 'number' && limit > 0 && events.length > limit
    ? events.slice(events.length - limit)
    : events
  return { meta, events: sliced }
}
