import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  adaptCodex,
  adaptPi,
  detectHarness,
  redactSecrets,
  sha256,
} from '../run-record'

const fixture = (name: string): string[] =>
  fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf-8').split(/\r?\n/)

describe('run-record adapters', () => {
  it('adaptCodex 归一 message / tool_call / tool_result / error，seq 从 1 连续', () => {
    const { events, damaged } = adaptCodex(fixture('run-codex.jsonl'))
    expect(damaged).toBe(0)
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
      'tool_call',
      'tool_result',
      'error',
    ])
    expect(events[0]).toMatchObject({
      trace_id: 'codex-fixture-run',
      harness: 'codex',
      harness_version: '0.154.0-fixture',
      project_root: '/tmp/ocean-fixture-project',
      role: 'user',
      status: 'ok',
    })
    expect(events[2]).toMatchObject({ role: 'assistant', kind: 'tool_call', tool: 'exec_command', status: 'ok' })
    expect(events[2].args_digest).toMatch(/^[0-9a-f]{64}$/)
    expect(events[3]).toMatchObject({ role: 'tool', kind: 'tool_result', tool: 'exec_command', status: 'ok', duration_ms: 250 })
    expect(events[5].status).toBe('failed')
    expect(events[6]).toMatchObject({ kind: 'error', status: 'failed' })
    expect(events.every((event) => event.trace_id === 'codex-fixture-run')).toBe(true)
  })

  it('adaptPi 归一 text / toolCall / toolResult / error', () => {
    const { events, damaged } = adaptPi(fixture('run-pi.jsonl'))
    expect(damaged).toBe(0)
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6])
    expect(events.map((event) => event.kind)).toEqual([
      'message',
      'message',
      'tool_call',
      'tool_result',
      'message',
      'error',
    ])
    expect(events[0]).toMatchObject({
      trace_id: 'pi-fixture-run',
      harness: 'pi',
      harness_version: '3',
      project_root: '/tmp/ocean-fixture-pi',
      role: 'user',
    })
    expect(events[2]).toMatchObject({ kind: 'tool_call', tool: 'read', role: 'assistant' })
    expect(events[2].args_digest).toBe(sha256(JSON.stringify({ path: '/tmp/ocean-fixture-pi/demo.txt' })))
    expect(events[3]).toMatchObject({ kind: 'tool_result', tool: 'read', status: 'ok', duration_ms: 1500 })
    expect(events[5]).toMatchObject({ kind: 'error', status: 'failed', duration_ms: 800 })
    expect(events[5].content).toContain('api_key=[REDACTED]')
  })

  it('损坏行跳过并计数，后续事件 seq 仍连续', () => {
    const lines = fixture('run-codex.jsonl')
    lines.splice(2, 0, 'not-json', '{"type":')
    const { events, damaged } = adaptCodex(lines)
    expect(damaged).toBe(2)
    expect(events).toHaveLength(7)
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('密钥全部脱敏：sk- / ghp_ / gho_ / ghs_ / Bearer / api_key=', () => {
    const raw = [
      'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'gho_abcdefghijklmnopqrstuvwxyz0123456789',
      'ghs_abcdefghijklmnopqrstuvwxyz0123456789',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      'api_key=plain-secret-value',
    ].join(' ')
    const redacted = redactSecrets(raw)
    for (const secret of ['sk-proj-', 'ghp_', 'gho_', 'ghs_', 'eyJhbGci', 'plain-secret-value']) {
      expect(redacted).not.toContain(secret)
    }
    expect(redacted.match(/\[REDACTED\]/g)?.length).toBe(6)
    expect(redacted).toContain('Bearer [REDACTED]')
    expect(redacted).toContain('api_key=[REDACTED]')
  })

  it('U+2028 在 JSON 字符串内不会被当成换行拆开', () => {
    const session = JSON.stringify({
      type: 'session', version: 3, id: 'pi-unicode-run', timestamp: '2026-07-04T18:06:21.724Z', cwd: '/tmp/x',
    })
    const message = JSON.stringify({
      type: 'message',
      id: 'm1',
      timestamp: '2026-07-04T18:06:22.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'a\u2028b' }], timestamp: 1 },
    })
    const { events, damaged } = adaptPi([session, message])
    expect(damaged).toBe(0)
    expect(events).toHaveLength(1)
    expect(events[0].content).toBe('a\u2028b')
  })

  it('auto 识别只看第一条非空行', () => {
    expect(detectHarness(fixture('run-codex.jsonl'))).toBe('codex')
    expect(detectHarness(fixture('run-pi.jsonl'))).toBe('pi')
    expect(detectHarness(['', '{"type":"session"}'])).toBe('pi')
    expect(detectHarness(['{"type":"message"}'])).toBeNull()
    expect(detectHarness(['not-json'])).toBeNull()
  })
})
