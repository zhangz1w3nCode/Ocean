import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * CLI 层回归：workflow 的 id 在 create（草稿）→ save → approve（线上）全链路稳定，
 * 且旧文件（无 id:）在 list --json 里退化为工作流名。
 * 用 build:electron 的产物以子进程方式验证；产物不存在时整组跳过。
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

const draftFile = (root: string, name: string) =>
  path.join(root, '.ocean', 'reviewDraft', 'workflows', `${name}.json`)
const liveDir = (root: string, name: string) => path.join(root, '.ocean', 'workflows', name)
const queueEntries = (root: string, name: string): string[] => {
  const dir = path.join(root, '.ocean', 'reviewQueue', 'workflows', name)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => /^\d{10,}$/.test(f)).sort()
}
const listJson = (root: string): Array<{ name: string; draft: boolean; id: string }> => {
  const r = run(root, ['workflow', 'list', '--json'])
  expect(r.code, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}

describe.skipIf(!CLI_EXISTS)('CLI workflow id 稳定（子进程）', () => {
  let proj: string

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-wfid-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
    const r = run(proj, ['review', 'init'])
    expect(r.code, r.stderr).toBe(0)
  })

  afterEach(() => {
    fs.rmSync(proj, { recursive: true, force: true })
  })

  it('create → save → approve：id 始终一致，落盘 WORKFLOW.md 含 id:', () => {
    expect(run(proj, ['workflow', 'create', 'wf1']).code).toBe(0)
    const draftId = JSON.parse(fs.readFileSync(draftFile(proj, 'wf1'), 'utf-8')).flow.id
    expect(draftId).toMatch(/^wf-\d+$/)

    // 草稿期 list --json 已能看到稳定 id
    expect(listJson(proj)).toEqual([{ name: 'wf1', draft: true, id: draftId }])

    const saved = run(proj, ['workflow', 'save', 'wf1'])
    expect(saved.code, saved.stderr).toBe(0)
    const entry = queueEntries(proj, 'wf1')[0]
    expect(entry).toBeTruthy()
    const snapshotMd = fs.readFileSync(
      path.join(proj, '.ocean', 'reviewQueue', 'workflows', 'wf1', entry, 'WORKFLOW.md'),
      'utf-8',
    )
    expect(snapshotMd).toContain(`id: ${draftId}`)

    expect(run(proj, ['review', 'approve', 'workflows', 'wf1', entry]).code).toBe(0)
    const liveMd = fs.readFileSync(path.join(liveDir(proj, 'wf1'), 'WORKFLOW.md'), 'utf-8')
    expect(liveMd).toContain(`id: ${draftId}`)

    // 通过后（线上）与重新列出的 id 与草稿期一致
    expect(listJson(proj)).toEqual([{ name: 'wf1', draft: false, id: draftId }])
  })

  it('旧工作流（WORKFLOW.md 无 id:）在 list --json 里退化为 name', () => {
    const dir = liveDir(proj, 'legacy')
    fs.mkdirSync(path.join(dir, 'meta-data'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'WORKFLOW.md'), '---\ntype: workflow\nname: legacy\n---\n\n# legacy\n', 'utf-8')
    fs.writeFileSync(path.join(dir, 'meta-data', 'flow.json'), JSON.stringify({ nodes: [], edges: [] }), 'utf-8')

    expect(listJson(proj)).toEqual([{ name: 'legacy', draft: false, id: 'legacy' }])
  })
})