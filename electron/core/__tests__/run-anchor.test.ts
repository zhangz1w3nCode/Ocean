import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  DEFAULT_ANCHOR_VOCABULARY,
  anchorId,
  buildAnchors,
  normalizeAnchorVocabulary,
  type AnchorVocabulary,
} from '../run-anchor'
import { anchorsConfigPath, readAnchorVocabulary } from '../run-anchor-config'
import {
  anchorsPath,
  eventsPath,
  readEventsTolerant,
  readTraceAnchors,
  writeTraceAnchors,
} from '../run-store'
import type { TraceEvent } from '../run-record'

const TRACE_ID = 'run-anchor-fixture'

function event(seq: number, overrides: Partial<TraceEvent> = {}): TraceEvent {
  return {
    trace_id: TRACE_ID,
    harness: 'codex',
    harness_version: 'test',
    project_root: '/tmp/ocean-anchor',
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

function byKind(anchors: ReturnType<typeof buildAnchors>, kind: string) {
  return anchors.filter((anchor) => anchor.kind === kind)
}

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-run-anchor-'))
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('run anchor 纯函数', () => {
  it('tool_failure：覆盖失败事件；其后 3 个事件内同 tool 成功才标 recovered', () => {
    const base = [
      event(1, { kind: 'tool_call', role: 'assistant', tool: 'exec_command' }),
      event(2, { kind: 'tool_result', role: 'tool', tool: 'exec_command', status: 'failed', content: 'boom' }),
    ]
    const recovered = buildAnchors(TRACE_ID, [
      ...base,
      event(3, { kind: 'tool_result', role: 'tool', tool: 'exec_command', status: 'ok', content: 'fine' }),
    ])
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({
      kind: 'tool_failure',
      startSeq: 2,
      endSeq: 2,
      evidenceSeqs: [2],
      ruleId: 'tool_failure.failed.v1',
      confidence: 'rule',
      recovered: true,
    })

    const notRecovered = buildAnchors(TRACE_ID, [
      ...base,
      event(3, { kind: 'tool_call', role: 'assistant', tool: 'exec_command' }),
      event(4, { kind: 'message', role: 'assistant', content: '继续' }),
      event(5, { kind: 'tool_call', role: 'assistant', tool: 'exec_command' }),
      event(6, { kind: 'tool_result', role: 'tool', tool: 'exec_command', status: 'ok', content: 'fine' }),
    ])
    expect(notRecovered).toHaveLength(1)
    expect(notRecovered[0].recovered).toBeUndefined()
  })

  it('user_correction：命中纠正词并把区间向前回溯最多 5 个事件', () => {
    const events = Array.from({ length: 8 }, (_, index) => event(index + 1, {
      kind: 'message',
      role: index === 7 ? 'user' : 'assistant',
      content: index === 7 ? '不对，这里应该用 pnpm' : `第 ${index + 1} 条上下文`,
    }))
    const anchors = buildAnchors(TRACE_ID, events)
    expect(anchors).toHaveLength(1)
    expect(anchors[0]).toMatchObject({
      kind: 'user_correction',
      startSeq: 3,
      endSeq: 8,
      evidenceSeqs: [3, 4, 5, 6, 7, 8],
      ruleId: 'user_correction.keyword.v1',
      confidence: 'rule',
    })
    expect(anchors[0].detail).toContain('不对')

    const nearStart = buildAnchors(TRACE_ID, [
      event(1, { role: 'assistant', content: '上一轮' }),
      event(2, { role: 'user', content: '错了，重来' }),
    ])
    expect(nearStart[0]).toMatchObject({ startSeq: 1, endSeq: 2, evidenceSeqs: [1, 2] })
  })

  it('user_correction：剥掉 Orca preamble / skill 注入后只认用户自己写的内容', () => {
    const injectedOnly = buildAnchors(TRACE_ID, [
      event(1, {
        role: 'user',
        content: '<skill>\n<name>x</name>\n不对，这段只是 skill 正文里的示例\n</skill>',
      }),
      event(2, {
        role: 'user',
        content: '[Orca: your other chats active in the last 48 h. >>>\n<<<\nchat list\n>>>\n记录：这里没有纠正。',
      }),
    ])
    expect(injectedOnly).toEqual([])

    const mixed = buildAnchors(TRACE_ID, [
      event(1, {
        role: 'user',
        content: '[Orca: your other chats active.]\n<<<\nchat list\n>>>\n[Orca: your items in Needs you:\n<<<\n#1 needs you\n>>>\nIf your owner answers, record it.]\n不对，应该按 B 方案。',
      }),
    ])
    expect(mixed).toHaveLength(1)
    expect(mixed[0].detail).toContain('不对')
    expect(mixed[0].detail).not.toContain('[Orca:')
  })

  it('verification：test_result 与工具输出里的测试通过特征', () => {
    const anchors = buildAnchors(TRACE_ID, [
      event(1, { kind: 'test_result', role: 'tool', content: 'suite finished' }),
      event(2, { kind: 'tool_result', role: 'tool', tool: 'exec_command', content: 'Tests: 12 passed, 0 failed' }),
      event(3, { kind: 'tool_result', role: 'tool', tool: 'exec_command', content: 'PASS' }),
      event(4, { kind: 'tool_result', role: 'tool', tool: 'exec_command', content: '✓ all good' }),
      event(5, { kind: 'tool_result', role: 'tool', tool: 'exec_command', content: 'password=secret' }),
      event(6, { kind: 'tool_result', role: 'tool', tool: 'exec_command', content: 'This document explains PASS semantics.' }),
    ])
    expect(byKind(anchors, 'verification')).toHaveLength(4)
    expect(anchors.map((anchor) => anchor.seq ?? anchor.startSeq)).toEqual([1, 2, 3, 4])
    expect(byKind(anchors, 'verification')[0].ruleId).toBe('verification.test_result.v1')
    expect(byKind(anchors, 'verification')[1].ruleId).toBe('verification.pass_pattern.v1')
    expect(byKind(anchors, 'verification')[1].confidence).toBe('rule')
  })

  it('decision：只认 assistant 消息同时命中决策词与多选项线索，confidence=heuristic', () => {
    const anchors = buildAnchors(TRACE_ID, [
      event(1, { role: 'assistant', content: '我决定采用方案 A，还是方案 B？' }),
      event(2, { role: 'user', content: '我决定采用方案 A，还是方案 B？' }),
      event(3, { role: 'assistant', content: '我决定采用方案 A。' }),
      event(4, { role: 'assistant', content: '还是用 A 吧。' }),
    ])
    const decisions = byKind(anchors, 'decision')
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({
      startSeq: 1,
      endSeq: 1,
      ruleId: 'decision.keyword_option.v1',
      confidence: 'heuristic',
    })
  })

  it('词表可配置：自定义词生效、空数组可关闭、非法输入回落默认', () => {
    const custom: AnchorVocabulary = {
      ...DEFAULT_ANCHOR_VOCABULARY,
      userCorrectionKeywords: ['翻车了'],
      verificationPassPatterns: ['\\bOK\\b'],
    }
    const events = [
      event(1, { role: 'user', content: '这里翻车了' }),
      event(2, { kind: 'tool_result', role: 'tool', tool: 'exec', content: 'OK' }),
    ]
    expect(byKind(buildAnchors(TRACE_ID, events), 'user_correction')).toHaveLength(0)
    const customAnchors = buildAnchors(TRACE_ID, events, custom)
    expect(byKind(customAnchors, 'user_correction')).toHaveLength(1)
    expect(byKind(customAnchors, 'verification')).toHaveLength(1)

    const disabled = buildAnchors(TRACE_ID, [event(1, { role: 'user', content: '不对' })], {
      ...DEFAULT_ANCHOR_VOCABULARY,
      userCorrectionKeywords: [],
    })
    expect(disabled).toHaveLength(0)

    const normalized = normalizeAnchorVocabulary({ userCorrectionKeywords: 'nope', decisionKeywords: ['选 A'] })
    expect(normalized.userCorrectionKeywords).toEqual(DEFAULT_ANCHOR_VOCABULARY.userCorrectionKeywords)
    expect(normalized.decisionKeywords).toEqual(['选 A'])
  })

  it('anchor_id 稳定：同一输入重算、事件乱序都得到同一组 id', () => {
    const events = [
      event(1, { kind: 'tool_result', role: 'tool', tool: 'exec', status: 'failed', content: 'boom' }),
      event(2, { role: 'user', content: '不对' }),
      event(3, { kind: 'tool_result', role: 'tool', tool: 'exec', content: '1 passed' }),
      event(4, { role: 'assistant', content: '我决定用 A 还是 B' }),
    ]
    const first = buildAnchors(TRACE_ID, events)
    const second = buildAnchors(TRACE_ID, [...events].reverse())
    expect(second).toEqual(first)
    for (const anchor of first) {
      expect(anchor.anchor_id).toBe(anchorId(TRACE_ID, anchor.kind, anchor.startSeq, anchor.endSeq))
      expect(anchor.anchor_id).toHaveLength(16)
    }
    expect(new Set(first.map((anchor) => anchor.anchor_id)).size).toBe(first.length)
  })

  it('无锚点时返回空数组；损坏/重复/跨 run 事件跳过', () => {
    expect(buildAnchors(TRACE_ID, [])).toEqual([])
    expect(buildAnchors(TRACE_ID, [
      event(1, { role: 'user', content: '你好' }),
      event(2, { role: 'assistant', content: '你好' }),
    ])).toEqual([])

    const damaged = [
      null,
      { seq: 'x' },
      event(1, { kind: 'bogus' as any, status: 'failed' }),
      event(2, { kind: 'tool_result', role: 'tool', tool: 'exec', status: 'failed', content: 'boom' }),
      event(2, { kind: 'tool_result', role: 'tool', tool: 'exec', status: 'failed', content: 'dup' }),
      { ...event(3, { kind: 'tool_result', role: 'tool', tool: 'exec', status: 'failed' }), trace_id: 'other-run' },
    ] as any
    const anchors = buildAnchors(TRACE_ID, damaged)
    expect(anchors).toHaveLength(1)
    expect(anchors[0]).toMatchObject({ kind: 'tool_failure', startSeq: 2 })
  })

  it('落盘：anchors.jsonl 覆盖写、每行合法 JSON、不改 events.jsonl、坏行容错', () => {
    fs.mkdirSync(path.join(root, '.ocean', 'traces', TRACE_ID), { recursive: true })
    const goodEvent = event(2, { kind: 'tool_result', role: 'tool', tool: 'exec', status: 'failed', content: 'boom' })
    const originalEvents = `${JSON.stringify(goodEvent)}\n{broken json\n`
    fs.writeFileSync(eventsPath(root, TRACE_ID), originalEvents)

    const tolerant = readEventsTolerant(root, TRACE_ID)
    expect(tolerant.events).toHaveLength(1)
    expect(tolerant.damaged).toBe(1)

    const anchors = buildAnchors(TRACE_ID, tolerant.events)
    writeTraceAnchors(root, TRACE_ID, anchors)
    expect(readTraceAnchors(root, TRACE_ID)).toEqual(anchors)
    const lines = fs.readFileSync(anchorsPath(root, TRACE_ID), 'utf-8').trim().split(/\n/)
    expect(lines.length).toBe(anchors.length)
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow()

    writeTraceAnchors(root, TRACE_ID, [])
    expect(fs.readFileSync(anchorsPath(root, TRACE_ID), 'utf-8')).toBe('')
    expect(readTraceAnchors(root, TRACE_ID)).toEqual([])
    expect(fs.readFileSync(eventsPath(root, TRACE_ID), 'utf-8')).toBe(originalEvents)
  })

  it('设置文件：.ocean/setting/anchors.json 覆盖默认，缺失/损坏回落默认', () => {
    expect(readAnchorVocabulary(root).userCorrectionKeywords).toEqual(DEFAULT_ANCHOR_VOCABULARY.userCorrectionKeywords)

    fs.mkdirSync(path.dirname(anchorsConfigPath(root)), { recursive: true })
    fs.writeFileSync(anchorsConfigPath(root), JSON.stringify({ userCorrectionKeywords: ['翻车了'] }))
    const configured = readAnchorVocabulary(root)
    expect(configured.userCorrectionKeywords).toEqual(['翻车了'])
    expect(configured.decisionKeywords).toEqual(DEFAULT_ANCHOR_VOCABULARY.decisionKeywords)

    fs.writeFileSync(anchorsConfigPath(root), '{not json')
    expect(readAnchorVocabulary(root)).toEqual(DEFAULT_ANCHOR_VOCABULARY)
  })
})
