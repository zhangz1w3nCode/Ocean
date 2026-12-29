import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import { initReviewGit } from '../review-git'
import { approveEntry, getEntryDetail } from '../review-actions'
import { listQueue, readEntry } from '../review-queue'
import { buildWorkflowAssetFiles, saveWorkflowAssetFromDesktop, writeLocalNodeDirect } from '../../source/desktop/workflowAssetSave'
import * as wf from '../workflow'
import { workflowDraftLocalNodesDir } from '../workflow-draft'

/**
 * P1-B：工作流局部节点纳入同一次审核快照。
 *
 * 历史缺陷：
 * - 桌面端先入队（md + flow.json）、入队之后才 `save-local-node` 直写 `nodes/*.md`：
 *   ① 用户改过的局部节点在通过时被快照旧内容回退；
 *   ② 新建的局部节点在通过时被当成「草稿里删掉的文件」删掉，且从未提交过（git 里查不到）。
 * - CLI `workflow local-node create` 直接写线上，完全绕过审核。
 *
 * 现在的契约：一次保存 = 一条快照，含 `WORKFLOW.md` + `meta-data/flow.json` + `nodes/*.md`；
 * 通过时一起落盘/提交；从编辑器里删掉的局部节点随 prune 一起删除（`D`，提交里可见）。
 */

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-localnode-'))

const WORKFLOW_MD = (name: string, id: string): string =>
  `---\ntype: workflow\nid: ${id}\nname: ${name}\ndescription: d\n---\n\n# ${name}\n`

const FLOW_JSON = (name: string, id: string): string => JSON.stringify({
  id,
  name,
  description: 'd',
  inputs: [],
  outputs: [],
  customFields: [],
  nodes: [
    { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
    { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
  ],
  edges: [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }],
}, null, 2)

function seedWorkflow(root: string, name = 'w1'): string {
  const dir = path.join(root, '.ocean', 'workflows', name)
  fs.mkdirSync(path.join(dir, 'meta-data'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'WORKFLOW.md'), WORKFLOW_MD(name, 'wf-1'), 'utf-8')
  fs.writeFileSync(path.join(dir, 'meta-data', 'flow.json'), FLOW_JSON(name, 'wf-1'), 'utf-8')
  return dir
}

// core.quotepath=false：否则中文路径会被 git 转义成 \345\261\200… 形式
const gitNames = (root: string, rev = 'HEAD'): string[] =>
  spawnSync(
    'git',
    ['-C', path.join(root, '.ocean'), '-c', 'core.quotepath=false', 'show', '--name-status', '--format=', rev],
    { encoding: 'utf-8' },
  ).stdout.split('\n').map((l) => l.trim()).filter(Boolean).sort()

describe('P1-B 桌面端：局部节点与主文件进同一条快照', () => {
  it('一次保存的快照含 WORKFLOW.md + flow.json + nodes/*.md，通过后一起落盘并提交', () => {
    const root = tmpRoot()
    const dir = seedWorkflow(root)
    expect(initReviewGit(root).success).toBe(true)

    const res = saveWorkflowAssetFromDesktop(root, 'w1', {
      md: WORKFLOW_MD('w1', 'wf-1') + '\n改过\n',
      flowJson: FLOW_JSON('w1', 'wf-1'),
      localNodes: [{ name: '局部一', content: '# 局部一\n\n局部节点正文 v1\n' }],
    })
    expect(res.success).toBe(true)
    expect(res.queued).toBe(true)

    // 一条快照，三类文件
    const pending = listQueue(root, 'pending')
    expect(pending).toHaveLength(1)
    const entry = readEntry(root, 'workflows', 'w1', res.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort())
      .toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'nodes/局部一.md'])
    // 入队阶段不写线上：局部节点还没出现在资产目录里
    expect(fs.existsSync(path.join(dir, 'nodes', '局部一.md'))).toBe(false)

    expect(approveEntry(root, 'workflows', 'w1', res.timestamp!).success).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'nodes', '局部一.md'), 'utf-8')).toBe('# 局部一\n\n局部节点正文 v1\n')
    expect(gitNames(root)).toEqual([
      'M\tworkflows/w1/WORKFLOW.md',
      'A\tworkflows/w1/nodes/局部一.md',
    ].sort())
  })

  it('再次编辑并删掉一个局部节点：该节点随通过被删除（D），且提交里可见', () => {
    const root = tmpRoot()
    const dir = seedWorkflow(root)
    expect(initReviewGit(root).success).toBe(true)

    const first = saveWorkflowAssetFromDesktop(root, 'w1', {
      md: WORKFLOW_MD('w1', 'wf-1') + '\n第一次\n',
      flowJson: FLOW_JSON('w1', 'wf-1'),
      localNodes: [
        { name: '局部一', content: '节点一 v1\n' },
        { name: '局部二', content: '节点二 v1\n' },
      ],
    })
    expect(first.queued).toBe(true)
    expect(approveEntry(root, 'workflows', 'w1', first.timestamp!).success).toBe(true)
    expect(fs.existsSync(path.join(dir, 'nodes', '局部二.md'))).toBe(true)

    // 第二次保存：只剩局部一（局部二被用户删掉了）
    const second = saveWorkflowAssetFromDesktop(root, 'w1', {
      md: WORKFLOW_MD('w1', 'wf-1') + '\n第二次\n',
      flowJson: FLOW_JSON('w1', 'wf-1'),
      localNodes: [{ name: '局部一', content: '节点一 v1\n' }],
    })
    expect(second.queued).toBe(true)
    const entry = readEntry(root, 'workflows', 'w1', second.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort())
      .toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'nodes/局部一.md'])

    expect(approveEntry(root, 'workflows', 'w1', second.timestamp!).success).toBe(true)
    // 期望行为：用户删掉的局部节点随 prune 一起从线上删除，并在 commit 里留下 D
    expect(fs.existsSync(path.join(dir, 'nodes', '局部二.md'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'nodes', '局部一.md'))).toBe(true)
    expect(gitNames(root)).toContain('D\tworkflows/w1/nodes/局部二.md')
    // 删除记录能在历史上查到（git log --all --name-only 命中）
    const everSeen = spawnSync(
      'git',
      ['-C', path.join(root, '.ocean'), '-c', 'core.quotepath=false', 'log', '--all', '--name-only', '--format='],
      { encoding: 'utf-8' },
    ).stdout
    expect(everSeen).toContain('workflows/w1/nodes/局部二.md')
  })

  it('未托管：局部节点随保存直接落盘，删掉的节点同时从磁盘移除', () => {
    const root = tmpRoot()
    const dir = seedWorkflow(root)
    const first = saveWorkflowAssetFromDesktop(root, 'w1', {
      md: WORKFLOW_MD('w1', 'wf-1'),
      flowJson: FLOW_JSON('w1', 'wf-1'),
      localNodes: [{ name: '局部一', content: 'v1\n' }, { name: '局部二', content: 'v2\n' }],
    })
    expect(first).toMatchObject({ success: true, queued: false })
    expect(fs.readFileSync(path.join(dir, 'nodes', '局部一.md'), 'utf-8')).toBe('v1\n')
    expect(fs.readFileSync(path.join(dir, 'nodes', '局部二.md'), 'utf-8')).toBe('v2\n')

    const second = saveWorkflowAssetFromDesktop(root, 'w1', {
      md: WORKFLOW_MD('w1', 'wf-1'),
      flowJson: FLOW_JSON('w1', 'wf-1'),
      localNodes: [{ name: '局部一', content: 'v1\n' }],
    })
    expect(second).toMatchObject({ success: true, queued: false })
    expect(fs.existsSync(path.join(dir, 'nodes', '局部二.md'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'nodes', '局部一.md'), 'utf-8')).toBe('v1\n')
  })

  it('不带 localNodes 的旧载荷不裁剪 nodes/（向后兼容，不会误删线上节点）', () => {
    const root = tmpRoot()
    const dir = seedWorkflow(root)
    fs.mkdirSync(path.join(dir, 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'nodes', '历史节点.md'), '历史内容\n', 'utf-8')
    expect(initReviewGit(root).success).toBe(true)

    const res = saveWorkflowAssetFromDesktop(root, 'w1', {
      md: WORKFLOW_MD('w1', 'wf-1') + '\n改过\n',
      flowJson: FLOW_JSON('w1', 'wf-1'),
    })
    expect(res.queued).toBe(true)
    const entry = readEntry(root, 'workflows', 'w1', res.timestamp!)!
    // 老载荷没有「全量局部节点」语义：线上节点照旧并入快照，不会被当成删除
    expect(entry.files.map((f) => f.relPath)).toContain('nodes/历史节点.md')
    expect(approveEntry(root, 'workflows', 'w1', res.timestamp!).success).toBe(true)
    expect(fs.existsSync(path.join(dir, 'nodes', '历史节点.md'))).toBe(true)
  })

  it('载荷校验：非法局部节点名被拒绝，不会写出越界路径', () => {
    expect(buildWorkflowAssetFiles({ md: 'x', localNodes: [{ name: '../evil', content: 'y' }] }).error)
      .toContain('非法的局部节点文件名')
    expect(buildWorkflowAssetFiles({ md: 'x', localNodes: [{ name: 'a/b', content: 'y' }] }).error)
      .toContain('非法的局部节点文件名')
    expect(buildWorkflowAssetFiles({ md: 'x', localNodes: [{ name: 'ok', content: 1 }] }).error)
      .toBeDefined()
    const built = buildWorkflowAssetFiles({
      md: 'x',
      flowJson: '{}',
      localNodes: [{ name: '局部一.md', content: 'y' }],
    })
    expect(built.error).toBeUndefined()
    expect(built.replaceScopes).toEqual(['nodes'])
    expect(built.files!.map((f) => f.relPath)).toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'nodes/局部一.md'])
  })

  it('save-local-node 直写入口在托管态被拦住（不再有绕过审核的逃生口）', () => {
    const root = tmpRoot()
    const dir = seedWorkflow(root)
    expect(initReviewGit(root).success).toBe(true)
    const target = path.join(dir, 'nodes', 'x.md')
    const blocked = writeLocalNodeDirect(root, target, '# x\n')
    expect(blocked.success).toBe(false)
    expect(blocked.error).toContain('随工作流保存一起提交')
    expect(fs.existsSync(target)).toBe(false)

    // 未托管：保持原有直写行为
    const plain = tmpRoot()
    const plainDir = seedWorkflow(plain)
    const ok = writeLocalNodeDirect(plain, path.join(plainDir, 'nodes', 'x.md'), '# x\n')
    expect(ok.success).toBe(true)
    expect(fs.readFileSync(path.join(plainDir, 'nodes', 'x.md'), 'utf-8')).toBe('# x\n')
  })
})

describe('P1-B CLI：local-node CRUD 走草稿，save 时并入快照', () => {
  it('create 只写草稿（队列 0 条），save 后 1 条且含 nodes/*.md，通过的 commit 含 md+json+nodes', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(initReviewGit(root).success).toBe(true)

    expect(wf.create(root, 'w1').name).toBe('w1')
    wf.createLocalNode(root, 'w1', '局部一', '# 局部一\n\n正文 v1\n')
    // 队列里没有任何东西，线上也没有：局部节点还在草稿里
    expect(listQueue(root, 'pending')).toHaveLength(0)
    expect(fs.existsSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'))).toBe(false)
    expect(fs.existsSync(path.join(workflowDraftLocalNodesDir(root, 'w1'), '局部一.md'))).toBe(true)
    // read 优先读草稿
    expect(wf.readLocalNode(root, 'w1', '局部一')).toBe('# 局部一\n\n正文 v1\n')
    expect(wf.listLocalNodes(root, 'w1')).toEqual(['局部一'])

    const saved = wf.save(root, 'w1')
    expect(saved.success).toBe(true)
    expect(saved.queued).toBe(true)
    const pending = listQueue(root, 'pending')
    expect(pending).toHaveLength(1)
    const entry = readEntry(root, 'workflows', 'w1', saved.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort())
      .toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'nodes/局部一.md'])
    expect(entry.files.find((f) => f.relPath === 'nodes/局部一.md')!.content).toBe('# 局部一\n\n正文 v1\n')
    // 入队阶段线上还没有这个文件
    expect(fs.existsSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'))).toBe(false)

    expect(approveEntry(root, 'workflows', 'w1', saved.timestamp!).success).toBe(true)
    expect(fs.readFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'), 'utf-8'))
      .toBe('# 局部一\n\n正文 v1\n')
    expect(gitNames(root)).toEqual([
      'A\tworkflows/w1/WORKFLOW.md',
      'A\tworkflows/w1/meta-data/flow.json',
      'A\tworkflows/w1/nodes/局部一.md',
    ].sort())
    // 通过后线上可读（草稿已清）
    expect(wf.readLocalNode(root, 'w1', '局部一')).toBe('# 局部一\n\n正文 v1\n')
  })

  it('update / delete 同样走草稿：通过后内容更新、删除留下 D', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(initReviewGit(root).success).toBe(true)
    wf.create(root, 'w1')
    wf.createLocalNode(root, 'w1', '局部一', '正文 v1\n')
    const first = wf.save(root, 'w1')
    expect(approveEntry(root, 'workflows', 'w1', first.timestamp!).success).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)

    // update：只改草稿，线上仍是 v1，直到通过
    wf.updateLocalNode(root, 'w1', '局部一', '正文 v2\n')
    expect(fs.readFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'), 'utf-8'))
      .toBe('正文 v1\n')
    expect(listQueue(root, 'pending')).toHaveLength(0)
    const second = wf.save(root, 'w1')
    expect(second.queued).toBe(true)
    expect(approveEntry(root, 'workflows', 'w1', second.timestamp!).success).toBe(true)
    expect(fs.readFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'), 'utf-8'))
      .toBe('正文 v2\n')
    expect(gitNames(root)).toContain('M\tworkflows/w1/nodes/局部一.md')

    // delete：托管态不直删线上，save + 通过才删（git 里留下 D）
    wf.delLocalNode(root, 'w1', '局部一')
    expect(fs.existsSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'))).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)
    const third = wf.save(root, 'w1')
    expect(third.queued).toBe(true)
    expect(readEntry(root, 'workflows', 'w1', third.timestamp!)!.files.map((f) => f.relPath).sort())
      .toEqual(['WORKFLOW.md', 'meta-data/flow.json'])
    expect(approveEntry(root, 'workflows', 'w1', third.timestamp!).success).toBe(true)
    expect(fs.existsSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'))).toBe(false)
    expect(gitNames(root)).toContain('D\tworkflows/w1/nodes/局部一.md')
  })

  it('回归：不带局部节点的工作流保存/通过行为不变', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(initReviewGit(root).success).toBe(true)
    wf.create(root, 'w2')
    const saved = wf.save(root, 'w2')
    expect(saved.queued).toBe(true)
    const entry = readEntry(root, 'workflows', 'w2', saved.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort()).toEqual(['WORKFLOW.md', 'meta-data/flow.json'])
    expect(approveEntry(root, 'workflows', 'w2', saved.timestamp!).success).toBe(true)
    expect(gitNames(root)).toEqual([
      'A\tworkflows/w2/WORKFLOW.md',
      'A\tworkflows/w2/meta-data/flow.json',
    ].sort())
    // 没有局部节点目录被凭空创建
    expect(fs.existsSync(path.join(root, '.ocean', 'workflows', 'w2', 'nodes'))).toBe(false)
  })
})

describe('第二轮编辑不丢上一轮已通过的局部节点（草稿播种线上 nodes/ + prune 只删已跟踪文件）', () => {
  // 复现：第一轮通过 局部B；第二轮只新建 局部C。
  // 旧行为：ensureDraft 只从线上 flow.json 派生草稿，不搬 nodes/*.md → 快照里没有 局部B →
  // saveAsset 的 replaceScopes(['nodes']) 让 nodes/ 以本次载荷为权威 → prune 把 B 当「草稿里删掉了」删掉。
  it('第一轮通过 局部B、第二轮只加 局部C：B 仍在线上，commit 里没有 D 局部B', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(initReviewGit(root).success).toBe(true)
    const nodesDir = path.join(root, '.ocean', 'workflows', 'w1', 'nodes')

    wf.create(root, 'w1')
    wf.createLocalNode(root, 'w1', '局部B', '# 局部B\n\nB v1\n')
    const first = wf.save(root, 'w1')
    expect(approveEntry(root, 'workflows', 'w1', first.timestamp!).success).toBe(true)
    expect(fs.readFileSync(path.join(nodesDir, '局部B.md'), 'utf-8')).toBe('# 局部B\n\nB v1\n')

    // 第二轮：只新建 局部C —— ensureDraft 从线上派生草稿时要把线上 nodes/ 播种进来
    wf.createLocalNode(root, 'w1', '局部C', '# 局部C\n\nC v1\n')
    expect(fs.readFileSync(path.join(workflowDraftLocalNodesDir(root, 'w1'), '局部B.md'), 'utf-8'))
      .toBe('# 局部B\n\nB v1\n')

    const second = wf.save(root, 'w1')
    expect(readEntry(root, 'workflows', 'w1', second.timestamp!)!.files.map((f) => f.relPath).sort())
      .toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'nodes/局部B.md', 'nodes/局部C.md'].sort())

    expect(approveEntry(root, 'workflows', 'w1', second.timestamp!).success).toBe(true)
    expect(fs.readFileSync(path.join(nodesDir, '局部B.md'), 'utf-8')).toBe('# 局部B\n\nB v1\n')
    expect(fs.readFileSync(path.join(nodesDir, '局部C.md'), 'utf-8')).toBe('# 局部C\n\nC v1\n')
    const names = gitNames(root)
    expect(names).not.toContain('D\tworkflows/w1/nodes/局部B.md')
    expect(names).toContain('A\tworkflows/w1/nodes/局部C.md')
  })

  it('草稿里已有同名 nodes 文件时不覆盖草稿内容（草稿优先）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(initReviewGit(root).success).toBe(true)
    const nodesDir = path.join(root, '.ocean', 'workflows', 'w1', 'nodes')

    wf.create(root, 'w1')
    wf.createLocalNode(root, 'w1', '局部B', '线上 v1\n')
    const first = wf.save(root, 'w1')
    expect(approveEntry(root, 'workflows', 'w1', first.timestamp!).success).toBe(true)

    // 模拟编辑会话：草稿里已经有用户正在编辑的版本
    const draftDir = workflowDraftLocalNodesDir(root, 'w1')
    fs.mkdirSync(draftDir, { recursive: true })
    fs.writeFileSync(path.join(draftDir, '局部B.md'), '草稿 v2\n', 'utf-8')

    // 任一编辑动作都会 ensureDraft（派生草稿 + 播种）→ 不能覆盖草稿里的 局部B
    wf.createLocalNode(root, 'w1', '局部C', 'c\n')
    expect(fs.readFileSync(path.join(draftDir, '局部B.md'), 'utf-8')).toBe('草稿 v2\n')

    const second = wf.save(root, 'w1')
    const entry = readEntry(root, 'workflows', 'w1', second.timestamp!)!
    expect(entry.files.find((f) => f.relPath === 'nodes/局部B.md')!.content).toBe('草稿 v2\n')
    expect(approveEntry(root, 'workflows', 'w1', second.timestamp!).success).toBe(true)
    expect(fs.readFileSync(path.join(nodesDir, '局部B.md'), 'utf-8')).toBe('草稿 v2\n')
  })

  it('已跟踪的局部节点在草稿里删掉：通过后仍从线上删除并留下 D（删除功能不回归）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(initReviewGit(root).success).toBe(true)
    const nodesDir = path.join(root, '.ocean', 'workflows', 'w1', 'nodes')

    wf.create(root, 'w1')
    wf.createLocalNode(root, 'w1', '局部B', 'b\n')
    wf.createLocalNode(root, 'w1', '局部C', 'c\n')
    const first = wf.save(root, 'w1')
    expect(approveEntry(root, 'workflows', 'w1', first.timestamp!).success).toBe(true)
    expect(fs.existsSync(path.join(nodesDir, '局部B.md'))).toBe(true)

    wf.delLocalNode(root, 'w1', '局部B')
    const second = wf.save(root, 'w1')
    expect(readEntry(root, 'workflows', 'w1', second.timestamp!)!.files.map((f) => f.relPath).sort())
      .toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'nodes/局部C.md'])
    expect(approveEntry(root, 'workflows', 'w1', second.timestamp!).success).toBe(true)
    expect(fs.existsSync(path.join(nodesDir, '局部B.md'))).toBe(false)
    expect(fs.existsSync(path.join(nodesDir, '局部C.md'))).toBe(true)
    expect(gitNames(root)).toContain('D\tworkflows/w1/nodes/局部B.md')
  })

  it('工作区未跟踪的手写节点文件（不在 HEAD）通过时保留，不删也不列入 skippedPruneFiles（当作没看到）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(initReviewGit(root).success).toBe(true)
    const nodesDir = path.join(root, '.ocean', 'workflows', 'w1', 'nodes')

    wf.create(root, 'w1')
    wf.createLocalNode(root, 'w1', '局部B', 'b\n')
    const first = wf.save(root, 'w1')
    expect(approveEntry(root, 'workflows', 'w1', first.timestamp!).success).toBe(true)

    // 快照排队之后，用户往线上 nodes/ 手写了一个从未进过任何快照的文件（git 里未跟踪）
    wf.createLocalNode(root, 'w1', '局部C', 'c\n')
    const second = wf.save(root, 'w1')
    const leftover = path.join(nodesDir, '遗留.md')
    fs.writeFileSync(leftover, '# 手写遗留\n', 'utf-8')

    // 审核详情不列它：工作区未跟踪文件不在 HEAD
    const detail = getEntryDetail(root, 'workflows', 'w1', second.timestamp!)
    expect(detail.skippedPruneFiles).toBeUndefined()

    const approved = approveEntry(root, 'workflows', 'w1', second.timestamp!)
    expect(approved.success).toBe(true)
    expect(approved.skippedPruneFiles).toBeUndefined()
    expect(fs.readFileSync(leftover, 'utf-8')).toBe('# 手写遗留\n')
    // 未审核的内容不进这条提交（prune 不删它，也不替用户提交它）
    expect(gitNames(root)).not.toContain('A\tworkflows/w1/nodes/遗留.md')
    // 已跟踪的节点照旧在线上
    expect(fs.readFileSync(path.join(nodesDir, '局部B.md'), 'utf-8')).toBe('b\n')
  })
})

describe('P1-B CLI 子进程：local-node 不再直写线上', () => {
  const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
  const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'cli', 'ocean')
  const CLI_EXISTS = fs.existsSync(CLI)
  let proj = ''

  // 必须显式 --root：cwd 里没有 .ocean 时 CLI 会回退到 ~/.ocean/cli-root（真实项目），
  // 测试绝不能因为路径推断而写到沙盒外面
  const run = (args: string[]) => {
    const r = spawnSync(CLI, ['--root', proj, ...args], {
      cwd: proj,
      encoding: 'utf-8',
      input: '',
      env: { ...process.env, NO_COLOR: '1' },
    })
    return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
  }

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-localnode-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(proj, { recursive: true, force: true })
  })

  it.skipIf(!CLI_EXISTS)('local-node create → 队列 0 条；save → 1 条含 nodes；approve 的 commit 含 md+json+nodes', () => {
    expect(run(['review', 'init']).code).toBe(0)
    expect(run(['workflow', 'create', 'w1']).code).toBe(0)
    const created = run(['workflow', 'local-node', 'create', 'w1', '局部一', '--content', '正文 v1'])
    expect(created.code, created.stderr).toBe(0)
    expect(fs.existsSync(path.join(proj, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'))).toBe(false)
    expect(JSON.parse(run(['review', 'list', '--json']).stdout)).toHaveLength(0)

    const saved = run(['workflow', 'save', 'w1'])
    expect(saved.code, saved.stderr).toBe(0)
    const pending = JSON.parse(run(['review', 'list', '--json']).stdout)
    expect(pending).toHaveLength(1)
    const shown = run(['review', 'show', 'workflows', 'w1', pending[0].timestamp, '--json'])
    expect(shown.code, shown.stderr).toBe(0)
    expect(JSON.parse(shown.stdout).files.map((f: any) => f.relPath).sort())
      .toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'nodes/局部一.md'])

    const approved = run(['review', 'approve', '--by', 'human:test', 'workflows', 'w1', pending[0].timestamp])
    expect(approved.code, approved.stderr).toBe(0)
    expect(fs.readFileSync(path.join(proj, '.ocean', 'workflows', 'w1', 'nodes', '局部一.md'), 'utf-8'))
      .toBe('正文 v1')
    const names = spawnSync(
      'git',
      ['-C', path.join(proj, '.ocean'), '-c', 'core.quotepath=false', 'show', '--name-only', '--format=', 'HEAD'],
      { encoding: 'utf-8' },
    ).stdout.split('\n').filter(Boolean).sort()
    expect(names).toEqual([
      'workflows/w1/WORKFLOW.md',
      'workflows/w1/meta-data/flow.json',
      'workflows/w1/nodes/局部一.md',
    ].sort())
  })

  it.skipIf(!CLI_EXISTS)('第二轮只加 局部C：第一轮的 局部B 仍在；工作区未跟踪的遗留文件保留且不出现在 approve 输出里', () => {
    expect(run(['review', 'init']).code).toBe(0)
    expect(run(['workflow', 'create', 'w1']).code).toBe(0)
    expect(run(['workflow', 'local-node', 'create', 'w1', '局部B', '--content', 'B v1']).code).toBe(0)
    const firstSaved = run(['workflow', 'save', 'w1'])
    expect(firstSaved.code, firstSaved.stderr).toBe(0)
    const firstPending = JSON.parse(run(['review', 'list', '--json']).stdout)
    expect(run(['review', 'approve', '--by', 'human:test', 'workflows', 'w1', firstPending[0].timestamp]).code).toBe(0)

    // 第二轮：只新建 局部C
    expect(run(['workflow', 'local-node', 'create', 'w1', '局部C', '--content', 'C v1']).code).toBe(0)
    const secondSaved = run(['workflow', 'save', 'w1'])
    expect(secondSaved.code, secondSaved.stderr).toBe(0)
    const pending = JSON.parse(run(['review', 'list', '--json']).stdout)
    expect(pending).toHaveLength(1)
    const shown = JSON.parse(run(['review', 'show', 'workflows', 'w1', pending[0].timestamp, '--json']).stdout)
    expect(shown.files.map((f: any) => f.relPath).sort())
      .toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'nodes/局部B.md', 'nodes/局部C.md'].sort())

    // 排队之后用户手写了一个未跟踪文件：通过时保留，并给出一行提示
    const leftover = path.join(proj, '.ocean', 'workflows', 'w1', 'nodes', '遗留.md')
    fs.writeFileSync(leftover, '# 手写遗留\n', 'utf-8')
    const approved = run(['review', 'approve', '--by', 'human:test', 'workflows', 'w1', pending[0].timestamp])
    expect(approved.code, approved.stderr).toBe(0)
    expect(approved.stdout).not.toContain('nodes/遗留.md')
    expect(fs.readFileSync(leftover, 'utf-8')).toBe('# 手写遗留\n')
    expect(fs.readFileSync(path.join(proj, '.ocean', 'workflows', 'w1', 'nodes', '局部B.md'), 'utf-8'))
      .toBe('B v1')
  })
})