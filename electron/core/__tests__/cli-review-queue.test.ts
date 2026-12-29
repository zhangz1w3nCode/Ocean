import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * CLI 层回归（P2-5 / P2-6）：用 build:cli 产物以子进程方式验证参数与真实落盘。
 * 产物不存在时整组跳过。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'cli', 'ocean')
const CLI_EXISTS = fs.existsSync(CLI)

const run = (cwd: string, args: string[]) => {
  const r = spawnSync(CLI, [...args], {
    cwd,
    encoding: 'utf-8',
    input: '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

const pendingJson = (root: string): Array<{ kind: string; name: string; timestamp: string }> => {
  const r = run(root, ['review', 'list', '--json'])
  expect(r.code, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

describe.skipIf(!CLI_EXISTS)('CLI 审核队列（子进程）', () => {
  let proj: string

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-review-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(proj, { recursive: true, force: true })
  })

  it('P2-5 全数字资产名：node create 1234567890 → review list 可见 → approve 成功', () => {
    expect(run(proj, ['review', 'init']).code).toBe(0)
    const created = run(proj, ['node', 'create', '1234567890', '--content', '正文'])
    expect(created.code, created.stderr).toBe(0)

    const pending = pendingJson(proj)
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ kind: 'nodes', name: '1234567890' })

    const approved = run(proj, ['review', 'approve', '--by', 'human:test', 'nodes', '1234567890', pending[0].timestamp])
    expect(approved.code, approved.stderr).toBe(0)
    expect(fs.existsSync(path.join(proj, '.ocean', 'nodes', '1234567890.md'))).toBe(true)
    expect(pendingJson(proj)).toHaveLength(0)
  })

  it('P2-6 越序通过被拒并提示 --force，加 --force 后放行', () => {
    // 先有已通过的线上版本（基线），再连续两次 update 产生两条 pending
    fs.mkdirSync(path.join(proj, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ocean', 'nodes', 'a.md'), '---\nname: a\ntype: business\n---\n\nv1\n', 'utf-8')
    expect(run(proj, ['review', 'init']).code).toBe(0)

    expect(run(proj, ['node', 'update', 'a', '--content', 'v2']).code, 'update v2').toBe(0)
    expect(run(proj, ['node', 'update', 'a', '--content', 'v3']).code, 'update v3').toBe(0)

    const pending = pendingJson(proj).sort((x, y) => Number(x.timestamp) - Number(y.timestamp))
    expect(pending).toHaveLength(2)
    const [oldTs, newTs] = pending.map((p) => p.timestamp)

    const blocked = run(proj, ['review', 'approve', '--by', 'human:test', 'nodes', 'a', oldTs])
    expect(blocked.code).toBe(1)
    expect(blocked.stderr).toContain(newTs)
    expect(blocked.stderr).toContain('--force')
    // 线上没有被动过
    expect(fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'a.md'), 'utf-8')).toContain('v1')

    const forced = run(proj, ['review', 'approve', '--by', 'human:test', 'nodes', 'a', oldTs, '--force'])
    expect(forced.code, forced.stderr).toBe(0)
    expect(fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'a.md'), 'utf-8')).toContain('v2')
    // 强制通过必须在结果里标明是强制的（否则与普通通过不可区分）
    expect(`${forced.stdout}${forced.stderr}`).toContain('--force')
    expect(`${forced.stdout}${forced.stderr}`).toContain('强制')
  })

  it('P1 先通过新快照、再通过旧快照被拒（基线已前进，不再是唯一 pending），--force 才放行', () => {
    // 协调者 CLI 复现：同一知识连续 create 两次 → 通过新的 → 再通过旧的
    expect(run(proj, ['review', 'init']).code).toBe(0)
    const first = run(proj, ['knowledge', 'create', 'a', '--summary', 's', '--tags', 't', '--content', '第一版'])
    expect(first.code, first.stderr).toBe(0)
    const second = run(proj, ['knowledge', 'create', 'a', '--summary', 's', '--tags', 't', '--content', '第二版'])
    expect(second.code, second.stderr).toBe(0)

    const pending = pendingJson(proj).sort((x, y) => Number(x.timestamp) - Number(y.timestamp))
    expect(pending).toHaveLength(2)
    const [oldTs, newTs] = pending.map((p) => p.timestamp)

    expect(run(proj, ['review', 'approve', '--by', 'human:test', 'knowledges', 'a', newTs]).code).toBe(0)
    const liveAfterNew = fs.readFileSync(path.join(proj, '.ocean', 'knowledges', 'a.md'), 'utf-8')
    expect(liveAfterNew).toContain('第二版')

    // 修复前：这里 exit 0 并把线上换回第一版；修复后：exit 1 且线上不变
    const blocked = run(proj, ['review', 'approve', '--by', 'human:test', 'knowledges', 'a', oldTs])
    expect(blocked.code).toBe(1)
    expect(blocked.stderr).toContain('回退')
    expect(blocked.stderr).toContain('--force')
    expect(fs.readFileSync(path.join(proj, '.ocean', 'knowledges', 'a.md'), 'utf-8')).toBe(liveAfterNew)

    const forced = run(proj, ['review', 'approve', '--by', 'human:test', 'knowledges', 'a', oldTs, '--force'])
    expect(forced.code, forced.stderr).toBe(0)
    expect(fs.readFileSync(path.join(proj, '.ocean', 'knowledges', 'a.md'), 'utf-8')).toContain('第一版')
    expect(`${forced.stdout}${forced.stderr}`).toContain('强制')
  })
})