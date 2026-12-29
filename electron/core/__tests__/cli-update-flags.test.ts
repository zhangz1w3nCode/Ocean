import { describe, expect, it, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * CLI 层回归：参数解析与 update 正文语义。
 * ocean.ts 末尾直接调用 main()，无法在 vitest 内 import，故用 build:cli 的产物以子进程方式验证。
 * 产物不存在时整组跳过（避免在未构建环境误报）。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'cli', 'ocean')
const CLI_EXISTS = fs.existsSync(CLI)

const run = (cwd: string, args: string[], stdin?: string) => {
  const r = spawnSync(CLI, [...args], {
    cwd,
    encoding: 'utf-8',
    input: stdin ?? '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

describe.skipIf(!CLI_EXISTS)('CLI update 正文语义（子进程）', () => {
  const projects: string[] = []
  let proj: string

  afterEach(() => {
    for (const p of projects.splice(0)) fs.rmSync(p, { recursive: true, force: true })
  })

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-update-'))
    projects.push(proj)
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ocean', 'asset-root.json'), JSON.stringify({ assetRoot: 'pi' }))
    run(proj, ['node', 'create', 'N', '--type', 'business', '--description', '原描述', '--content', '第一段\n\n第二段'])
  })

  it.each([
    ['node', 'create'],
    ['node', 'update'],
    ['resource', 'create'],
    ['resource', 'update'],
    ['agent', 'create'],
    ['agent', 'update'],
    ['skill', 'update'],
    ['workflow', 'connect'],
    ['workflow', 'add-branch'],
    ['workflow', 'fail'],
  ])('%s %s 缺少必填参数时返回用法错误，不创建 undefined 资产', (namespace, command) => {
    const r = run(proj, [namespace, command])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain(command === 'fail' ? '缺少参数 --instance' : '缺少参数 <name>')
    expect(r.stderr).toContain(`ocean ${namespace} ${command}`)
    expect(r.stderr).not.toContain('undefined')
    for (const dir of ['nodes', 'resources', 'agents']) {
      expect(fs.existsSync(path.join(proj, '.ocean', dir, 'undefined.md'))).toBe(false)
    }
  })

  it.each([
    ['--to', 'connect', 'wf', '--from', 'start'],
    ['--name', 'add-branch', 'wf', '--node', 'decision'],
    ['--reason', 'fail', '--instance', 'i'],
    ['--reason', 'fail', '--instance', 'i', '--reason'],
    ['--reason', 'fail', '--instance', 'i', '--reason', '  '],
  ])('workflow 拒绝缺值的必填参数 %s（JSON）', (flag, ...args) => {
    const r = run(proj, ['workflow', ...args, '--json'])
    expect(r.code).toBe(2)
    const { error } = JSON.parse(r.stderr)
    expect(error).toContain(`缺少参数 ${flag}`)
    expect(error).toContain(`ocean workflow ${args[0]}`)
  })

  it('不传 content 时报错（exit 2），文件不变', () => {
    const before = fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'N.md'), 'utf-8')
    const r = run(proj, ['node', 'update', 'N', '--type', 'decision'])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('必须提供正文')
    expect(fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'N.md'), 'utf-8')).toBe(before)
  })

  it('--content "" 与漏值统一报错，提示改用 --no-content', () => {
    const a = run(proj, ['node', 'update', 'N', '--content', ''])
    expect(a.code).toBe(2)
    expect(a.stderr).toContain('--no-content')
    const b = run(proj, ['node', 'update', 'N', '--content'])
    expect(b.code).toBe(2)
    expect(b.stderr).toContain('--no-content')
  })

  it('--no-content 只改元信息，正文与内部空行原样保留', () => {
    const r = run(proj, ['node', 'update', 'N', '--type', 'decision', '--no-content'])
    expect(r.code).toBe(0)
    const after = fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'N.md'), 'utf-8')
    expect(after).toContain('type: decision')
    expect(after).toContain('description: 原描述')
    expect(after).toContain('第一段\n\n第二段')
  })

  it('--no-content 连续三次文件逐字节不变', () => {
    const p = path.join(proj, '.ocean', 'nodes', 'N.md')
    const before = fs.readFileSync(p, 'utf-8')
    for (let i = 0; i < 3; i++) expect(run(proj, ['node', 'update', 'N', '--no-content']).code).toBe(0)
    expect(fs.readFileSync(p, 'utf-8')).toBe(before)
  })

  it('--no-content 优先于 --content', () => {
    const r = run(proj, ['node', 'update', 'N', '--no-content', '--content', '新值'])
    expect(r.code).toBe(0)
    expect(fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'N.md'), 'utf-8')).not.toContain('新值')
  })

  it('非空 --content 替换正文', () => {
    const r = run(proj, ['node', 'update', 'N', '--content', '新正文'])
    expect(r.code).toBe(0)
    expect(fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'N.md'), 'utf-8')).toContain('新正文')
  })

  it('管道输入替换正文；空管道报错', () => {
    const ok = run(proj, ['node', 'update', 'N'], '管道正文')
    expect(ok.code).toBe(0)
    expect(fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'N.md'), 'utf-8')).toContain('管道正文')
    const bad = run(proj, ['node', 'update', 'N'], '')
    expect(bad.code).toBe(2)
  })

  it('skill update 的 --description 生效且正文保留', () => {
    run(proj, ['skill', 'create', 'S', '--description', '旧描述', '--content', '技能正文'])
    const r = run(proj, ['skill', 'update', 'S', '--description', '新描述', '--no-content'])
    expect(r.code).toBe(0)
    const after = fs.readFileSync(path.join(proj, '.ocean', 'skills', 'S', 'SKILL.md'), 'utf-8')
    expect(after).toContain('description: 新描述')
    expect(after).toContain('技能正文')
  })
})

describe.skipIf(!CLI_EXISTS)('CLI 参数解析器回归（子进程）', () => {
  let proj: string

  beforeAll(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-flags-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ocean', 'asset-root.json'), JSON.stringify({ assetRoot: 'pi' }))
    run(proj, ['node', 'create', 'N', '--content', 'x'])
    run(proj, ['agent', 'create', 'A', '--content', 'y'])
  })

  afterAll(() => {
    if (proj) fs.rmSync(proj, { recursive: true, force: true })
  })

  it('--json "" 仍视为布尔开关（历史行为）', () => {
    const r = run(proj, ['node', 'list', '--json', ''])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual(['N'])
  })

  it('--inherit-skills "" 仍视为布尔开关并写入', () => {
    const r = run(proj, ['agent', 'update', 'A', '--inherit-skills', '', '--content', 'z'])
    expect(r.code).toBe(0)
    expect(fs.readFileSync(path.join(proj, '.ocean', 'agents', 'A.md'), 'utf-8')).toContain('inheritSkills')
  })
})
