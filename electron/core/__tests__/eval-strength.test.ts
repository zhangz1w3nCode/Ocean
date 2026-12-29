import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  DEFAULT_EVAL_CONFIG,
  activeEntryCount,
  buildStrengthEvent,
  computeStrengthDelta,
  defaultEvalConfig,
  evalConfigPath,
  findAssetStrength,
  isStrengthListFull,
  listStrength,
  normalizeActor,
  normalizeAssetCommit,
  normalizeEventId,
  parseAssetRef,
  readEvalConfig,
  readStrengthLedger,
  recordStrength,
  showStrength,
  strengthLedgerPath,
  summarizeStrength,
  type EvalConfig,
  type StrengthEvent,
  type StrengthEventName,
} from '../eval-strength'

const projects: string[] = []

const project = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-eval-strength-'))
  projects.push(root)
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  return root
}

const write = (root: string, rel: string, content: string): void => {
  const abs = path.join(root, '.ocean', ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

const append = (
  events: StrengthEvent[],
  id: string,
  kind: 'nodes' | 'knowledges' | 'agents' | 'skills',
  name: string,
  event: StrengthEventName,
  config: EvalConfig = defaultEvalConfig(),
): StrengthEvent => {
  const built = buildStrengthEvent(
    { id, asset: { kind, name }, event, note: `${event} ${name}` },
    config,
    events,
    { now: new Date('2026-01-01T00:00:00.000Z') },
  )
  events.push(built)
  return built
}

afterEach(() => {
  for (const root of projects.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('eval-strength 纯函数', () => {
  it('默认分值规则：create +2、agree +1、edit +1、disagree -1', () => {
    const config = DEFAULT_EVAL_CONFIG.strength
    expect(computeStrengthDelta('create', config, false)).toBe(2)
    expect(computeStrengthDelta('agree', config, false)).toBe(1)
    expect(computeStrengthDelta('edit', config, false)).toBe(1)
    expect(computeStrengthDelta('disagree', config, false)).toBe(-1)
  })

  it('列表满时 agree / disagree 使用 listFullPenalty（默认 -3），create / edit 不受影响', () => {
    const config = DEFAULT_EVAL_CONFIG.strength
    expect(computeStrengthDelta('agree', config, true)).toBe(-3)
    expect(computeStrengthDelta('disagree', config, true)).toBe(-3)
    expect(computeStrengthDelta('create', config, true)).toBe(2)
    expect(computeStrengthDelta('edit', config, true)).toBe(1)
  })

  it('加分：事件列表聚合出 score / 事件数 / active', () => {
    const events: StrengthEvent[] = []
    append(events, 'e1', 'nodes', 'a', 'create')
    append(events, 'e2', 'nodes', 'a', 'agree')
    append(events, 'e3', 'nodes', 'a', 'edit')
    const [summary] = summarizeStrength(events, defaultEvalConfig())
    expect(summary).toMatchObject({ kind: 'nodes', name: 'a', score: 4, eventCount: 3, status: 'active' })
  })

  it('减分：disagree 扣 1 分', () => {
    const events: StrengthEvent[] = []
    append(events, 'e1', 'nodes', 'a', 'create')
    append(events, 'e2', 'nodes', 'a', 'disagree')
    const [summary] = summarizeStrength(events, defaultEvalConfig())
    expect(summary.score).toBe(1)
    expect(summary.status).toBe('active')
  })

  it('归零：score <= retireThreshold 输出 retired 退役建议', () => {
    const events: StrengthEvent[] = []
    append(events, 'e1', 'nodes', 'a', 'create')
    append(events, 'e2', 'nodes', 'a', 'disagree')
    append(events, 'e3', 'nodes', 'a', 'disagree')
    const [summary] = summarizeStrength(events, defaultEvalConfig())
    expect(summary.score).toBe(0)
    expect(summary.eventCount).toBe(3)
    expect(summary.status).toBe('retired')
  })

  it('retireThreshold 可配置：score <= 阈值即 retired', () => {
    const config = defaultEvalConfig()
    config.retireThreshold = 2
    const events: StrengthEvent[] = []
    append(events, 'e1', 'nodes', 'a', 'create', config)
    expect(summarizeStrength(events, config)[0].status).toBe('retired')
  })

  it('跨资产隔离：每个资产独立计分', () => {
    const events: StrengthEvent[] = []
    append(events, 'e1', 'nodes', 'a', 'create')
    append(events, 'e2', 'knowledges', 'b', 'create')
    append(events, 'e3', 'knowledges', 'b', 'disagree')
    const summary = summarizeStrength(events, defaultEvalConfig())
    expect(summary.map((item) => [item.key, item.score, item.eventCount])).toEqual([
      ['knowledges/b', 1, 2],
      ['nodes/a', 2, 1],
    ])
  })

  it('空账本：聚合为空，show 返回 unknown / 0 分', () => {
    const config = defaultEvalConfig()
    expect(summarizeStrength([], config)).toEqual([])
    expect(findAssetStrength([], config, { kind: 'nodes', name: 'ghost' })).toMatchObject({
      score: 0,
      eventCount: 0,
      status: 'unknown',
    })
  })

  it('maxEntries 触发 list_full：活跃条目达到上限后 agree/disagree 记 -3', () => {
    const config = defaultEvalConfig()
    config.strength.maxEntries = 2
    const events: StrengthEvent[] = []
    append(events, 'e1', 'nodes', 'a', 'create', config)
    append(events, 'e2', 'nodes', 'b', 'create', config)
    append(events, 'e2b', 'nodes', 'c', 'create', config)
    expect(activeEntryCount(events, config)).toBe(3)
    expect(isStrengthListFull(events, config)).toBe(true)
    const agree = append(events, 'e3', 'nodes', 'a', 'agree', config)
    expect(agree.delta).toBe(-3)
    const disagree = append(events, 'e4', 'nodes', 'b', 'disagree', config)
    expect(disagree.delta).toBe(-3)
    // create 不受 list_full 影响
    const create = append(events, 'e5', 'nodes', 'd', 'create', config)
    expect(create.delta).toBe(2)
  })

  it('退役资产不永久占满 maxEntries', () => {
    const config = defaultEvalConfig()
    config.strength.maxEntries = 1
    const events: StrengthEvent[] = []
    append(events, 'e1', 'nodes', 'a', 'create', config)
    append(events, 'e2', 'nodes', 'a', 'disagree', config)
    append(events, 'e3', 'nodes', 'a', 'disagree', config)
    expect(activeEntryCount(events, config)).toBe(0)
    expect(isStrengthListFull(events, config)).toBe(false)
  })

  it('同一 event id 在纯聚合中只计一次', () => {
    const events: StrengthEvent[] = []
    const first = append(events, 'same-id', 'nodes', 'a', 'create')
    events.push({ ...first, delta: 100 })
    const [summary] = summarizeStrength(events, defaultEvalConfig())
    expect(summary.score).toBe(2)
    expect(summary.eventCount).toBe(1)
  })

  it('资产引用与 actor / commit / id 校验', () => {
    expect(parseAssetRef('nodes/a')).toEqual({ kind: 'nodes', name: 'a' })
    expect(parseAssetRef('knowledges/ocean/sub')).toEqual({ kind: 'knowledges', name: 'ocean/sub' })
    expect(() => parseAssetRef('tasks/a')).toThrow('未知资产类型')
    expect(() => parseAssetRef('nodes/a/b')).toThrow('非法资产名')
    expect(normalizeActor(undefined)).toBe('human')
    expect(normalizeActor('agent:reviewer-1')).toBe('agent:reviewer-1')
    expect(() => normalizeActor('agent:')).toThrow()
    expect(() => normalizeActor('system')).toThrow()
    expect(normalizeAssetCommit('abcdef1')).toBe('abcdef1')
    expect(() => normalizeAssetCommit('123')).toThrow()
    expect(normalizeEventId('evt-1')).toBe('evt-1')
    expect(() => normalizeEventId('bad id')).toThrow()
  })
})

describe('eval-strength 账本 I/O', () => {
  it('配置文件缺失时使用默认值', () => {
    const root = project()
    const result = readEvalConfig(root)
    expect(result.source).toBe('default')
    expect(result.warnings).toEqual([])
    expect(result.config).toEqual(defaultEvalConfig())
  })

  it('配置文件部分字段覆盖，其余回落默认值', () => {
    const root = project()
    write(root, 'setting/eval.json', JSON.stringify({ strength: { maxEntries: 2 }, retireThreshold: 1 }))
    const result = readEvalConfig(root)
    expect(result.source).toBe('file')
    expect(result.config.strength.maxEntries).toBe(2)
    expect(result.config.strength.create).toBe(2)
    expect(result.config.strength.listFullPenalty).toBe(-3)
    expect(result.config.retireThreshold).toBe(1)
  })

  it('配置文件损坏时回落默认值并报警告', () => {
    const root = project()
    write(root, 'setting/eval.json', '{broken')
    const result = readEvalConfig(root)
    expect(result.source).toBe('default')
    expect(result.config).toEqual(defaultEvalConfig())
    expect(result.warnings.join('\n')).toContain('eval.json 解析失败')
  })

  it('重复 event id 幂等：只写一行、不重复计分', () => {
    const root = project()
    const first = recordStrength(root, { id: 'evt-1', asset: { kind: 'nodes', name: 'a' }, event: 'create' })
    expect(first.recorded).toBe(true)
    expect(first.duplicate).toBe(false)
    expect(first.asset.score).toBe(2)

    const second = recordStrength(root, { id: 'evt-1', asset: { kind: 'nodes', name: 'a' }, event: 'create' })
    expect(second.recorded).toBe(false)
    expect(second.duplicate).toBe(true)
    expect(second.asset.score).toBe(2)
    expect(second.asset.eventCount).toBe(1)

    const lines = fs.readFileSync(strengthLedgerPath(root), 'utf-8').trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(listStrength(root).assets[0].score).toBe(2)
  })

  it('跨资产记录隔离，互不影响', () => {
    const root = project()
    recordStrength(root, { id: 'a-create', asset: { kind: 'nodes', name: 'a' }, event: 'create' })
    recordStrength(root, { id: 'b-create', asset: { kind: 'knowledges', name: 'b' }, event: 'create' })
    recordStrength(root, { id: 'b-disagree', asset: { kind: 'knowledges', name: 'b' }, event: 'disagree' })
    const assets = listStrength(root).assets
    expect(assets.map((item) => [item.key, item.score, item.eventCount])).toEqual([
      ['knowledges/b', 1, 2],
      ['nodes/a', 2, 1],
    ])
  })

  it('空账本：list 为空，show unknown', () => {
    const root = project()
    expect(listStrength(root).assets).toEqual([])
    expect(fs.existsSync(strengthLedgerPath(root))).toBe(false)
    expect(showStrength(root, { kind: 'nodes', name: 'ghost' }).asset.status).toBe('unknown')
  })

  it('损坏行容错：跳过并报警告，不影响其它事件', () => {
    const root = project()
    const valid1 = buildStrengthEvent(
      { id: 'ok-1', asset: { kind: 'nodes', name: 'a' }, event: 'create' },
      defaultEvalConfig(),
      [],
    )
    const valid2 = buildStrengthEvent(
      { id: 'ok-2', asset: { kind: 'nodes', name: 'a' }, event: 'agree' },
      defaultEvalConfig(),
      [valid1],
    )
    write(root, 'eval/strength.jsonl', `${JSON.stringify(valid1)}\n{broken\n${JSON.stringify({ id: 'bad-shape' })}\n${JSON.stringify(valid2)}\n`)
    const ledger = readStrengthLedger(root)
    expect(ledger.events.map((event) => event.id)).toEqual(['ok-1', 'ok-2'])
    expect(ledger.warnings).toHaveLength(2)
    expect(ledger.warnings.join('\n')).toContain('第 2 行不是合法 JSON')
    expect(ledger.warnings.join('\n')).toContain('第 3 行不是有效的强度事件')
    const listed = listStrength(root)
    expect(listed.assets[0].score).toBe(3)
    expect(listed.warnings).toHaveLength(2)
  })

  it('账本里重复 id 只保留第一条并报警告', () => {
    const root = project()
    const event = buildStrengthEvent(
      { id: 'dup', asset: { kind: 'nodes', name: 'a' }, event: 'create' },
      defaultEvalConfig(),
      [],
    )
    write(root, 'eval/strength.jsonl', `${JSON.stringify(event)}\n${JSON.stringify(event)}\n`)
    const ledger = readStrengthLedger(root)
    expect(ledger.events).toHaveLength(1)
    expect(ledger.warnings.join('\n')).toContain('事件 id 重复')
    expect(listStrength(root).assets[0].score).toBe(2)
  })

  it('末行缺少换行符时追加不会粘连坏行', () => {
    const root = project()
    const event = buildStrengthEvent(
      { id: 'first', asset: { kind: 'nodes', name: 'a' }, event: 'create' },
      defaultEvalConfig(),
      [],
    )
    write(root, 'eval/strength.jsonl', JSON.stringify(event))
    recordStrength(root, { id: 'second', asset: { kind: 'nodes', name: 'a' }, event: 'agree' })
    const ledger = readStrengthLedger(root)
    expect(ledger.events.map((item) => item.id)).toEqual(['first', 'second'])
    expect(ledger.warnings).toEqual([])
  })

  it('账本路径与配置路径固定', () => {
    expect(strengthLedgerPath('/p')).toBe('/p/.ocean/eval/strength.jsonl')
    expect(evalConfigPath('/p')).toBe('/p/.ocean/setting/eval.json')
  })
})

