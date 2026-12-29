import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)
const fixtures = path.join(__dirname, 'fixtures')

const projects: string[] = []

function root(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-eval-task-'))
  projects.push(dir)
  fs.mkdirSync(path.join(dir, '.ocean'), { recursive: true })
  return dir
}

function run(project: string, args: string[]) {
  const result = spawnSync(process.execPath, [CLI, '--root', project, ...args], {
    cwd: project,
    encoding: 'utf-8',
    input: '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function prepareTrace(project: string, fixture = 'run-codex.jsonl'): string {
  const ingested = run(project, ['eval', 'trace', 'ingest', path.join(fixtures, fixture), '--json'])
  expect(ingested.code, ingested.stderr).toBe(0)
  return JSON.parse(ingested.stdout).trace_id
}

afterEach(() => {
  for (const project of projects.splice(0)) fs.rmSync(project, { recursive: true, force: true })
})

describe.skipIf(!CLI_EXISTS)('ocean eval tasks（子进程）', () => {
  it('create 重名 exit 2，空 traces / 非法 name exit 2', () => {
    const project = root()
    const created = run(project, ['eval', 'create', 'demo', '--from-trace', 't1', '--from-trace', 't2', '--window', '3', '--limit', '1', '--model', 'm-x', '--json'])
    expect(created.code, created.stderr).toBe(0)
    const body = JSON.parse(created.stdout)
    expect(body).toMatchObject({ name: 'demo', traces: ['t1', 't2'], windowBefore: 3, windowAfter: 3, limit: 1, model: 'm-x' })

    const dup = run(project, ['eval', 'create', 'demo', '--from-trace', 't1', '--json'])
    expect(dup.code).toBe(2)
    expect(dup.stderr).toContain('已存在')

    const empty = run(project, ['eval', 'create', 'empty', '--json'])
    expect(empty.code).toBe(2)

    const illegal = run(project, ['eval', 'create', 'bad/name', '--from-trace', 't1', '--json'])
    expect(illegal.code).toBe(2)
  })

  it('list 按 updatedAt 倒序；show 原样输出；search 命中 name 与正文', () => {
    const project = root()
    const a = path.join(project, '.ocean', 'eval', 'tasks', 'alpha.md')
    const b = path.join(project, '.ocean', 'eval', 'tasks', 'beta.md')
    fs.mkdirSync(path.dirname(a), { recursive: true })
    fs.writeFileSync(a, '---\nname: alpha\ntraces: [ t1 ]\nauthor: human:test\ncreatedAt: "2026-12-30T00:00:00.000Z"\nupdatedAt: "2026-12-30T00:00:00.000Z"\n---\n\n验证构建失败\n')
    fs.writeFileSync(b, '---\nname: beta\ntraces: [ t2 ]\nauthor: human:test\ncreatedAt: "2026-12-30T02:00:00.000Z"\nupdatedAt: "2026-12-30T02:00:00.000Z"\n---\n\n无关正文\n')

    const list = run(project, ['eval', 'list', '--json'])
    expect(list.code, list.stderr).toBe(0)
    expect(JSON.parse(list.stdout).map((item: any) => item.name)).toEqual(['beta', 'alpha'])

    const raw = fs.readFileSync(a, 'utf-8')
    const show = run(project, ['eval', 'show', 'alpha'])
    expect(show.code, show.stderr).toBe(0)
    expect(show.stdout).toBe(raw)

    const byName = run(project, ['eval', 'search', 'ALP', '--json'])
    expect(JSON.parse(byName.stdout).map((item: any) => item.name)).toEqual(['alpha'])
    const byBody = run(project, ['eval', 'search', '构建', '--json'])
    expect(JSON.parse(byBody.stdout).map((item: any) => item.name)).toEqual(['alpha'])
  })

  it('run --dry-run 不写候选/批次，输出每条 trace 的锚点与模型', () => {
    const project = root()
    const traceId = prepareTrace(project)
    expect(run(project, ['eval', 'trace', 'anchor', traceId, '--json']).code).toBe(0)
    expect(run(project, ['eval', 'create', 'dry', '--from-trace', traceId, '--window', '3', '--limit', '1', '--json']).code).toBe(0)

    const dry = run(project, ['eval', 'run', 'dry', '--dry-run', '--json'])
    expect(dry.code, dry.stderr).toBe(0)
    const result = JSON.parse(dry.stdout)
    expect(result.dryRun).toBe(true)
    expect(result.planned).toHaveLength(1)
    expect(result.planned[0].trace_id).toBe(traceId)
    expect(result.planned[0].anchors).toBe(1)
    expect(fs.existsSync(path.join(project, '.ocean', 'eval', 'batches'))).toBe(false)
    expect(fs.existsSync(path.join(project, '.ocean', 'candidates'))).toBe(false)
  })

  it('全部 trace 不存在：skipped 列出它们且 exit 1', () => {
    const project = root()
    expect(run(project, ['eval', 'create', 'missing', '--from-trace', 'no-1', '--from-trace', 'no-2', '--json']).code).toBe(0)
    const result = run(project, ['eval', 'run', 'missing', '--json'])
    expect(result.code).toBe(1)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.batches).toEqual([])
    expect(parsed.skipped.map((item: any) => item.trace_id)).toEqual(['no-1', 'no-2'])
  })
})
