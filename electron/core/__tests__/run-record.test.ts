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

  it('补充脱敏：JWT / AWS AKIA / PEM 私钥块 / GitLab glpat- / Slack xox[baprs]- / 带引号 Bearer 全部替换为 [REDACTED]', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
    const aws = 'AKIAIOSFODNN7EXAMPLE'
    const pem = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEA0000000000000000000000000000000000000000',
      'abcdefghijklmnopqrstuvwxyz0123456789',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n')
    const gitlab = 'glpat-AbCdEfGhIjKlMnOpQrSt'
    const slackB = 'xoxb-1234567890-abcdefghijkl'
    const slackP = 'xoxp-123456789012-098765432109-abcdefabcdef'
    const quotedBearer = 'Authorization: Bearer "abc.def-ghi_jkl"'
    const raw = [jwt, aws, pem, gitlab, slackB, slackP, quotedBearer].join('\n----\n')

    const out = redactSecrets(raw)
    for (const secret of [
      jwt, 'eyJhbGci', aws, 'AKIAIOSFODNN7EXAMPLE',
      'MIIEowIBAAKCAQEA', 'glpat-AbCdEfGhIjKlMnOpQrSt',
      slackB, slackP, 'abc.def-ghi_jkl',
    ]) {
      expect(out, `不应残留 ${secret}`).not.toContain(secret)
    }
    // Bearer 带引号形式：值被抹掉，保留 `Bearer ` 前缀
    expect(out).toContain('Bearer [REDACTED]')
    // PEM 私钥块整块被抹掉（BEGIN/END 标记都不再出现）
    expect(out).not.toContain('BEGIN RSA PRIVATE KEY')
    expect(out).not.toContain('END RSA PRIVATE KEY')
    // 7 类秘密各产出 1 个 [REDACTED]（JWT / AWS / PEM / glpat / xoxb / xoxp / Bearer）
    expect(out.match(/\[REDACTED\]/g)?.length).toBe(7)
    // 不影响正常文本：无密钥的句子原样返回
    const plain = '这是一段正常说明，包含 token / secret / Bearer 等普通用语。'
    expect(redactSecrets(plain)).toBe(plain)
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
