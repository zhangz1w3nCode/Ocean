import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * `ocean review diff` / `ocean review show --diff` 的 CLI 层回归（真实子进程 + build:cli 产物）。
 * 产物不存在时整组跳过（与 cli-review-queue.test.ts 同一约定）。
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

describe.skipIf(!CLI_EXISTS)('CLI 审核 diff（子进程）', () => {
  let proj: string

  // 基线：a 的 v1 已通过（线上已有 reviewStatus: approved），随后 update 到 v2 产生待审快照
  const approveV1ThenUpdate = (): string => {
    expect(run(proj, ['review', 'init']).code).toBe(0)
    expect(run(proj, ['node', 'create', 'a', '--content', 'v1']).code, 'create a').toBe(0)
    const created = pendingJson(proj)
    expect(created).toHaveLength(1)
    expect(run(proj, ['review', 'approve', '--by', 'human:test', 'nodes', 'a', created[0].timestamp]).code, 'approve v1').toBe(0)
    expect(run(proj, ['node', 'update', 'a', '--content', 'v2']).code, 'update v2').toBe(0)
    const pending = pendingJson(proj)
    expect(pending).toHaveLength(1)
    return pending[0].timestamp
  }

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-rdiff-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(proj, { recursive: true, force: true })
  })

  it('review diff 文本输出：标准 unified diff（含 @@），不含审核字段', () => {
    const ts = approveV1ThenUpdate()
    const r = run(proj, ['review', 'diff', 'nodes', 'a', ts])
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('--- a/a.md')
    expect(r.stdout).toContain('+++ b/a.md')
    expect(r.stdout).toContain('@@')
    expect(r.stdout).toContain('-v1')
    expect(r.stdout).toContain('+v2')
    expect(r.stdout).not.toContain('reviewStatus')
    expect(r.stdout).not.toContain('reviewedAt')
    // 提示走 stderr，不混进 diff 正文
    expect(r.stderr).toContain('已忽略审核字段')
    expect(r.stdout).not.toContain('已忽略审核字段')
  })

  it('review diff --json：{ success, files: [{ relPath, binary, adds, dels, diff }] }', () => {
    const ts = approveV1ThenUpdate()
    const r = run(proj, ['review', 'diff', 'nodes', 'a', ts, '--json'])
    expect(r.code, r.stderr).toBe(0)
    const data = JSON.parse(r.stdout)
    expect(data.success).toBe(true)
    expect(Array.isArray(data.files)).toBe(true)
    expect(data.files).toHaveLength(1)
    expect(data.files[0]).toMatchObject({ relPath: 'a.md', binary: false })
    expect(data.files[0].adds).toBeGreaterThan(0)
    expect(data.files[0].dels).toBeGreaterThan(0)
    expect(typeof data.files[0].diff).toBe('string')
    expect(data.files[0].diff).toContain('@@')
    expect(data.files[0].diff).toContain('+v2')
    expect(data.note).toContain('已忽略审核字段')
  })

  it('--context 0 生效（hunk 头带显式行数，且不带上下文行）', () => {
    const ts = approveV1ThenUpdate()
    const r = run(proj, ['review', 'diff', 'nodes', 'a', ts, '--context', '0'])
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/@@ -\d+,1 \+\d+,1 @@/)
  })

  it('只改审核字段的快照 → 「无内容变化（仅审核字段变化）」，且没有 @@', () => {
    const ts = approveV1ThenUpdate()
    // 先让 v2 通过（线上正文 = v2），再用同样正文 update
    expect(run(proj, ['review', 'approve', '--by', 'human:test', 'nodes', 'a', ts]).code, 'approve v2').toBe(0)

    // 新规则（owner 决策「无内容变更不入队」）：正文没变 → 不建快照、不入队，
    // 输出与桌面端同一句。历史版本的此处会入队一条「只差 reviewStatus」的快照。
    const noop = run(proj, ['node', 'update', 'a', '--content', 'v2'])
    expect(noop.code, noop.stderr).toBe(0)
    expect(noop.stdout).toContain('与线上无差异，未入队')
    expect(pendingJson(proj)).toHaveLength(0)

    // 老版本入队留下的「只差审核字段」快照仍然要能看（队列里可能还有存量）：
    // 这里手工造一条等价快照（主文件 reviewStatus: pending），验 diff 只剥审核字段、不产 @@。
    const legacyTs = '1796000000000'
    const legacyDir = path.join(proj, '.ocean', 'reviewQueue', 'nodes', 'a', legacyTs)
    fs.mkdirSync(legacyDir, { recursive: true })
    const live = fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'a.md'), 'utf-8')
    expect(live).toContain('reviewStatus: approved')
    fs.writeFileSync(
      path.join(legacyDir, 'a.md'),
      live.replace('reviewStatus: approved', 'reviewStatus: pending'),
      'utf-8',
    )
    fs.writeFileSync(path.join(legacyDir, '.review.json'), JSON.stringify({ source: 'update' }, null, 2) + '\n', 'utf-8')

    const r = run(proj, ['review', 'diff', 'nodes', 'a', legacyTs])
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('无内容变化（仅审核字段变化）')
    expect(r.stdout).not.toContain('@@')
    expect(r.stderr).toContain('已忽略审核字段')
  })

  it('show --diff 在字段表后追加同一份 diff；show 无 --diff 行为不变（回归）', () => {
    const ts = approveV1ThenUpdate()

    const plain = run(proj, ['review', 'show', 'nodes', 'a', ts])
    expect(plain.code, plain.stderr).toBe(0)
    expect(plain.stdout).toContain('字段')
    expect(plain.stdout).toContain('a.md')
    expect(plain.stdout).not.toContain('@@')
    expect(plain.stderr).not.toContain('已忽略审核字段')

    const withDiff = run(proj, ['review', 'show', 'nodes', 'a', ts, '--diff'])
    expect(withDiff.code, withDiff.stderr).toBe(0)
    // 字段表还在
    expect(withDiff.stdout).toContain('字段')
    expect(withDiff.stdout).toContain('a.md')
    // 追加内容与 review diff 一致
    expect(withDiff.stdout).toContain('@@')
    expect(withDiff.stdout).toContain('-v1')
    expect(withDiff.stdout).toContain('+v2')
    // show 本身会打印快照主文件（含 reviewStatus，旧行为不变）；只看追加的 diff 段
    const appended = withDiff.stdout.slice(withDiff.stdout.indexOf('--- a/a.md'))
    expect(appended).not.toContain('reviewStatus')
    expect(appended).not.toContain('reviewedAt')
    expect(withDiff.stderr).toContain('已忽略审核字段')
    const diffOnly = run(proj, ['review', 'diff', 'nodes', 'a', ts])
    expect(withDiff.stdout.endsWith(diffOnly.stdout)).toBe(true)
  })

  it('show --json --diff：diff 作为 JSON 字段（stdout 仍是合法 JSON）', () => {
    const ts = approveV1ThenUpdate()
    const r = run(proj, ['review', 'show', 'nodes', 'a', ts, '--json', '--diff'])
    expect(r.code, r.stderr).toBe(0)
    const data = JSON.parse(r.stdout)
    expect(data.name).toBe('a')
    expect(data.status).toBe('pending')
    expect(data.diff.success).toBe(true)
    expect(data.diff.files[0].relPath).toBe('a.md')
    expect(data.diff.files[0].diff).toContain('+v2')
  })

  it('多文件资产按 === <relPath> === 分节', () => {
    // 工作流是目录型资产：一次导入会产生 WORKFLOW.md + meta-data/flow.json 两文件的快照
    const graphA = path.join(proj, 'graph-a.json')
    const graphB = path.join(proj, 'graph-b.json')
    const start = { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } }
    const end = { id: 'end-1', type: 'end', position: { x: 400, y: 0 }, data: { label: '结束' } }
    const mid = { id: 'process-1', type: 'process', position: { x: 200, y: 0 }, data: { label: '处理', content: '正文' } }
    fs.writeFileSync(graphA, JSON.stringify({
      nodes: [start, end],
      edges: [{ source: 'start-1', target: 'end-1', type: 'default' }],
    }), 'utf-8')
    fs.writeFileSync(graphB, JSON.stringify({
      nodes: [start, end, mid],
      edges: [
        { source: 'start-1', target: 'process-1', type: 'default' },
        { source: 'process-1', target: 'end-1', type: 'default' },
      ],
    }), 'utf-8')

    expect(run(proj, ['review', 'init']).code).toBe(0)
    expect(run(proj, ['workflow', 'import', 'wf1', '--graph-file', graphA]).code, 'import v1').toBe(0)
    const first = pendingJson(proj)
    expect(first).toHaveLength(1)
    expect(run(proj, ['review', 'approve', '--by', 'human:test', 'workflows', 'wf1', first[0].timestamp]).code, 'approve v1').toBe(0)

    expect(run(proj, ['workflow', 'import', 'wf1', '--graph-file', graphB]).code, 'import v2').toBe(0)
    const second = pendingJson(proj)
    expect(second).toHaveLength(1)

    const r = run(proj, ['review', 'diff', 'workflows', 'wf1', second[0].timestamp])
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('=== WORKFLOW.md ===')
    expect(r.stdout).toContain('=== meta-data/flow.json ===')
    expect(r.stdout).toContain('@@')
    expect(r.stdout).toContain('+') // flow.json 里的新节点是新增行
  })

  it('错误路径：条目不存在 / --context 非法 / --diff 不接受值 / 帮助列出 diff', () => {
    const ts = approveV1ThenUpdate()

    const missing = run(proj, ['review', 'diff', 'nodes', 'nope', ts])
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain('待审条目不存在')

    const badKind = run(proj, ['review', 'diff', 'nope', 'a', ts])
    expect(badKind.code).toBe(2)
    expect(badKind.stderr).toContain('未知资产类型')

    const badContext = run(proj, ['review', 'diff', 'nodes', 'a', ts, '--context', 'x'])
    expect(badContext.code).toBe(2)
    expect(badContext.stderr).toContain('--context')

    const badSwitch = run(proj, ['review', 'show', 'nodes', 'a', ts, '--diff', 'yes'])
    expect(badSwitch.code).toBe(2)
    expect(badSwitch.stderr).toContain('--diff 是开关')

    const help = run(proj, ['review', '--help'])
    expect(help.code).toBe(0)
    expect(help.stdout).toContain('ocean review diff <type> <name> <timestamp>')
    expect(help.stdout).toContain('ocean review show <type> <name> <timestamp> [--diff]')
    expect(help.stdout).toContain('--context N')

    const globalHelp = run(proj, ['--help'])
    expect(globalHelp.code).toBe(0)
    expect(globalHelp.stdout).toContain('show [--diff] | diff')
  })
})