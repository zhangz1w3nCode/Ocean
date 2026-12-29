import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

/**
 * CLI 层契约：ocean eval candidate promote 的退出码 / reason / 入队 / approve 溯源。
 * 用 build:cli 产物子进程运行；产物不存在时整组跳过（与 cli-review-approver 一致）。
 */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'cli', 'ocean')
const CLI_EXISTS = fs.existsSync(CLI)

const run = (cwd: string, args: string[]) => {
  const r = spawnSync(CLI, args, { cwd, encoding: 'utf-8', input: '', env: { ...process.env, NO_COLOR: '1' } })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

const TRACE_ID = 'run-cli-promote'
const QUOTE = 'CLI promote 走现有审核队列入队'
const CANDIDATE_ID = 'cand-0123456789abcdef'

function writeRun(root: string): void {
  const dir = path.join(root, '.ocean', 'traces', TRACE_ID)
  fs.mkdirSync(dir, { recursive: true })
  const event = {
    trace_id: TRACE_ID,
    harness: 'codex',
    harness_version: '1',
    project_root: root,
    seq: 1,
    ts: '2026-12-29T00:00:00.000Z',
    role: 'assistant',
    kind: 'message',
    tool: null,
    args_digest: null,
    status: 'ok',
    duration_ms: null,
    content: `结论：${QUOTE}`,
  }
  fs.writeFileSync(path.join(dir, 'events.jsonl'), JSON.stringify(event) + '\n', 'utf-8')
}

function writeCandidate(root: string, overrides: Record<string, unknown> = {}): void {
  const dir = path.join(root, '.ocean', 'candidates')
  fs.mkdirSync(dir, { recursive: true })
  const candidate = {
    candidate_id: CANDIDATE_ID,
    trace_id: TRACE_ID,
    anchor_id: 'anchor-cli-1',
    type: 'node',
    claim: QUOTE,
    scope: 'CLI 契约测试',
    evidence: { seq: 1, quote: QUOTE },
    model: { providerId: 'test', model: 'test', promptVersion: 'p1', temperature: 0 },
    status: 'proposed',
    ephemeral: false,
    ...overrides,
  }
  fs.writeFileSync(path.join(dir, `${candidate.candidate_id}.json`), JSON.stringify(candidate, null, 2), 'utf-8')
}

const commitBody = (root: string): string =>
  execFileSync('git', ['-C', path.join(root, '.ocean'), 'log', '-1', '--format=%B'], { encoding: 'utf-8' })

describe.skipIf(!CLI_EXISTS)('CLI eval candidate promote 契约', () => {
  let proj: string
  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-promote-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
    expect(run(proj, ['review', 'init']).code).toBe(0)
    writeRun(proj)
  })
  afterEach(() => { fs.rmSync(proj, { recursive: true, force: true }) })

  it('promote → 入队 → approve 提交含 Reviewed-by 与 Source（candidate/trace）', () => {
    writeCandidate(proj)
    const promote = run(proj, ['eval', 'candidate', 'promote', CANDIDATE_ID, '--name', 'cli-node', '--actor', 'agent:e2e', '--json'])
    expect(promote.code, promote.stderr).toBe(0)
    const result = JSON.parse(promote.stdout)
    expect(result).toMatchObject({ success: true, action: 'promoted', kind: 'nodes', name: 'cli-node' })

    const pending = JSON.parse(run(proj, ['review', 'list', '--json']).stdout)
    const entry = pending.find((item: any) => item.kind === 'nodes' && item.name === 'cli-node')
    expect(entry).toBeTruthy()
    expect(entry.provenance).toMatchObject({
      candidate_id: CANDIDATE_ID,
      trace_id: TRACE_ID,
      anchor_id: 'anchor-cli-1',
      actor: 'agent:e2e',
    })

    const approve = run(proj, ['review', 'approve', 'nodes', 'cli-node', entry.timestamp, '--by', 'human:e2e'])
    expect(approve.code, approve.stderr).toBe(0)
    const body = commitBody(proj)
    expect(body).toContain('Reviewed-by: human:e2e')
    expect(body).toContain(`Source: trace:${CANDIDATE_ID}@${TRACE_ID} (actor: agent:e2e)`)
  })

  it('rule → exit 1 / reason=no_matching_asset_type', () => {
    writeCandidate(proj, { type: 'rule' })
    const r = run(proj, ['eval', 'candidate', 'promote', CANDIDATE_ID, '--json'])
    expect(r.code).toBe(1)
    const result = JSON.parse(r.stdout)
    expect(result.success).toBe(false)
    expect(result.reason).toBe('no_matching_asset_type')
    expect(JSON.parse(run(proj, ['review', 'list', '--json']).stdout)).toEqual([])
  })

  it('discarded 候选 → exit 2 并说明当前状态', () => {
    writeCandidate(proj, { status: 'discarded' })
    const r = run(proj, ['eval', 'candidate', 'promote', CANDIDATE_ID])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('discarded')
  })

  it('--dry-run 不产生任何文件', () => {
    writeCandidate(proj)
    const before = run(proj, ['review', 'list', '--json']).stdout
    const r = run(proj, ['eval', 'candidate', 'promote', CANDIDATE_ID, '--name', 'dry-node', '--dry-run', '--json'])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout).action).toBe('dry_run')
    expect(run(proj, ['review', 'list', '--json']).stdout).toBe(before)
    expect(fs.existsSync(path.join(proj, '.ocean', 'nodes', 'dry-node.md'))).toBe(false)
  })

  it('重复 promote → exit 1 / reason=already_promoted', () => {
    writeCandidate(proj)
    expect(run(proj, ['eval', 'candidate', 'promote', CANDIDATE_ID, '--name', 'dup-once']).code).toBe(0)
    const r = run(proj, ['eval', 'candidate', 'promote', CANDIDATE_ID, '--json'])
    expect(r.code).toBe(1)
    expect(JSON.parse(r.stdout).reason).toBe('already_promoted')
  })
})
