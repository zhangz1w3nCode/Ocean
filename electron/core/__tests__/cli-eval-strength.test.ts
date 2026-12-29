import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * CLI 层回归：ocean eval strength（record / list / show）。
 * ocean.ts 末尾直接调用 main()，无法在 vitest 内 import，故用 tsc 产物以子进程验证。
 * 产物不存在时整组跳过（与 cli-reference.test.ts 同一模式）。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)

const projects: string[] = []

const project = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-eval-'))
  projects.push(root)
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  return root
}

const run = (root: string, args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, '--root', root, ...args], {
    cwd: root,
    encoding: 'utf-8',
    input: '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

afterEach(() => {
  for (const root of projects.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!CLI_EXISTS)('ocean eval strength CLI（子进程）', () => {
  it('record 三条事件后 list 分值/状态正确，重复 id 不重复计分', () => {
    const root = project()
    const create = run(root, ['eval', 'strength', 'record', 'nodes/示例', '--event', 'create', '--id', 'evt-1', '--json'])
    expect(create.code, create.stderr).toBe(0)
    const created = JSON.parse(create.stdout)
    expect(created).toMatchObject({ recorded: true, duplicate: false })
    expect(created.asset).toMatchObject({ key: 'nodes/示例', score: 2, eventCount: 1, status: 'active' })
    expect(created.event).toMatchObject({ id: 'evt-1', event: 'create', delta: 2, actor: 'human', assetCommit: '', note: '' })

    const duplicate = run(root, ['eval', 'strength', 'record', 'nodes/示例', '--event', 'create', '--id', 'evt-1', '--json'])
    expect(duplicate.code, duplicate.stderr).toBe(0)
    const dup = JSON.parse(duplicate.stdout)
    expect(dup).toMatchObject({ recorded: false, duplicate: true })
    expect(dup.asset).toMatchObject({ score: 2, eventCount: 1 })

    expect(run(root, ['eval', 'strength', 'record', 'nodes/示例', '--event', 'disagree', '--id', 'evt-2', '--json']).code).toBe(0)
    const retired = run(root, ['eval', 'strength', 'record', 'nodes/示例', '--event', 'disagree', '--id', 'evt-3', '--json'])
    expect(retired.code, retired.stderr).toBe(0)
    const retiredJson = JSON.parse(retired.stdout)
    expect(retiredJson.asset).toMatchObject({ score: 0, eventCount: 3, status: 'retired' })

    const listed = run(root, ['eval', 'strength', 'list', '--json'])
    expect(listed.code, listed.stderr).toBe(0)
    expect(JSON.parse(listed.stdout)).toEqual([
      expect.objectContaining({ kind: 'nodes', name: '示例', score: 0, eventCount: 3, status: 'retired' }),
    ])

    const shown = run(root, ['eval', 'strength', 'show', 'nodes/示例', '--json'])
    expect(shown.code, shown.stderr).toBe(0)
    const shownJson = JSON.parse(shown.stdout)
    expect(shownJson.asset).toMatchObject({ score: 0, eventCount: 3, status: 'retired' })
    expect(shownJson.events.map((event: any) => event.id)).toEqual(['evt-1', 'evt-2', 'evt-3'])

    // 退役只是建议：资产文件不存在，也没有被创建
    expect(fs.existsSync(path.join(root, '.ocean', 'nodes', '示例.md'))).toBe(false)
    const lines = fs.readFileSync(path.join(root, '.ocean', 'eval', 'strength.jsonl'), 'utf-8').trim().split('\n')
    expect(lines).toHaveLength(3)
  })

  it('损坏行容错：show/list 仍可用并在 stderr 报警告', () => {
    const root = project()
    expect(run(root, ['eval', 'strength', 'record', 'nodes/a', '--event', 'create', '--id', 'ok', '--json']).code).toBe(0)
    fs.appendFileSync(path.join(root, '.ocean', 'eval', 'strength.jsonl'), '{broken\n', 'utf-8')
    const shown = run(root, ['eval', 'strength', 'show', 'nodes/a', '--json'])
    expect(shown.code, shown.stderr).toBe(0)
    expect(JSON.parse(shown.stdout).asset.score).toBe(2)
    expect(shown.stderr).toContain('警告')
    expect(shown.stderr).toContain('第 2 行')
    const listed = run(root, ['eval', 'strength', 'list', '--json'])
    expect(listed.code, listed.stderr).toBe(0)
    expect(JSON.parse(listed.stdout)[0].score).toBe(2)
    expect(listed.stderr).toContain('警告')
  })

  it('--commit 与 --actor 写入事件；非法用法 exit 2', () => {
    const root = project()
    const ok = run(root, [
      'eval', 'strength', 'record', 'agents/reviewer', '--event', 'agree', '--id', 'a1',
      '--commit', 'abcdef1', '--actor', 'agent:reviewer-1', '--note', '审阅通过', '--json',
    ])
    expect(ok.code, ok.stderr).toBe(0)
    expect(JSON.parse(ok.stdout).event).toMatchObject({
      assetCommit: 'abcdef1',
      actor: 'agent:reviewer-1',
      note: '审阅通过',
    })

    const badEvent = run(root, ['eval', 'strength', 'record', 'nodes/a', '--event', 'approve', '--json'])
    expect(badEvent.code).toBe(2)
    expect(badEvent.stderr).toContain('--event 只接受')

    const badActor = run(root, ['eval', 'strength', 'record', 'nodes/a', '--event', 'agree', '--actor', 'system', '--json'])
    expect(badActor.code).toBe(2)
    expect(badActor.stderr).toContain('actor 只能是')

    const badRef = run(root, ['eval', 'strength', 'record', 'tasks/a', '--event', 'create', '--json'])
    expect(badRef.code).toBe(2)
    expect(badRef.stderr).toContain('未知资产类型')

    const missingRef = run(root, ['eval', 'strength', 'record', '--json'])
    expect(missingRef.code).toBe(2)
    expect(missingRef.stderr).toContain('缺少参数')
  })

  it('help 已注册 eval / eval strength', () => {
    const root = project()
    const top = run(root, ['eval', '--help'])
    expect(top.code, top.stderr).toBe(0)
    expect(top.stdout).toContain('资产后验评估')
    expect(top.stdout).toContain('strength')
    const strength = run(root, ['eval', 'strength', '--help'])
    expect(strength.code, strength.stderr).toBe(0)
    expect(strength.stdout).toContain('ocean eval strength')
    expect(strength.stdout).toContain('record <kind>/<name>')
  })
})

