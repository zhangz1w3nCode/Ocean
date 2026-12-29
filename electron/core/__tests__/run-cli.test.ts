import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * ocean run CLI 子进程回归。ocean.ts 入口直接调用 main()，不能 import；
 * 与 cli-reference.test.ts 一样依赖 build:electron 产物，不存在时整组跳过。
 */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)
const fixtures = path.join(__dirname, 'fixtures')

const projects: string[] = []

const root = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-run-cli-'))
  projects.push(dir)
  fs.mkdirSync(path.join(dir, '.ocean'), { recursive: true })
  return dir
}

const run = (project: string, args: string[], input?: string) => {
  const r = spawnSync(process.execPath, [CLI, '--root', project, ...args], {
    cwd: project,
    encoding: 'utf-8',
    input,
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

afterEach(() => {
  for (const project of projects.splice(0)) fs.rmSync(project, { recursive: true, force: true })
})

describe.skipIf(!CLI_EXISTS)('ocean run（子进程）', () => {
  it('ingest → list → show，重复 ingest 幂等，list 的 --json 是数组', () => {
    const project = root()
    const file = path.join(fixtures, 'run-codex.jsonl')
    const first = run(project, ['run', 'ingest', file, '--json'])
    expect(first.code).toBe(0)
    const firstJson = JSON.parse(first.stdout)
    expect(firstJson).toMatchObject({ harness: 'codex', run_id: 'codex-fixture-run', added: 7, damaged: 0 })

    const second = run(project, ['run', 'ingest', file, '--json'])
    expect(second.code).toBe(0)
    expect(JSON.parse(second.stdout)).toMatchObject({ added: 0, skipped: 7, total: 7 })

    const list = run(project, ['run', 'list', '--json'])
    expect(list.code).toBe(0)
    const runs = JSON.parse(list.stdout)
    expect(Array.isArray(runs)).toBe(true)
    expect(runs).toHaveLength(1)
    expect(runs[0].event_count).toBe(7)

    const show = run(project, ['run', 'show', 'codex-fixture-run', '--json', '--limit', '2'])
    expect(show.code).toBe(0)
    const detail = JSON.parse(show.stdout)
    expect(detail.events.map((event: any) => event.seq)).toEqual([6, 7])
    expect(detail.meta.event_count).toBe(7)
  })

  it('scan 目录 → 两个 run；--harness 与 auto 识别都可用', () => {
    const project = root()
    const scanDir = path.join(project, 'sessions')
    fs.mkdirSync(scanDir, { recursive: true })
    fs.copyFileSync(path.join(fixtures, 'run-codex.jsonl'), path.join(scanDir, 'a.jsonl'))
    fs.copyFileSync(path.join(fixtures, 'run-pi.jsonl'), path.join(scanDir, 'b.jsonl'))
    fs.writeFileSync(path.join(scanDir, 'ignored.txt'), 'not a session')

    const scanned = run(project, ['run', 'scan', '--dir', scanDir, '--json'])
    expect(scanned.code).toBe(0)
    const results = JSON.parse(scanned.stdout)
    expect(results).toHaveLength(2)
    expect(results.map((item: any) => item.harness).sort()).toEqual(['codex', 'pi'])

    const list = run(project, ['run', 'list', '--json'])
    expect(JSON.parse(list.stdout)).toHaveLength(2)

    const again = run(project, ['run', 'scan', '--dir', scanDir, '--json'])
    expect(JSON.parse(again.stdout).every((item: any) => item.added === 0)).toBe(true)
  })

  it('stdin ingest 与 --since 过滤', () => {
    const project = root()
    const stdin = run(project, ['run', 'ingest', '-', '--json'], fs.readFileSync(path.join(fixtures, 'run-pi.jsonl'), 'utf-8'))
    expect(stdin.code).toBe(0)
    expect(JSON.parse(stdin.stdout)).toMatchObject({ harness: 'pi', run_id: 'pi-fixture-run', added: 6 })

    const scanDir = path.join(project, 'sessions')
    fs.mkdirSync(scanDir, { recursive: true })
    const oldFile = path.join(scanDir, 'old.jsonl')
    const newFile = path.join(scanDir, 'new.jsonl')
    fs.copyFileSync(path.join(fixtures, 'run-codex.jsonl'), oldFile)
    fs.copyFileSync(path.join(fixtures, 'run-pi.jsonl'), newFile)
    fs.utimesSync(oldFile, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))

    const since = run(project, ['run', 'scan', '--dir', scanDir, '--since', '2026-01-01', '--json'])
    expect(since.code).toBe(0)
    expect(JSON.parse(since.stdout)).toHaveLength(1)
    expect(JSON.parse(since.stdout)[0].harness).toBe('pi')
  })

  it('auto 识别失败的输入返回用法错误且不写 runs', () => {
    const project = root()
    const bad = path.join(project, 'bad.jsonl')
    fs.writeFileSync(bad, '{"type":"message"}\n')
    const r = run(project, ['run', 'ingest', bad, '--json'])
    expect(r.code).toBe(2)
    expect(fs.existsSync(path.join(project, '.ocean', 'runs'))).toBe(false)
  })
})
