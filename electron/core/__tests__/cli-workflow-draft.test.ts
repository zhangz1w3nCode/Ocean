import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * CLI 层回归：workflow 图编辑 = 草稿 → save 两段式。
 * 用 build:cli 的产物以子进程方式验证参数解析与真实队列目录；
 * 产物不存在时整组跳过（避免在未构建环境误报）。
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

const queueEntries = (root: string, name: string): string[] => {
  const dir = path.join(root, '.ocean', 'reviewQueue', 'workflows', name)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => /^\d{10,}$/.test(f)).sort()
}

const liveDir = (root: string, name: string) => path.join(root, '.ocean', 'workflows', name)
const draftFile = (root: string, name: string) =>
  path.join(root, '.ocean', 'reviewDraft', 'workflows', `${name}.json`)

describe.skipIf(!CLI_EXISTS)('CLI workflow 草稿 → save（子进程）', () => {
  const projects: string[] = []
  let proj: string

  const boot = () => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-wfdraft-'))
    projects.push(proj)
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
    const r = run(proj, ['review', 'init'])
    expect(r.code, r.stderr).toBe(0)
  }

  beforeEach(boot)

  afterEach(() => {
    for (const p of projects.splice(0)) fs.rmSync(p, { recursive: true, force: true })
  })

  it('create 只建草稿：线上无目录、队列 0 条、draft 可查', () => {
    const created = run(proj, ['workflow', 'create', 'wf1', '--description', '说明'])
    expect(created.code, created.stderr).toBe(0)
    expect(created.stdout).toContain('reviewDraft/workflows/wf1.json')
    expect(fs.existsSync(liveDir(proj, 'wf1'))).toBe(false)
    expect(queueEntries(proj, 'wf1')).toHaveLength(0)
    const draftJson = JSON.parse(fs.readFileSync(draftFile(proj, 'wf1'), 'utf-8'))
    expect(draftJson.flow.description).toBe('说明')

    const draft = run(proj, ['workflow', 'draft', 'wf1', '--json'])
    expect(draft.code, draft.stderr).toBe(0)
    const status = JSON.parse(draft.stdout)
    expect(status).toMatchObject({ name: 'wf1', hasDraft: true, nodes: 2, edges: 1 })
    expect(status.baseCommit).toMatch(/^[0-9a-f]{40}$/)
  })

  it('create → add-node → connect → generate：全程 0 条待审、线上无变化、节点不丢', () => {
    expect(run(proj, ['workflow', 'create', 'wf1']).code).toBe(0)

    const added = run(proj, ['workflow', 'add-node', 'wf1', '--type', 'process', '--label', '处理', '--content', '正文', '--json'])
    expect(added.code, added.stderr).toBe(0)
    const nodeId = JSON.parse(added.stdout).nodeId as string
    expect(nodeId).toBeTruthy()

    // 旧实现：connect 读线上 flow.json（还是 start-1/end-1）→ 报「节点不存在」
    const c1 = run(proj, ['workflow', 'connect', 'wf1', '--from', 'start-1', '--to', nodeId])
    expect(c1.code, c1.stderr).toBe(0)
    const c2 = run(proj, ['workflow', 'connect', 'wf1', '--from', nodeId, '--to', 'end-1'])
    expect(c2.code, c2.stderr).toBe(0)
    const gen = run(proj, ['workflow', 'generate', 'wf1'])
    expect(gen.code, gen.stderr).toBe(0)

    expect(queueEntries(proj, 'wf1')).toHaveLength(0)
    expect(fs.existsSync(liveDir(proj, 'wf1'))).toBe(false)

    // generate 也作用在同一份草稿上（旧实现这里会退回 start-1/end-1，丢节点）
    const flow = JSON.parse(run(proj, ['workflow', 'read-flow', 'wf1', '--json']).stdout)
    expect(flow.nodes.map((n: any) => n.id)).toEqual(['start-1', 'end-1', nodeId])
    expect(flow.edges).toHaveLength(3)
  })

  it('save：恰好 1 条待审，快照含两文件、草稿删除；通过后线上包含全部节点', () => {
    expect(run(proj, ['workflow', 'create', 'wf1']).code).toBe(0)
    const added = run(proj, ['workflow', 'add-node', 'wf1', '--type', 'process', '--label', '处理', '--content', '正文', '--json'])
    const nodeId = JSON.parse(added.stdout).nodeId as string
    expect(nodeId).toBeTruthy()
    expect(run(proj, ['workflow', 'connect', 'wf1', '--from', 'start-1', '--to', nodeId]).code).toBe(0)

    const saved = run(proj, ['workflow', 'save', 'wf1'])
    expect(saved.code, saved.stderr).toBe(0)
    expect(saved.stdout).toContain('queued workflows/wf1/')

    const entries = queueEntries(proj, 'wf1')
    expect(entries).toHaveLength(1)
    const snapshotDir = path.join(proj, '.ocean', 'reviewQueue', 'workflows', 'wf1', entries[0])
    expect(fs.existsSync(path.join(snapshotDir, 'WORKFLOW.md'))).toBe(true)
    expect(fs.existsSync(path.join(snapshotDir, 'meta-data', 'flow.json'))).toBe(true)
    // 快照除此之外只允许 .review.json（队列元数据）
    expect(fs.readdirSync(snapshotDir).filter((f) => f !== '.review.json').sort()).toEqual(['WORKFLOW.md', 'meta-data'])
    expect(fs.existsSync(draftFile(proj, 'wf1'))).toBe(false)

    const approved = run(proj, ['review', 'approve', '--by', 'human:test', 'workflows', 'wf1', entries[0]])
    expect(approved.code, approved.stderr).toBe(0)
    const flow = JSON.parse(fs.readFileSync(path.join(liveDir(proj, 'wf1'), 'meta-data', 'flow.json'), 'utf-8'))
    expect(flow.nodes.map((n: any) => n.id)).toEqual(['start-1', 'end-1', nodeId])
    expect(fs.existsSync(path.join(liveDir(proj, 'wf1'), 'WORKFLOW.md'))).toBe(true)
    expect(queueEntries(proj, 'wf1')).toHaveLength(0)
  })

  it('save 校验失败：非 0 退出、草稿保留、队列仍 0 条', () => {
    expect(run(proj, ['workflow', 'create', 'wf1']).code).toBe(0)
    expect(run(proj, ['workflow', 'remove-node', 'wf1', '--node', 'end-1']).code).toBe(0)

    const saved = run(proj, ['workflow', 'save', 'wf1'])
    expect(saved.code).toBe(1)
    expect(saved.stderr).toContain('缺少结束节点')
    expect(fs.existsSync(draftFile(proj, 'wf1'))).toBe(true)
    expect(queueEntries(proj, 'wf1')).toHaveLength(0)
    expect(fs.existsSync(liveDir(proj, 'wf1'))).toBe(false)
  })

  it('import --graph-file：1 条待审、无草稿残留', () => {
    const graph = path.join(proj, 'graph.json')
    fs.writeFileSync(graph, JSON.stringify({
      nodes: [
        { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
        { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
      ],
      edges: [{ source: 'start-1', target: 'end-1', type: 'default' }],
    }), 'utf-8')

    const imported = run(proj, ['workflow', 'import', 'wf-imp', '--graph-file', graph])
    expect(imported.code, imported.stderr).toBe(0)
    expect(imported.stdout).toContain('queued workflows/wf-imp/')
    expect(queueEntries(proj, 'wf-imp')).toHaveLength(1)
    expect(fs.existsSync(draftFile(proj, 'wf-imp'))).toBe(false)
    expect(JSON.parse(run(proj, ['workflow', 'draft', 'wf-imp', '--json']).stdout).hasDraft).toBe(false)
  })

  it('list 标记草稿：文本加 *，--json 输出 draft: true', () => {
    expect(run(proj, ['workflow', 'create', 'live-wf']).code).toBe(0)
    expect(run(proj, ['workflow', 'save', 'live-wf']).code).toBe(0)
    expect(run(proj, ['review', 'approve', '--by', 'human:test', 'workflows', 'live-wf', queueEntries(proj, 'live-wf')[0]]).code).toBe(0)
    expect(run(proj, ['workflow', 'create', 'draft-only']).code).toBe(0)

    const text = run(proj, ['workflow', 'list'])
    expect(text.stdout).toContain('live-wf')
    expect(text.stdout).toContain('draft-only *')

    const json = JSON.parse(run(proj, ['workflow', 'list', '--json']).stdout) as Array<{ name: string; draft: boolean; id: string }>
    expect(json.map(({ name, draft }) => ({ name, draft }))).toEqual([
      { name: 'draft-only', draft: true },
      { name: 'live-wf', draft: false },
    ])
    // id 稳定：草稿 flow.id 与已通过 WORKFLOW.md 的 id: 是同一个，而不是每次现场生成
    const draftOnlyId = JSON.parse(fs.readFileSync(draftFile(proj, 'draft-only'), 'utf-8')).flow.id
    expect(json[0].id).toBe(draftOnlyId)
    expect(json[1].id).toMatch(/^wf-\d+$/)
    expect(fs.readFileSync(path.join(liveDir(proj, 'live-wf'), 'WORKFLOW.md'), 'utf-8')).toContain(`id: ${json[1].id}`)
  })

  it('discard：删除草稿，线上不受影响', () => {
    expect(run(proj, ['workflow', 'create', 'wf1']).code).toBe(0)
    expect(run(proj, ['workflow', 'discard', 'wf1']).code).toBe(0)
    expect(fs.existsSync(draftFile(proj, 'wf1'))).toBe(false)
    const again = run(proj, ['workflow', 'discard', 'wf1'])
    expect(again.code).toBe(1)
    expect(again.stderr).toContain('没有草稿')
  })

  it('workflow --help：两段式说明 + 破坏性变更提示', () => {
    const help = run(proj, ['workflow', '--help'])
    expect(help.code).toBe(0)
    expect(help.stdout).toContain('草稿期')
    expect(help.stdout).toContain('save <name>')
    expect(help.stdout).toContain('破坏性变更')
    expect(help.stdout).toContain('编辑期只改草稿')
  })
})