import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

/**
 * CLI 层：审批人 --by / 来源 Source / 自批 的端到端契约（用 build:cli 产物，子进程运行）。
 * 产物不存在时整组跳过（与 cli-review-queue 一致）。
 */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'cli', 'ocean')
const CLI_EXISTS = fs.existsSync(CLI)

const run = (cwd: string, args: string[]) => {
  const r = spawnSync(CLI, args, { cwd, encoding: 'utf-8', input: '', env: { ...process.env, NO_COLOR: '1' } })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

const pendingJson = (root: string): Array<{ kind: string; name: string; timestamp: string }> => {
  const r = run(root, ['review', 'list', '--json'])
  expect(r.code, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

const tsOf = (root: string, name: string): string =>
  pendingJson(root).find((entry) => entry.name === name)!.timestamp

const setProvenance = (root: string, kind: string, name: string, ts: string, provenance: { kind: string; ref: string; actor: string }) => {
  const file = path.join(root, '.ocean', 'reviewQueue', kind, name, ts, '.review.json')
  const meta = JSON.parse(fs.readFileSync(file, 'utf-8'))
  meta.provenance = provenance
  fs.writeFileSync(file, JSON.stringify(meta, null, 2), 'utf-8')
}

const commitBody = (root: string): string =>
  execFileSync('git', ['-C', path.join(root, '.ocean'), 'log', '-1', '--format=%B'], { encoding: 'utf-8' })

describe.skipIf(!CLI_EXISTS)('CLI review approve 审批人 / 来源契约', () => {
  let proj: string
  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-approver-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
    expect(run(proj, ['review', 'init']).code).toBe(0)
  })
  afterEach(() => { fs.rmSync(proj, { recursive: true, force: true }) })

  it('缺 --by → exit 2（走 i18n 字典文案）', () => {
    expect(run(proj, ['node', 'create', 'n1', '--content', '正文']).code).toBe(0)
    const ts = tsOf(proj, 'n1')
    const r = run(proj, ['review', 'approve', 'nodes', 'n1', ts])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('审核通过必须提供 --by')
  })

  it('--by 格式非法 → exit 2', () => {
    expect(run(proj, ['node', 'create', 'n1', '--content', '正文']).code).toBe(0)
    const ts = tsOf(proj, 'n1')
    const r = run(proj, ['review', 'approve', 'nodes', 'n1', ts, '--by', 'bob'])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('审批人身份格式非法')
    // agent 缺 id、human 带空名也非法
    expect(run(proj, ['review', 'approve', 'nodes', 'n1', ts, '--by', 'agent:']).code).toBe(2)
    expect(run(proj, ['review', 'approve', 'nodes', 'n1', ts, '--by', 'human:   ']).code).toBe(2)
  })

  it('正常带 source：提交信息含 Reviewed-by 与 Source（actor 同行）', () => {
    expect(run(proj, ['node', 'create', 'n1', '--content', '正文']).code).toBe(0)
    const ts = tsOf(proj, 'n1')
    setProvenance(proj, 'nodes', 'n1', ts, { kind: 'trace', ref: 'trace-9', actor: 'agent:codex' })
    const r = run(proj, ['review', 'approve', 'nodes', 'n1', ts, '--by', 'human:alice'])
    expect(r.code, r.stderr).toBe(0)
    const body = commitBody(proj)
    expect(body).toContain('Reviewed-by: human:alice')
    expect(body).toContain('Source: trace:trace-9 (actor: agent:codex)')
  })

  it('legacy（无 source）：允许 + warning + Source: legacy:unknown', () => {
    expect(run(proj, ['node', 'create', 'n1', '--content', '正文']).code).toBe(0)
    const ts = tsOf(proj, 'n1')
    const r = run(proj, ['review', 'approve', 'nodes', 'n1', ts, '--by', 'human:bob'])
    expect(r.code, r.stderr).toBe(0)
    expect(`${r.stdout}${r.stderr}`).toContain('legacy')
    expect(commitBody(proj)).toContain('Source: legacy:unknown')
  })

  it('自批：默认 exit 1；--allow-self-approve 才通过且提交含 Self-approved: true', () => {
    expect(run(proj, ['node', 'create', 'n1', '--content', '正文']).code).toBe(0)
    const ts = tsOf(proj, 'n1')
    setProvenance(proj, 'nodes', 'n1', ts, { kind: 'trace', ref: 'trace-10', actor: 'agent:codex' })

    const blocked = run(proj, ['review', 'approve', 'nodes', 'n1', ts, '--by', 'agent:codex'])
    expect(blocked.code).toBe(1)
    expect(blocked.stderr).toContain('不能批准自己产生的变更')
    // 被拒后快照仍在
    expect(pendingJson(proj).some((e) => e.name === 'n1')).toBe(true)

    const allowed = run(proj, ['review', 'approve', 'nodes', 'n1', ts, '--by', 'agent:codex', '--allow-self-approve'])
    expect(allowed.code, allowed.stderr).toBe(0)
    expect(`${allowed.stdout}${allowed.stderr}`).toContain('自批')
    const body = commitBody(proj)
    expect(body).toContain('Self-approved: true')
    expect(body).toContain('Source: trace:trace-10 (actor: agent:codex)')
  })
})
