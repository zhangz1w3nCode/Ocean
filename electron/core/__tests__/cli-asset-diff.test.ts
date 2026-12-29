import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * `ocean diff` 的 CLI 层回归（真实子进程 + build:cli 产物）。
 * 产物不存在时整组跳过（与 cli-review-diff.test.ts 同一约定）。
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

describe.skipIf(!CLI_EXISTS)('CLI ocean diff（子进程）', () => {
  let proj: string

  const pendingJson = (): Array<{ kind: string; name: string; timestamp: string }> => {
    const r = run(proj, ['review', 'list', '--json'])
    expect(r.code, r.stderr).toBe(0)
    return JSON.parse(r.stdout)
  }

  const git = (args: string[]): string =>
    spawnSync('git', args, { cwd: proj, encoding: 'utf-8' }).stdout || ''

  const oceanDir = (): string => path.join(proj, '.ocean')

  const commitAll = (message: string): void => {
    const add = spawnSync('git', ['-C', oceanDir(), 'add', '-A', '-f', '.'], { encoding: 'utf-8' })
    expect(add.status, add.stderr).toBe(0)
    const commit = spawnSync(
      'git',
      ['-C', oceanDir(), '-c', 'user.email=ocean@local', '-c', 'user.name=Ocean', 'commit', '-q', '-m', message],
      { encoding: 'utf-8' },
    )
    expect(commit.status, commit.stderr).toBe(0)
  }

  // 两个**已通过**版本：v1 通过 → 更新到 v2 → v2 通过（每条 approve 各产生一个提交）
  const twoApprovedVersions = (): void => {
    expect(run(proj, ['review', 'init']).code).toBe(0)
    expect(run(proj, ['node', 'create', 'a', '--content', 'v1']).code, 'create v1').toBe(0)
    let pending = pendingJson()
    expect(pending).toHaveLength(1)
    expect(run(proj, ['review', 'approve', '--by', 'human:test', 'nodes', 'a', pending[0].timestamp]).code, 'approve v1').toBe(0)

    expect(run(proj, ['node', 'update', 'a', '--content', 'v2']).code, 'update v2').toBe(0)
    pending = pendingJson()
    expect(pending).toHaveLength(1)
    expect(run(proj, ['review', 'approve', '--by', 'human:test', 'nodes', 'a', pending[0].timestamp]).code, 'approve v2').toBe(0)
  }

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-diff-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(proj, { recursive: true, force: true })
  })

  it('文本输出：=== <relPath> (<status>) === 分节 + 标准 unified diff（含 @@）', () => {
    twoApprovedVersions()
    const r = run(proj, ['diff', 'nodes', 'a', '--from', 'HEAD~1'])
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('=== a.md (M) ===')
    expect(r.stdout).toContain('--- a/a.md')
    expect(r.stdout).toContain('+++ b/a.md')
    expect(r.stdout).toContain('@@')
    expect(r.stdout).toContain('-v1')
    expect(r.stdout).toContain('+v2')
    // 两条已通过版本的审核字段是噪声
    expect(r.stdout).not.toContain('reviewStatus')
    expect(r.stdout).not.toContain('reviewedAt')
    // 提示走 stderr，不混进可管道的 diff 正文
    expect(r.stderr).toContain('已忽略审核字段')
    expect(r.stdout).not.toContain('已忽略审核字段')
  })

  it('--json：{ success, from, to, files: [{ relPath, status, binary, adds, dels, diff }] }', () => {
    twoApprovedVersions()
    const r = run(proj, ['diff', 'nodes', 'a', '--from', 'HEAD~1', '--to', 'HEAD', '--json'])
    expect(r.code, r.stderr).toBe(0)
    const data = JSON.parse(r.stdout)
    expect(data.success).toBe(true)
    expect(data.from).toMatch(/^[0-9a-f]{40}$/)
    expect(data.to).toMatch(/^[0-9a-f]{40}$/)
    expect(Array.isArray(data.files)).toBe(true)
    expect(data.files).toHaveLength(1)
    expect(data.files[0]).toMatchObject({ relPath: 'a.md', status: 'M', binary: false })
    expect(data.files[0].adds).toBeGreaterThan(0)
    expect(data.files[0].dels).toBeGreaterThan(0)
    expect(typeof data.files[0].diff).toBe('string')
    expect(data.files[0].diff).toContain('@@')
    expect(data.files[0].diff).toContain('+v2')
    expect(data.note).toContain('已忽略审核字段')
  })

  it('--context 同时作用于文本与 JSON 的 diff 字段', () => {
    twoApprovedVersions()
    const text = run(proj, ['diff', 'nodes', 'a', '--from', 'HEAD~1', '--context', '0'])
    expect(text.code, text.stderr).toBe(0)
    expect(text.stdout).toMatch(/@@ -\d+,1 \+\d+,1 @@/)

    const json = run(proj, ['diff', 'nodes', 'a', '--from', 'HEAD~1', '--context', '0', '--json'])
    expect(json.code, json.stderr).toBe(0)
    expect(JSON.parse(json.stdout).files[0].diff).toMatch(/@@ -\d+,1 \+\d+,1 @@/)
  })

  it('无差异：文本「两个版本之间没有内容差异」，JSON files 为空数组', () => {
    twoApprovedVersions()
    const text = run(proj, ['diff', 'nodes', 'a', '--from', 'HEAD', '--to', 'HEAD'])
    expect(text.code, text.stderr).toBe(0)
    expect(text.stdout).toContain('两个版本之间没有内容差异')
    expect(text.stdout).not.toContain('@@')
    // 逐字节相同的自比：审核字段没有任何东西被隐藏，不该提示
    expect(text.stderr).not.toContain('已忽略审核字段')

    const json = run(proj, ['diff', 'nodes', 'a', '--from', 'HEAD', '--to', 'HEAD', '--json'])
    expect(json.code, json.stderr).toBe(0)
    const data = JSON.parse(json.stdout)
    expect(data.success).toBe(true)
    expect(data.files).toEqual([])
    expect(data.note).toBeUndefined()
  })

  it('目录型资产：M / A / D 分节，运行期 instance/ 不出现', () => {
    twoApprovedVersions()
    const wf = path.join(proj, '.ocean', 'workflows', 'wf1')
    fs.mkdirSync(path.join(wf, 'meta-data'), { recursive: true })
    fs.mkdirSync(path.join(wf, 'instance', 'run-1'), { recursive: true })
    fs.writeFileSync(path.join(wf, 'WORKFLOW.md'), '---\nname: wf1\n---\n\n旧流程\n', 'utf-8')
    fs.writeFileSync(path.join(wf, 'meta-data', 'flow.json'), '{"nodes":[]}\n', 'utf-8')
    fs.writeFileSync(path.join(wf, 'instance', 'run-1', 'state.json'), '{"step":1}\n', 'utf-8')
    commitAll('wf v1')

    fs.writeFileSync(path.join(wf, 'WORKFLOW.md'), '---\nname: wf1\n---\n\n新流程\n', 'utf-8')
    fs.writeFileSync(path.join(wf, 'meta-data', 'new.json'), '{}\n', 'utf-8')
    fs.writeFileSync(path.join(wf, 'instance', 'run-1', 'state.json'), '{"step":2}\n', 'utf-8')
    fs.rmSync(path.join(wf, 'meta-data', 'flow.json'))
    commitAll('wf v2')

    const r = run(proj, ['diff', 'workflows', 'wf1', '--from', 'HEAD~1'])
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('=== WORKFLOW.md (M) ===')
    expect(r.stdout).toContain('=== meta-data/flow.json (D) ===')
    expect(r.stdout).toContain('=== meta-data/new.json (A) ===')
    expect(r.stdout).not.toContain('instance')
    expect(r.stdout).toContain('+新流程')
  })

  it('错误路径：未托管 / 非法 ref / 资产不存在 / 缺 --from / 非法 kind / 非法 context', () => {
    // 未托管（还没 review init）
    const unmanaged = proj
    const noHistory = run(unmanaged, ['diff', 'nodes', 'a', '--from', 'HEAD~1'])
    expect(noHistory.code).toBe(1)
    expect(noHistory.stderr).toContain('需开启资产托管后才有版本历史')

    // 未托管 + --json：stdout 仍是合法 JSON，退出码非 0
    const noHistoryJson = run(unmanaged, ['diff', 'nodes', 'a', '--from', 'HEAD~1', '--json'])
    expect(noHistoryJson.code).toBe(1)
    const payload = JSON.parse(noHistoryJson.stdout)
    expect(payload.success).toBe(false)
    expect(payload.error).toContain('需开启资产托管后才有版本历史')

    twoApprovedVersions()

    const badRef = run(proj, ['diff', 'nodes', 'a', '--from', 'no-such-ref'])
    expect(badRef.code).toBe(1)
    expect(badRef.stderr).toContain('非法的 --from 引用')

    const badRefJson = run(proj, ['diff', 'nodes', 'a', '--from', 'no-such-ref', '--json'])
    expect(badRefJson.code).toBe(1)
    expect(JSON.parse(badRefJson.stdout).success).toBe(false)

    const missingAsset = run(proj, ['diff', 'nodes', '不存在', '--from', 'HEAD~1'])
    expect(missingAsset.code).toBe(1)
    expect(missingAsset.stderr).toContain('两个版本里都不存在')
    expect(missingAsset.stderr).toContain('ocean review list --status approved')

    // --from 必填
    const noFrom = run(proj, ['diff', 'nodes', 'a'])
    expect(noFrom.code).toBe(2)
    expect(noFrom.stderr).toContain('--from')

    // --json 下用法错误也走同一个 JSON 契约（退出码仍是用法错误 2）
    const noFromJson = run(proj, ['diff', 'nodes', 'a', '--json'])
    expect(noFromJson.code).toBe(2)
    const noFromPayload = JSON.parse(noFromJson.stdout)
    expect(noFromPayload.success).toBe(false)
    expect(noFromPayload.error).toContain('--from')

    const badKind = run(proj, ['diff', 'tasks', 'a', '--from', 'HEAD~1'])
    expect(badKind.code).toBe(2)
    expect(badKind.stderr).toContain('未知资产类型')

    const badContext = run(proj, ['diff', 'nodes', 'a', '--from', 'HEAD~1', '--context', 'x'])
    expect(badContext.code).toBe(2)
    expect(badContext.stderr).toContain('--context')
  })

  it('帮助：ocean diff --help 与顶层 --help 都列出 diff', () => {
    const help = run(proj, ['diff', '--help'])
    expect(help.code, help.stderr).toBe(0)
    expect(help.stdout).toContain('ocean diff <kind> <name> --from <ref>')
    expect(help.stdout).toContain('ocean review diff <type> <name> <timestamp>')
    expect(help.stdout).toContain('--context N')

    const globalHelp = run(proj, ['--help'])
    expect(globalHelp.code, globalHelp.stderr).toBe(0)
    expect(globalHelp.stdout).toContain('diff        同一已通过资产在两个 git 版本')
  })

  it('回归：ocean review diff 的输出格式不受影响（仍是待审 vs 线上，无 (M) 分节）', () => {
    twoApprovedVersions()
    expect(run(proj, ['node', 'update', 'a', '--content', 'v3']).code).toBe(0)
    const pending = pendingJson()
    expect(pending).toHaveLength(1)

    const r = run(proj, ['review', 'diff', 'nodes', 'a', pending[0].timestamp])
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain('-v2')
    expect(r.stdout).toContain('+v3')
    // 新命令的分节头不应混进 review diff
    expect(r.stdout).not.toContain('(M) ===')
    expect(r.stdout).not.toContain('两个版本之间没有内容差异')
  })
})