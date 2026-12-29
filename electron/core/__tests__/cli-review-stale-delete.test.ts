import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * `ocean review show --diff` / `review diff` 的删除提示与 `show --json` 字段（真实子进程 + build:cli 产物）。
 * 产物不存在时整组跳过（与 cli-review-diff.test.ts / cli-review-queue.test.ts 同一约定）。
 *
 * 缺陷（真实复现）：两条 pending 快照同 baseRef，先过新的、再打开旧的那条 —— 旧条目的
 * 删除清单照样打印「本次通过会删除 N 个文件（已跟踪、不在快照内）」，读起来就是「点通过就会删」，
 * 而实际上 `review approve` 直接 exit 1（基线闸拒绝）。删除只在 `--force` 强过时才发生。
 * 现在：stale 条目的删除提示必须带「已过时 / 通过会被拒绝 / 若用 --force 强制通过」限定语；
 * 能正常通过的条目文案逐字不变；`show --json` 补齐 stale / deletedFiles / skippedPruneFiles。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'cli', 'ocean')
const CLI_EXISTS = fs.existsSync(CLI)

const run = (root: string, args: string[]) => {
  const r = spawnSync(CLI, ['--root', root, ...args], {
    cwd: root,
    encoding: 'utf-8',
    input: '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

const runJson = <T>(root: string, args: string[]): T => {
  const r = run(root, [...args, '--json'])
  expect(r.code, r.stderr).toBe(0)
  return JSON.parse(r.stdout) as T
}

interface QueueEntryJson {
  timestamp: string
  baseRef?: string
}

const pending = (root: string): QueueEntryJson[] => runJson<QueueEntryJson[]>(root, ['review', 'list'])

// 只需要 start + end 两张图节点：工作流的「局部节点」才是会被 prune 的目录内文件
const writeGraph = (root: string): string => {
  const file = path.join(root, 'graph.json')
  fs.writeFileSync(file, JSON.stringify({
    nodes: [
      { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
      { id: 'end-1', type: 'end', position: { x: 400, y: 0 }, data: { label: '结束' } },
    ],
    edges: [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }],
  }), 'utf-8')
  return file
}

describe.skipIf(!CLI_EXISTS)('CLI 审核删除提示（子进程）', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-stale-'))
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(run(root, ['review', 'init']).code, 'review init').toBe(0)
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  // 通过 v1（线上有 workflows/wf），后续两次编辑都基于它 → 两条 pending 同一 baseRef
  const approveV1 = (): void => {
    expect(run(root, ['workflow', 'import', 'wf', '--graph-file', writeGraph(root)]).code, 'import v1').toBe(0)
    const first = pending(root)
    expect(first).toHaveLength(1)
    expect(run(root, ['review', 'approve', '--by', 'human:test', 'workflows', 'wf', first[0].timestamp]).code, 'approve v1').toBe(0)
  }

  const liveNodes = (): string[] => {
    const dir = path.join(root, '.ocean', 'workflows', 'wf', 'nodes')
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
  }

  it('stale 条目：删除提示带「已过时 + 仅 --force 才会删」，approve 照样 exit 1；show --json 有 stale/deletedFiles', () => {
    approveV1()

    // 第一次改：加局部节点 局部1 → v2（pending）
    expect(run(root, ['workflow', 'local-node', 'create', 'wf', '局部1', '--content', '局部1 v1']).code).toBe(0)
    expect(run(root, ['workflow', 'save', 'wf']).code).toBe(0)
    const old = pending(root)[0].timestamp

    // 第二次改：再加局部节点 局部2 → v3（pending，与 v2 同 baseRef）
    expect(run(root, ['workflow', 'local-node', 'create', 'wf', '局部2', '--content', '局部2 v1']).code).toBe(0)
    expect(run(root, ['workflow', 'save', 'wf']).code).toBe(0)
    const newer = pending(root).map((e) => e.timestamp).find((t) => t !== old)!
    expect(pending(root).length).toBe(2)

    // 先过新的：线上出现 nodes/局部2.md
    expect(run(root, ['review', 'approve', '--by', 'human:test', 'workflows', 'wf', newer]).code, 'approve v3').toBe(0)
    expect(liveNodes()).toEqual(['局部2.md'])

    // 旧条目确实过不去（这正是提示误导的证据）
    const blocked = run(root, ['review', 'approve', '--by', 'human:test', 'workflows', 'wf', old])
    expect(blocked.code, '过时条目必须被基线闸拒绝').toBe(1)
    expect(blocked.stderr + blocked.stdout).toContain('--force')

    // show --diff 文本：过时 + --force 限定语，不能再出现无条件的「本次通过会删除」
    const shown = run(root, ['review', 'show', 'workflows', 'wf', old, '--diff'])
    expect(shown.code, shown.stderr).toBe(0)
    expect(shown.stdout).toContain('该条目已过时')
    expect(shown.stdout).toContain('通过会被拒绝')
    expect(shown.stdout).toContain('--force')
    expect(shown.stdout).toContain('将删除 1 个文件')
    expect(shown.stdout).toContain('nodes/局部2.md')
    expect(shown.stdout).not.toContain('本次通过会删除')

    // review diff 与 show --diff 是同一份输出，口径必须一致
    const diffed = run(root, ['review', 'diff', 'workflows', 'wf', old])
    expect(diffed.code, diffed.stderr).toBe(0)
    expect(diffed.stdout).toContain('该条目已过时')
    expect(diffed.stdout).toContain('--force')
    expect(diffed.stdout).not.toContain('本次通过会删除')

    // show --json 补齐 stale / deletedFiles / skippedPruneFiles
    const detail = runJson<{
      stale: boolean
      deletedFiles: string[]
      skippedPruneFiles: string[]
      timestamp: string
    }>(root, ['review', 'show', 'workflows', 'wf', old])
    expect(detail.timestamp).toBe(old)
    expect(detail.stale).toBe(true)
    expect(detail.deletedFiles).toEqual(['nodes/局部2.md'])
    expect(detail.skippedPruneFiles).toEqual([])

    // 与 review list --json 的 stale 语义一致：同一条在列表里也标 stale
    const listed = pending(root).find((e) => e.timestamp === old)
    expect(listed).toBeTruthy()
    expect((listed as unknown as { stale: boolean }).stale).toBe(true)

    // --json --diff：diff 字段仍在，且自身也带 stale
    const withDiff = runJson<{ stale: boolean; deletedFiles: string[]; diff: { stale: boolean; deletedFiles?: string[] } }>(
      root,
      ['review', 'show', 'workflows', 'wf', old, '--diff'],
    )
    expect(withDiff.stale).toBe(true)
    expect(withDiff.diff.stale).toBe(true)
    expect(withDiff.diff.deletedFiles).toEqual(['nodes/局部2.md'])

    // 线上没有被这条过时条目动过
    expect(liveNodes()).toEqual(['局部2.md'])
  })

  it('非 stale 条目：删除提示文案逐字不变（仍是「本次通过会删除」），show --json stale=false', () => {
    approveV1()

    // 带一个局部节点通过一次 → 线上有 nodes/局部1.md（已跟踪）
    expect(run(root, ['workflow', 'local-node', 'create', 'wf', '局部1', '--content', '局部1 v1']).code).toBe(0)
    expect(run(root, ['workflow', 'save', 'wf']).code).toBe(0)
    const withNode = pending(root)[0].timestamp
    expect(run(root, ['review', 'approve', '--by', 'human:test', 'workflows', 'wf', withNode]).code).toBe(0)
    expect(liveNodes()).toEqual(['局部1.md'])

    // 从草稿里删掉该局部节点再保存：新快照不含它 → 通过时会删（这条能正常通过，不算过时）
    expect(run(root, ['workflow', 'local-node', 'delete', 'wf', '局部1']).code).toBe(0)
    expect(run(root, ['workflow', 'save', 'wf']).code).toBe(0)
    const next = pending(root)[0].timestamp

    const detail = runJson<{ stale: boolean; deletedFiles: string[] }>(root, ['review', 'show', 'workflows', 'wf', next])
    expect(detail.stale).toBe(false)
    expect(detail.deletedFiles).toEqual(['nodes/局部1.md'])

    const shown = run(root, ['review', 'show', 'workflows', 'wf', next, '--diff'])
    expect(shown.code, shown.stderr).toBe(0)
    expect(shown.stdout).toContain('本次通过会删除 1 个文件（已跟踪、不在快照内）: nodes/局部1.md')
    expect(shown.stdout).not.toContain('已过时')
    expect(shown.stdout).not.toContain('--force')

    // prune 行为没变：这条能通过，并且文件真的被删掉
    expect(run(root, ['review', 'approve', '--by', 'human:test', 'workflows', 'wf', next]).code).toBe(0)
    expect(liveNodes()).toEqual([])
  })
})