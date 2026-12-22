import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * CLI 层回归（P2-24）：旧单文件工作流检测提示 + migrate-legacy 迁移。
 * 用 build:electron 产物以子进程方式验证；产物不存在时整组跳过。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)

const run = (cwd: string, args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf-8',
    input: '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

const FLOW = {
  nodes: [
    { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
    { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
  ],
  edges: [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }],
}

const legacyMd = (name: string) =>
  ['---', 'type: workflow', `id: ${name}-id`, `name: ${name}`, `flowData: '${JSON.stringify(FLOW)}'`, '---', '', `# ${name}`, ''].join('\n')

describe.skipIf(!CLI_EXISTS)('CLI 旧单文件工作流（子进程）', () => {
  let proj: string

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-legacy-'))
    fs.mkdirSync(path.join(proj, '.ocean', 'workflows'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(proj, { recursive: true, force: true })
  })

  it('workflow list 提示旧文件；migrate-legacy 迁移后列表可见', () => {
    fs.writeFileSync(path.join(proj, '.ocean', 'workflows', 'old.md'), legacyMd('old'), 'utf-8')

    const listed = run(proj, ['workflow', 'list'])
    expect(listed.code, listed.stderr).toBe(0)
    expect(listed.stdout).toContain('旧单文件工作流')
    expect(listed.stdout).toContain('migrate-legacy')

    const migrated = run(proj, ['workflow', 'migrate-legacy', '--json'])
    expect(migrated.code, migrated.stderr).toBe(0)
    const res = JSON.parse(migrated.stdout)
    expect(res.migrated.map((m: any) => m.name)).toEqual(['old'])
    expect(fs.existsSync(path.join(proj, '.ocean', 'workflows', 'old.md'))).toBe(false)
    expect(fs.existsSync(path.join(proj, '.ocean', 'workflows', 'old', 'WORKFLOW.md'))).toBe(true)

    // 迁移后列表里能看到（--json 结构与迁移前一致）
    const after = run(proj, ['workflow', 'list', '--json'])
    expect(after.code, after.stderr).toBe(0)
    expect(JSON.parse(after.stdout)).toEqual([{ name: 'old', draft: false, id: 'old-id' }])
    expect(after.stderr).not.toContain('旧单文件工作流')
  })

  it('迁移失败时非 0 退出并逐条列出原因（成功项仍完成）', () => {
    fs.writeFileSync(path.join(proj, '.ocean', 'workflows', 'ok.md'), legacyMd('ok'), 'utf-8')
    fs.writeFileSync(path.join(proj, '.ocean', 'workflows', 'bad.md'), '---\ntype: workflow\nname: bad\n---\n\n# bad\n', 'utf-8')

    const res = run(proj, ['workflow', 'migrate-legacy'])
    expect(res.code).toBe(1)
    expect(res.stdout).toContain('ok')
    expect(res.stdout).toContain('bad')
    expect(fs.existsSync(path.join(proj, '.ocean', 'workflows', 'ok', 'meta-data', 'flow.json'))).toBe(true)
    expect(fs.existsSync(path.join(proj, '.ocean', 'workflows', 'bad.md'))).toBe(true)
  })

  it('托管开启时 migrate-legacy 被结构性守卫拒绝', () => {
    fs.writeFileSync(path.join(proj, '.ocean', 'workflows', 'old.md'), legacyMd('old'), 'utf-8')
    expect(run(proj, ['review', 'init']).code).toBe(0)
    const res = run(proj, ['workflow', 'migrate-legacy'])
    expect(res.code).toBe(1)
    expect(res.stderr).toContain('审核托管中暂不支持迁移旧单文件工作流')
    expect(fs.existsSync(path.join(proj, '.ocean', 'workflows', 'old.md'))).toBe(true)
  })
})