import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { initReviewGit } from '../review-git'
import { listQueue } from '../review-queue'
import { approveEntry } from '../review-actions'
import { saveAsset } from '../asset-write'
import { validateFlow } from '../workflow-validate'
import { readDraft, workflowDraftPath } from '../workflow-draft'
import * as wf from '../workflow'

/**
 * CLI 工作流「草稿 → save」模型：编辑期只改草稿，save 才提交一次。
 * 全部落在真实 tmp 仓库（含开启托管后的 .ocean/.git），断言队列目录与 git 实际状态。
 */

function tmpProject(managed = false): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-wfdraft-'))
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  if (managed) {
    const res = initReviewGit(root)
    expect(res.success).toBe(true)
  }
  return root
}

const liveDir = (root: string, name: string) => path.join(root, '.ocean', 'workflows', name)
const liveFlow = (root: string, name: string) =>
  JSON.parse(fs.readFileSync(path.join(liveDir(root, name), 'meta-data', 'flow.json'), 'utf-8'))
const draftOf = (root: string, name: string) =>
  JSON.parse(fs.readFileSync(workflowDraftPath(root, name), 'utf-8'))
const git = (root: string, args: string[]) =>
  execFileSync('git', ['-C', path.join(root, '.ocean'), ...args], { encoding: 'utf-8' })

// 一张合法的最小图：start → process → end
function graphFile(dir: string): string {
  const file = path.join(dir, 'graph.json')
  fs.writeFileSync(file, JSON.stringify({
    description: '导入的图',
    nodes: [
      { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
      { id: 'p1', type: 'process', position: { x: 200, y: 0 }, data: { label: '处理', content: '做点什么' } },
      { id: 'end-1', type: 'end', position: { x: 400, y: 0 }, data: { label: '结束' } },
    ],
    edges: [
      { source: 'start-1', target: 'p1', type: 'default' },
      { source: 'p1', target: 'end-1', type: 'default' },
    ],
  }), 'utf-8')
  return file
}

describe('workflow 草稿存储', () => {
  it('create 只建草稿：线上无目录、队列 0 条、草稿含默认 start → end', () => {
    const root = tmpProject()
    const res = wf.create(root, 'wf1', { description: '说明' })

    expect(fs.existsSync(liveDir(root, 'wf1'))).toBe(false)
    expect(listQueue(root, 'pending')).toHaveLength(0)

    const draft = draftOf(root, 'wf1')
    expect(res.name).toBe('wf1')
    expect(draft.name).toBe('wf1')
    expect(draft.flow.description).toBe('说明')
    expect(draft.flow.nodes.map((n: any) => n.type)).toEqual(['start', 'end'])
    expect(draft.flow.edges).toHaveLength(1)
    expect(draft.flow.edges[0]).toMatchObject({ source: 'start-1', target: 'end-1' })
    expect(typeof draft.updatedAt).toBe('string')
    // 未托管没有基线提交
    expect(draft.baseCommit).toBe('')
  })

  it('create 后重复 create / 与线上同名都报错', () => {
    const root = tmpProject()
    wf.create(root, 'wf1')
    expect(() => wf.create(root, 'wf1')).toThrow(/草稿已存在/)
    wf.save(root, 'wf1')
    expect(() => wf.create(root, 'wf1')).toThrow(/工作流已存在/)
  })

  it('托管态 create 记录 baseCommit = 当前通过版本', () => {
    const root = tmpProject(true)
    wf.create(root, 'wf1')
    expect(draftOf(root, 'wf1').baseCommit).toBe(git(root, ['rev-parse', 'HEAD']).trim())
  })
})

describe('编辑期只改草稿（托管态回归：旧实现每步入队且读到旧线上图）', () => {
  it('create → add-node → connect → generate 全程 0 条待审、线上无变化、节点不丢', () => {
    const root = tmpProject(true)

    wf.create(root, 'wf1')
    const nodeId = wf.addNode(root, 'wf1', 'process', '处理', { content: '处理内容' })
    const xBeforeGenerate = readDraft(root, 'wf1')!.flow.nodes.find((n: any) => n.id === nodeId).position.x
    // 旧实现读线上 flow.json，这里会因“节点不存在”直接失败
    const e1 = wf.connect(root, 'wf1', 'start-1', nodeId)
    const e2 = wf.connect(root, 'wf1', nodeId, 'end-1')
    wf.generate(root, 'wf1')

    expect(listQueue(root, 'pending')).toHaveLength(0)
    expect(fs.existsSync(liveDir(root, 'wf1'))).toBe(false)
    // 三次编辑都作用在同一份草稿上
    const draft = readDraft(root, 'wf1')!
    expect(draft.flow.nodes.map((n: any) => n.id)).toEqual(['start-1', 'end-1', nodeId])
    expect(draft.flow.edges.map((e: any) => e.id)).toEqual(['edge-start-end', e1, e2])
    expect(draft.flow.nodes.find((n: any) => n.id === nodeId)).toMatchObject({
      type: 'process',
      data: { label: '处理', content: '处理内容' },
    })
    // generate 之后布局位置被 dagre 重算（不再是 add-node 的 lastX + 280）
    expect(draft.flow.nodes.find((n: any) => n.id === nodeId).position.x).not.toBe(xBeforeGenerate)
  })

  it('无草稿时从线上已通过版本派生：线上不被改动，baseCommit = HEAD', () => {
    const root = tmpProject(true)
    const graph = graphFile(root)
    wf.importWorkflow(root, 'wf1', graph)
    const queued = listQueue(root, 'pending')
    expect(queued).toHaveLength(1)
    expect(approveEntry(root, 'workflows', 'wf1', queued[0].timestamp).success).toBe(true)
    const head = git(root, ['rev-parse', 'HEAD']).trim()
    const liveBefore = fs.readFileSync(path.join(liveDir(root, 'wf1'), 'meta-data', 'flow.json'), 'utf-8')

    const nodeId = wf.addNode(root, 'wf1', 'process', '追加', { content: 'x' })
    wf.connect(root, 'wf1', 'p1', nodeId)

    const draft = draftOf(root, 'wf1')
    expect(draft.baseCommit).toBe(head)
    expect(draft.flow.nodes).toHaveLength(4)
    expect(draft.flow.nodes.some((n: any) => n.id === nodeId)).toBe(true)
    // 线上保持已通过版本
    expect(fs.readFileSync(path.join(liveDir(root, 'wf1'), 'meta-data', 'flow.json'), 'utf-8')).toBe(liveBefore)
    expect(listQueue(root, 'pending')).toHaveLength(0)

    // 保存后再派生：基线随通过版本前移，旧草稿标记为 stale
    const saved = wf.save(root, 'wf1')
    expect(saved.queued).toBe(true)
    const pending = listQueue(root, 'pending')
    expect(pending).toHaveLength(1)
    expect(approveEntry(root, 'workflows', 'wf1', pending[0].timestamp).success).toBe(true)
    wf.addNode(root, 'wf1', 'process', '再追加', { content: 'y' })
    const status = wf.draftStatus(root, 'wf1')
    expect(status.hasDraft).toBe(true)
    expect(status.baseCommit).toBe(git(root, ['rev-parse', 'HEAD']).trim())
    expect(status.stale).toBe(false)

    // 其它资产通过 → 托管分支 HEAD 前移，草稿变成 stale（仍可 save，但要能看出来）
    const n = saveAsset(root, { kind: 'nodes', name: 'n', files: [{ relPath: 'n.md', content: '---\nname: n\n---\n' }], source: 'create' })
    expect(n.success).toBe(true)
    const nEntry = listQueue(root, 'pending').find((e) => e.kind === 'nodes')!
    expect(approveEntry(root, 'nodes', 'n', nEntry.timestamp).success).toBe(true)
    expect(wf.draftStatus(root, 'wf1').stale).toBe(true)
  })

  it('编辑命令在没有草稿也没有线上版本时提示先 create', () => {
    const root = tmpProject()
    expect(() => wf.addNode(root, 'nope', 'process', 'x', { content: 'x' })).toThrow(/ocean workflow create nope/)
    expect(fs.existsSync(workflowDraftPath(root, 'nope'))).toBe(false)
  })

  it('discard 丢弃草稿且不动线上', () => {
    const root = tmpProject()
    wf.create(root, 'wf1')
    expect(wf.draftStatus(root, 'wf1')).toMatchObject({ hasDraft: true, nodes: 2, edges: 1 })
    wf.discard(root, 'wf1')
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(false)
    expect(fs.existsSync(liveDir(root, 'wf1'))).toBe(false)
    expect(wf.draftStatus(root, 'wf1').hasDraft).toBe(false)
    expect(() => wf.discard(root, 'wf1')).toThrow(/没有草稿/)
    expect(() => wf.save(root, 'wf1')).toThrow(/没有草稿/)
  })
})

describe('save：唯一提交入口', () => {
  it('托管态恰好 1 条待审，快照含 WORKFLOW.md + meta-data/flow.json，草稿删除；通过后两文件同一条 commit', () => {
    const root = tmpProject(true)
    wf.create(root, 'wf1')
    const nodeId = wf.addNode(root, 'wf1', 'process', '处理', { content: '正文' })
    wf.connect(root, 'wf1', 'start-1', nodeId)
    wf.connect(root, 'wf1', nodeId, 'end-1')
    wf.generate(root, 'wf1')

    const res = wf.save(root, 'wf1')
    expect(res.success).toBe(true)
    expect(res.queued).toBe(true)

    const pending = listQueue(root, 'pending')
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ kind: 'workflows', name: 'wf1' })
    expect(pending[0].files.map((f) => f.relPath).sort()).toEqual(['WORKFLOW.md', 'meta-data/flow.json'])
    expect(pending[0].primaryRelPath).toBe('WORKFLOW.md')
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(false)
    // 托管态通过前线上不落文件
    expect(fs.existsSync(liveDir(root, 'wf1'))).toBe(false)

    const approved = approveEntry(root, 'workflows', 'wf1', pending[0].timestamp, { message: 'feat(workflows): wf1' })
    expect(approved.success).toBe(true)
    const md = fs.readFileSync(path.join(liveDir(root, 'wf1'), 'WORKFLOW.md'), 'utf-8')
    const flow = liveFlow(root, 'wf1')
    expect(flow.nodes.map((n: any) => n.id)).toEqual(['start-1', 'end-1', nodeId])
    expect(flow.edges).toHaveLength(3)
    expect(md).toContain('处理')

    // 快照里的 flow.json 与线上逐字节一致（WORKFLOW.md 通过时会被写入审核字段）
    const snapshotFlow = pending[0].files.find((f) => f.relPath === 'meta-data/flow.json')!.content
    expect(fs.readFileSync(path.join(liveDir(root, 'wf1'), 'meta-data', 'flow.json'), 'utf-8')).toBe(snapshotFlow)

    // 两个文件在同一条 commit 里
    const commits = git(root, ['log', '--pretty=%H', '--', 'workflows/wf1']).split('\n').filter(Boolean)
    expect(commits).toHaveLength(1)
    const changed = git(root, ['show', '--name-only', '--pretty=format:', commits[0]]).split('\n').filter(Boolean)
    expect(changed.sort()).toEqual(['workflows/wf1/WORKFLOW.md', 'workflows/wf1/meta-data/flow.json'])
  })

  it('校验失败（删掉 end）：报错、保留草稿、队列 0 条', () => {
    const root = tmpProject(true)
    wf.create(root, 'wf1')
    wf.removeNode(root, 'wf1', 'end-1')

    expect(() => wf.save(root, 'wf1')).toThrow(/缺少结束节点/)
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)
    expect(fs.existsSync(liveDir(root, 'wf1'))).toBe(false)
    // 草稿仍可继续修正后保存
    wf.addNode(root, 'wf1', 'process', '中间', { content: 'x' })
    expect(() => wf.save(root, 'wf1')).toThrow(/结束节点/)
    expect(readDraft(root, 'wf1')!.flow.nodes).toHaveLength(2)
  })

  it('未托管：save 直接落盘两个文件且删除草稿', () => {
    const root = tmpProject()
    wf.create(root, 'wf1')
    const res = wf.save(root, 'wf1')
    expect(res).toMatchObject({ success: true, queued: false })
    expect(fs.existsSync(path.join(liveDir(root, 'wf1'), 'WORKFLOW.md'))).toBe(true)
    expect(liveFlow(root, 'wf1').nodes.map((n: any) => n.type)).toEqual(['start', 'end'])
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(false)
  })
})

describe('import：一次性提交，不产生草稿', () => {
  it('托管态 1 条待审 + 无草稿残留；快照与图一致', () => {
    const root = tmpProject(true)
    const graph = graphFile(root)
    const res = wf.importWorkflow(root, 'wf1', graph)

    expect(res.queued).toBe(true)
    const pending = listQueue(root, 'pending')
    expect(pending).toHaveLength(1)
    expect(pending[0].files.map((f) => f.relPath).sort()).toEqual(['WORKFLOW.md', 'meta-data/flow.json'])
    const flow = JSON.parse(pending[0].files.find((f) => f.relPath === 'meta-data/flow.json')!.content)
    expect(flow.nodes).toHaveLength(3)
    expect(flow.description).toBe('导入的图')
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(false)
    expect(wf.draftStatus(root, 'wf1').hasDraft).toBe(false)
  })

  it('import 也走同一套校验（孤立节点直接报错，不入队、不落盘）', () => {
    const root = tmpProject(true)
    const graph = graphFile(root)
    const raw = JSON.parse(fs.readFileSync(graph, 'utf-8'))
    raw.nodes.push({ id: 'orphan', type: 'process', position: { x: 0, y: 0 }, data: { label: '孤立' } })
    fs.writeFileSync(graph, JSON.stringify(raw), 'utf-8')

    expect(() => wf.importWorkflow(root, 'wf1', graph)).toThrow(/孤立节点/)
    expect(listQueue(root, 'pending')).toHaveLength(0)
    expect(fs.existsSync(liveDir(root, 'wf1'))).toBe(false)
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(false)
  })

  it('import 时存在草稿：拒绝，避免与未提交草稿分叉', () => {
    const root = tmpProject()
    const graph = graphFile(root)
    wf.create(root, 'wf1')
    expect(() => wf.importWorkflow(root, 'wf1', graph)).toThrow(/存在未提交的草稿/)
    // 草稿原封不动
    expect(readDraft(root, 'wf1')!.flow.nodes).toHaveLength(2)
    wf.discard(root, 'wf1')
    expect(wf.importWorkflow(root, 'wf1', graph).success).toBe(true)
  })

  it('--graph-file 缺失 / 非 JSON / 结构不对都报错', () => {
    const root = tmpProject()
    const missing = path.join(root, 'missing.json')
    expect(() => wf.importWorkflow(root, 'wf1', missing)).toThrow(/文件不存在/)

    const bad = path.join(root, 'bad.json')
    fs.writeFileSync(bad, '{not json', 'utf-8')
    expect(() => wf.importWorkflow(root, 'wf1', bad)).toThrow(/不是合法 JSON/)

    const shape = path.join(root, 'shape.json')
    fs.writeFileSync(shape, JSON.stringify({ nodes: [] }), 'utf-8')
    expect(() => wf.importWorkflow(root, 'wf1', shape)).toThrow(/\{ nodes, edges \}/)
  })
})

describe('读取：草稿存在时读草稿，否则读线上', () => {
  it('read-flow / list-nodes / list-edges / doctor 都优先草稿', () => {
    const root = tmpProject(true)
    // 先有一个已通过版本（2 个节点）
    wf.importWorkflow(root, 'wf1', graphFile(root))
    const queued = listQueue(root, 'pending')
    approveEntry(root, 'workflows', 'wf1', queued[0].timestamp)

    // 对已通过的 wf1 加节点 → 派生草稿（线上仍是 3 节点版本）
    const nodeId = wf.addNode(root, 'wf1', 'process', '草稿节点', { content: '只有草稿有' })
    wf.connect(root, 'wf1', 'p1', nodeId)

    const draftFlow = JSON.parse(wf.readFlow(root, 'wf1'))
    expect(draftFlow.nodes.map((n: any) => n.id)).toContain(nodeId)
    expect(draftFlow.nodes).toHaveLength(4)
    // 线上还是 3 节点
    expect(liveFlow(root, 'wf1').nodes).toHaveLength(3)

    expect(wf.listNodes(root, 'wf1')).toContain('草稿节点')
    expect(wf.listEdges(root, 'wf1')).toContain(`${nodeId} |`)
    const checks = JSON.parse(wf.doctor(root, 'wf1', true))
    expect(checks.find((c: any) => c.check === '非空检查').message).toContain('4 个节点')

    // 草稿丢弃后回落到线上
    wf.discard(root, 'wf1')
    expect(JSON.parse(wf.readFlow(root, 'wf1')).nodes).toHaveLength(3)
    expect(wf.listNodes(root, 'wf1')).not.toContain('草稿节点')
  })
})

describe('草稿不进 git', () => {
  it('托管初始化时 git add -A 也不会收录 reviewDraft；后续 save 入队同样不收录', () => {
    // 草稿先于 init 存在：init 的 git add -A 不能把它带进仓库
    const root = tmpProject()
    wf.create(root, 'wf1')
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(true)
    const res = initReviewGit(root)
    expect(res.success).toBe(true)

    expect(git(root, ['ls-files'])).not.toContain('reviewDraft')
    // 草稿也不出现在 status（被 .gitignore 忽略，不污染未提交变更）
    expect(git(root, ['status', '--porcelain'])).not.toContain('reviewDraft')

    wf.save(root, 'wf1')
    // 已在托管态：save 只入队（恰好 1 条），线上仍无文件
    expect(listQueue(root, 'pending')).toHaveLength(1)
    expect(fs.existsSync(liveDir(root, 'wf1'))).toBe(false)
    // 再来一份新草稿，git add -A 也不应把它或队列带进仓库
    wf.create(root, 'wf2')
    git(root, ['add', '-A'])
    expect(git(root, ['ls-files'])).not.toContain('reviewDraft')
    expect(git(root, ['ls-files'])).not.toContain('reviewQueue')
    expect(git(root, ['status', '--porcelain'])).toBe('')
  })
})

describe('delete / rename 不留孤儿草稿', () => {
  it('delete 连带删除草稿', () => {
    const root = tmpProject()
    wf.create(root, 'wf1')
    wf.del(root, 'wf1')
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(false)
  })

  it('rename 把草稿一起改名并同步 flow.name', () => {
    const root = tmpProject()
    wf.importWorkflow(root, 'wf1', graphFile(root))
    const nodeId = wf.addNode(root, 'wf1', 'process', '节点', { content: 'x' })
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(true)

    wf.rename(root, 'wf1', 'wf2')

    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(false)
    const draft = readDraft(root, 'wf2')!
    expect(draft.name).toBe('wf2')
    expect(draft.flow.name).toBe('wf2')
    expect(draft.flow.nodes.map((n: any) => n.id)).toContain(nodeId)
    // 线上目录也已改名
    expect(fs.existsSync(liveDir(root, 'wf2'))).toBe(true)
  })
})

describe('validateFlow（桌面端与 CLI 共用的规则）', () => {
  const nodes = () => [
    { id: 's', type: 'start' },
    { id: 'p', type: 'process' },
    { id: 'e', type: 'end' },
  ]
  const edges = () => [
    { source: 's', target: 'p' },
    { source: 'p', target: 'e' },
  ]

  it('合法图通过', () => {
    expect(validateFlow({ nodes: nodes(), edges: edges() })).toBeNull()
  })

  it('各条规则按顺序命中', () => {
    expect(validateFlow({ nodes: [], edges: [] })).toMatch(/工作流不能为空/)
    expect(validateFlow({ nodes: [{ id: 'e', type: 'end' }], edges: [] })).toMatch(/缺少起始节点/)
    expect(validateFlow({ nodes: [{ id: 's', type: 'start' }], edges: [] })).toMatch(/缺少结束节点/)
    expect(validateFlow({
      nodes: [{ id: 's', type: 'start' }, { id: 'e', type: 'end' }],
      edges: [{ source: 'x', target: 'e' }],
    })).toMatch(/起始节点没有连接/)
    expect(validateFlow({
      nodes: [{ id: 's', type: 'start' }, { id: 'e', type: 'end' }],
      edges: [{ source: 's', target: 'x' }],
    })).toMatch(/结束节点没有连接/)
    expect(validateFlow({ nodes: [...nodes(), { id: 'orphan', type: 'process' }], edges: edges() })).toMatch(/孤立节点/)
    expect(validateFlow({
      nodes: [
        { id: 's', type: 'start' },
        { id: 'd', type: 'decision', data: { branches: [{ id: 'b1', name: '是' }] } },
        { id: 'e', type: 'end' },
      ],
      edges: [{ source: 's', target: 'd' }, { source: 'd', target: 'e' }],
    })).toMatch(/分支未连接/)
    expect(validateFlow({
      nodes: [
        { id: 's', type: 'start' },
        { id: 'p1', type: 'process' },
        { id: 'p2', type: 'process' },
        { id: 'e', type: 'end' },
      ],
      edges: [{ source: 's', target: 'p1' }, { source: 'p1', target: 'e' }, { source: 'p2', target: 'e' }],
    })).toMatch(/无法从起始节点到达/)
  })
})