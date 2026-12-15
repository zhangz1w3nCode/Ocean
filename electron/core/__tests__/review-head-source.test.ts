import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { headAssetFiles, headAssetRef, initReviewGit } from '../review-git'
import { collectLiveAssetFiles, saveAsset } from '../asset-write'
import { listQueue, readEntry } from '../review-queue'
import { approveEntry, getEntryDetail, reviewEntryDiff } from '../review-actions'
import * as node from '../node'
import * as knowledge from '../knowledge'
import * as wf from '../workflow'
import { readDraft, workflowDraftLocalNodesDir } from '../workflow-draft'

/**
 * item #18：审核链路以托管分支 HEAD 为「线上」唯一来源。
 *
 * 核心不变式：工作区可以是脏的（手改已跟踪文件 / 手放未跟踪文件），
 * 入队、详情、diff、无差异判定、删除判定一律读 HEAD；通过时先回退该资产范围的手动改动到 HEAD
 * 再落盘快照并提交。编辑器读取显示仍读磁盘（不在本文件范围）。
 */

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-head-src-'))

const ocean = (root: string, ...segments: string[]): string =>
  path.join(root, '.ocean', ...segments)

const write = (root: string, segments: string[], content: string | Buffer): void => {
  const target = ocean(root, ...segments)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  if (Buffer.isBuffer(content)) fs.writeFileSync(target, content)
  else fs.writeFileSync(target, content, 'utf-8')
}

const read = (root: string, ...segments: string[]): string =>
  fs.readFileSync(ocean(root, ...segments), 'utf-8')

const gitNames = (root: string, rev = 'HEAD'): string[] =>
  execFileSync(
    'git',
    ['-C', ocean(root), '-c', 'core.quotepath=false', 'show', '--name-only', '--format=', rev],
    { encoding: 'utf-8' },
  ).split('\n').filter(Boolean).sort()

const gitStatus = (root: string): string =>
  execFileSync('git', ['-C', ocean(root), 'status', '--porcelain', '-uall'], { encoding: 'utf-8' })

const NODE_A_V1 = '---\nname: a\ntype: business\ndescription: 原描述\n---\n\nv1 正文\n'

describe('入队不读工作区：脏工作区（手改 + 未跟踪）不再拦入队', () => {
  it('node.update 与 saveAsset 在脏工作区下都能入队，且底稿来自 HEAD（不含磁盘手改）', () => {
    const root = tmpRoot()
    write(root, ['nodes', 'a.md'], NODE_A_V1)
    write(root, ['nodes', 'b.md'], '---\nname: b\n---\n\nb v1\n')
    expect(initReviewGit(root).success).toBe(true)

    // 工作区弄脏：已跟踪文件手改 + 未跟踪文件
    write(root, ['nodes', 'a.md'], `${NODE_A_V1}磁盘手改的一行\n`)
    write(root, ['nodes', 'b.md'], '---\nname: b\n---\n\nb 磁盘手改\n')
    write(root, ['nodes', 'manual.md'], '# 手写未跟踪\n')

    // node.update：补丁底稿来自 HEAD（保留 description、正文整体替换，不带磁盘手改）
    const updated = node.update(root, 'a', '新正文', { description: '新描述' })
    expect(updated.success).toBe(true)
    expect(updated.queued).toBe(true)
    const entry = readEntry(root, 'nodes', 'a', updated.timestamp!)!
    const content = entry.files.find((f) => f.relPath === 'a.md')!.content
    expect(content).toContain('description: 新描述')
    expect(content).toContain('新正文')
    expect(content).not.toContain('磁盘手改')

    // saveAsset 同样不拦脏工作区
    const saved = saveAsset(root, {
      kind: 'nodes',
      name: 'b',
      files: [{ relPath: 'b.md', content: '---\nname: b\n---\n\nb v2\n' }],
      source: 'update',
    })
    expect(saved.success).toBe(true)
    expect(saved.queued).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(2)
    // 入队不写工作区：手改与未跟踪文件都原样留着
    expect(read(root, 'nodes', 'a.md')).toContain('磁盘手改的一行')
    expect(read(root, 'nodes', 'manual.md')).toBe('# 手写未跟踪\n')
  })

  it('审核详情与 diff 的 before 取 HEAD 内容，不是磁盘手改内容', () => {
    const root = tmpRoot()
    write(root, ['nodes', 'a.md'], NODE_A_V1)
    expect(initReviewGit(root).success).toBe(true)
    write(root, ['nodes', 'a.md'], `${NODE_A_V1}磁盘手改的一行\n`)

    const saved = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\ntype: business\ndescription: 原描述\n---\n\nv2 正文\n' }],
    })
    expect(saved.queued).toBe(true)
    const detail = getEntryDetail(root, 'nodes', 'a', saved.timestamp!)
    expect(detail.success).toBe(true)
    const live = detail.files![0].liveContent!
    expect(live).toContain('v1 正文')
    expect(live).not.toContain('磁盘手改')

    const diff = reviewEntryDiff(root, 'nodes', 'a', saved.timestamp!)
    expect(diff.success).toBe(true)
    expect(diff.files[0].diff).toContain('-v1 正文')
    expect(diff.files[0].diff).toContain('+v2 正文')
    expect(diff.files[0].diff).not.toContain('磁盘手改')
  })

  it('无差异判定按 HEAD：磁盘被手改但保存内容 = HEAD → 仍算无差异、不入队', () => {
    const root = tmpRoot()
    write(root, ['nodes', 'a.md'], NODE_A_V1)
    expect(initReviewGit(root).success).toBe(true)

    const t1 = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\ntype: business\ndescription: 原描述\n---\n\nv2\n' }],
    }).timestamp!
    expect(approveEntry(root, 'nodes', 'a', t1).success).toBe(true)
    const approved = read(root, 'nodes', 'a.md')

    // 工作区手改成别的；编辑器提交回来的却是与 HEAD 逐字节相同的内容
    write(root, ['nodes', 'a.md'], `${approved}磁盘手改\n`)
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: approved }],
    })
    expect(res.success).toBe(true)
    expect(res.queued).toBe(false)
    expect(res.unchanged).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })
})

describe('通过：先回退该资产范围手动改动到 HEAD，再落盘快照并提交', () => {
  it('同一文件手改被消除；提交只含该资产；其它未跟踪手工文件保留且未入提交', () => {
    const root = tmpRoot()
    write(root, ['nodes', 'a.md'], NODE_A_V1)
    write(root, ['nodes', 'other.md'], '---\nname: other\n---\n\nother v1\n')
    expect(initReviewGit(root).success).toBe(true)

    const saved = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\ntype: business\ndescription: 原描述\n---\n\nv2 通过内容\n' }],
    })
    expect(saved.queued).toBe(true)

    // 排队之后：手改同一文件（+ staged 也行）、放未跟踪手工文件、另一个资产也手改
    write(root, ['nodes', 'a.md'], `${NODE_A_V1}手改的一行\n`)
    execFileSync('git', ['-C', ocean(root), 'add', '--', 'nodes/a.md'])
    write(root, ['nodes', 'manual.md'], '# 手写未跟踪\n')
    write(root, ['nodes', 'other.md'], '---\nname: other\n---\n\nother 手改\n')

    const approved = approveEntry(root, 'nodes', 'a', saved.timestamp!)
    expect(approved.success).toBe(true)
    expect(approved.deletedFiles).toBeUndefined()
    expect(approved.skippedPruneFiles).toBeUndefined()

    // 磁盘 a.md = 新通过内容（手改被消除）
    const live = read(root, 'nodes', 'a.md')
    expect(live).toContain('v2 通过内容')
    expect(live).not.toContain('手改的一行')
    expect(live).toContain('reviewStatus: approved')

    // 提交只含该资产变更
    expect(gitNames(root)).toEqual(['nodes/a.md'])
    // 其它未跟踪手工文件保留在磁盘、未被提交；其它资产的手改也不被带入提交
    expect(read(root, 'nodes', 'manual.md')).toBe('# 手写未跟踪\n')
    expect(gitStatus(root)).toContain('?? nodes/manual.md')
    expect(execFileSync('git', ['-C', ocean(root), 'ls-files'], { encoding: 'utf-8' })).not.toContain('nodes/manual.md')
    expect(read(root, 'nodes', 'other.md')).toContain('other 手改')
  })

  it('目录型资产：快照底稿来自 HEAD，不含磁盘手改；通过后未跟踪手工文件保留', () => {
    const root = tmpRoot()
    write(root, ['skills', 'demo', 'SKILL.md'], '---\nname: demo\ndescription: d\n---\n\n正文 v1\n')
    write(root, ['skills', 'demo', 'scripts', 'a.mjs'], 'export const a = 1\n')
    write(root, ['skills', 'demo', 'scripts', 'b.mjs'], 'export const b = 1\n')
    expect(initReviewGit(root).success).toBe(true)

    // 磁盘手改已跟踪文件 + 未跟踪文件
    write(root, ['skills', 'demo', 'scripts', 'a.mjs'], 'export const a = 999 // 磁盘手改\n')
    write(root, ['skills', 'demo', 'SKILL.md'], '---\nname: demo\ndescription: d\n---\n\n磁盘手改正文\n')
    write(root, ['skills', 'demo', 'scripts', 'manual.mjs'], '// 未跟踪手工文件\n')

    // 快照底稿来自 HEAD：collectLiveAssetFiles 与 mergeDirSnapshot 都不含磁盘手改
    const collected = collectLiveAssetFiles(root, 'skills', 'demo')
    const byRel = new Map(collected.map((f) => [f.relPath, f.content]))
    expect(byRel.get('scripts/a.mjs')).toBe('export const a = 1\n')
    expect(byRel.get('SKILL.md')).toContain('正文 v1')
    expect(byRel.has('scripts/manual.mjs')).toBe(false)

    const saved = saveAsset(root, {
      kind: 'skills',
      name: 'demo',
      files: [{ relPath: 'scripts/b.mjs', content: 'export const b = 2\n' }],
      source: 'update',
    })
    expect(saved.success).toBe(true)
    expect(saved.queued).toBe(true)
    const entry = readEntry(root, 'skills', 'demo', saved.timestamp!)!
    const snap = new Map(entry.files.map((f) => [f.relPath, f.content]))
    expect(snap.get('SKILL.md')).toContain('正文 v1')
    expect(snap.get('SKILL.md')).not.toContain('磁盘手改正文')
    expect(snap.get('scripts/a.mjs')).toBe('export const a = 1\n')
    expect(snap.get('scripts/b.mjs')).toBe('export const b = 2\n')
    expect(snap.has('scripts/manual.mjs')).toBe(false)

    // 通过：手改被消除（a.mjs 恢复 HEAD 内容），b.mjs 更新；未跟踪 manual.mjs 保留且不提交
    const approved = approveEntry(root, 'skills', 'demo', saved.timestamp!)
    expect(approved.success).toBe(true)
    expect(read(root, 'skills', 'demo', 'scripts', 'a.mjs')).toBe('export const a = 1\n')
    expect(read(root, 'skills', 'demo', 'scripts', 'b.mjs')).toBe('export const b = 2\n')
    expect(read(root, 'skills', 'demo', 'SKILL.md')).toContain('正文 v1')
    expect(read(root, 'skills', 'demo', 'scripts', 'manual.mjs')).toBe('// 未跟踪手工文件\n')
    // 提交只含该资产的两个变更文件（SKILL.md 补审核字段 + b.mjs 内容变更），未跟踪 manual.mjs 不入提交
    expect(gitNames(root)).toEqual(['skills/demo/SKILL.md', 'skills/demo/scripts/b.mjs'])
    expect(gitStatus(root)).toContain('?? skills/demo/scripts/manual.mjs')
  })

  it('目录型资产：HEAD 有 a/b、快照不含 b → 通过删除 HEAD 里的 b 并留下 D；未跟踪 c 不受影响', () => {
    const root = tmpRoot()
    write(root, ['skills', 'demo', 'SKILL.md'], '---\nname: demo\n---\n')
    write(root, ['skills', 'demo', 'scripts', 'a.mjs'], 'a\n')
    write(root, ['skills', 'demo', 'scripts', 'b.mjs'], 'b\n')
    expect(initReviewGit(root).success).toBe(true)
    write(root, ['skills', 'demo', 'scripts', 'c.mjs'], 'untracked c\n')

    const saved = saveAsset(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: demo\n---\n\n改\n' },
        { relPath: 'scripts/a.mjs', content: 'a2\n' },
      ],
      replaceScopes: ['scripts'],
    })
    expect(saved.queued).toBe(true)
    const detail = getEntryDetail(root, 'skills', 'demo', saved.timestamp!)
    expect(detail.deletedFiles).toEqual(['scripts/b.mjs'])
    expect(detail.skippedPruneFiles).toBeUndefined()

    const approved = approveEntry(root, 'skills', 'demo', saved.timestamp!)
    expect(approved.deletedFiles).toEqual(['scripts/b.mjs'])
    expect(fs.existsSync(ocean(root, 'skills', 'demo', 'scripts', 'b.mjs'))).toBe(false)
    expect(read(root, 'skills', 'demo', 'scripts', 'c.mjs')).toBe('untracked c\n')
    const names = execFileSync(
      'git',
      ['-C', ocean(root), 'show', '--name-status', '--format=', 'HEAD'],
      { encoding: 'utf-8' },
    ).split('\n').filter(Boolean).map((l) => l.replace('\t', ' '))
    expect(names).toContain('D skills/demo/scripts/b.mjs')
    expect(gitNames(root).some((p) => p.includes('c.mjs'))).toBe(false)
  })
})

describe('不在 HEAD 的资产：update 回退磁盘底稿 → 入队 → 通过后成为已通过资产', () => {
  it('拷进来的 nodes/b.md（未跟踪、不在 HEAD）可以 update 并 approve', () => {
    const root = tmpRoot()
    write(root, ['nodes', 'keep.md'], '---\nname: keep\n---\n')
    expect(initReviewGit(root).success).toBe(true)
    // 拷进来但未提交/未通过：不在 HEAD
    write(root, ['nodes', 'b.md'], '---\nname: b\ntype: business\ncustom: keep\n---\n\n旧的正文\n')
    expect(headAssetFiles(root, 'nodes', 'b')).toEqual([])

    const res = node.update(root, 'b', '新的正文', { description: '补描述' })
    expect(res.success).toBe(true)
    expect(res.queued).toBe(true)
    const entry = readEntry(root, 'nodes', 'b', res.timestamp!)!
    const snap = entry.files.find((f) => f.relPath === 'b.md')!.content
    expect(snap).toContain('custom: keep')
    expect(snap).toContain('description: 补描述')
    expect(snap).toContain('新的正文')
    expect(entry.baseRef).toBe('absent')

    const approved = approveEntry(root, 'nodes', 'b', res.timestamp!)
    expect(approved.success).toBe(true)
    expect(fs.existsSync(ocean(root, 'nodes', 'b.md'))).toBe(true)
    expect(read(root, 'nodes', 'b.md')).toContain('reviewStatus: approved')
    expect(read(root, 'nodes', 'b.md')).toContain('新的正文')
    expect(gitNames(root)).toEqual(['nodes/b.md'])
    expect(headAssetFiles(root, 'nodes', 'b')).toEqual(['b.md'])
  })

  it('两处都不存在的资产 update 仍报「不存在」', () => {
    const root = tmpRoot()
    expect(initReviewGit(root).success).toBe(true)
    expect(() => node.update(root, 'ghost', 'x', {})).toThrow(/节点不存在/)
  })
})

describe('知识 INDEX.md 重算按 HEAD：未提交的手工知识不计入', () => {
  it('INDEX 重算只含 HEAD 里的知识（overlay 当前通过资产），不含工作区未跟踪/手改内容', () => {
    const root = tmpRoot()
    write(root, ['knowledges', 'INDEX.md'], '---\nname: INDEX\n---\n\n旧索引\n')
    write(root, ['knowledges', 'entities', 'foo.md'], '---\nname: foo\ndomain: entities\n---\n\nfoo v1\n')
    write(root, ['knowledges', 'entities', 'bar.md'], '---\nname: bar\ndomain: entities\n---\n\nbar v1\n')
    expect(initReviewGit(root).success).toBe(true)

    // 工作区手工放一个未跟踪知识 + 手改 foo.md（不提交）
    write(root, ['knowledges', 'entities', 'manual-extra.md'], '---\nname: manual-extra\ndomain: entities\n---\n\n手写\n')
    write(root, ['knowledges', 'entities', 'foo.md'], '---\nname: foo\ndomain: entities\n---\n\n手改，不该当底稿\n')

    const res = knowledge.update(root, 'entities/foo', 'foo v2', { summary: '新摘要' })
    expect(res.success).toBe(true)
    expect(res.queued).toBe(true)
    const snap = readEntry(root, 'knowledges', 'entities/foo', res.timestamp!)!
      .files.find((f) => f.relPath === 'entities/foo.md')!.content
    expect(snap).not.toContain('手改，不该当底稿')
    expect(snap).toContain('foo v2')

    const approved = approveEntry(root, 'knowledges', 'entities/foo', res.timestamp!)
    expect(approved.success).toBe(true)
    const index = read(root, 'knowledges', 'INDEX.md')
    expect(index).toContain('foo.md')
    expect(index).toContain('bar.md')
    expect(index).not.toContain('manual-extra')
    // 未跟踪的手工知识仍保留、不提交
    expect(read(root, 'knowledges', 'entities', 'manual-extra.md')).toContain('手写')
    expect(gitNames(root)).toEqual(['knowledges/INDEX.md', 'knowledges/entities/foo.md'])
  })
})

describe('工作流草稿派生与快照也以 HEAD 为线上唯一来源', () => {
  it('磁盘手改 flow.json / nodes 不进草稿与快照；HEAD 节点被播种；未跟踪节点不入提交', () => {
    const root = tmpRoot()
    write(root, ['workflows', 'w1', 'WORKFLOW.md'], '---\ntype: workflow\nid: wf-1\nname: w1\ndescription: d\n---\n\n# w1\n')
    write(root, ['workflows', 'w1', 'meta-data', 'flow.json'], JSON.stringify({
      id: 'wf-1',
      name: 'w1',
      description: 'HEAD 描述',
      inputs: [],
      outputs: [],
      customFields: [],
      nodes: [
        { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
        { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
      ],
      edges: [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }],
    }, null, 2))
    write(root, ['workflows', 'w1', 'nodes', '局部A.md'], 'A v1 HEAD\n')
    expect(initReviewGit(root).success).toBe(true)

    // 工作区手改 flow.json / 已跟踪局部节点 + 放一个未跟踪局部节点
    write(root, ['workflows', 'w1', 'meta-data', 'flow.json'], JSON.stringify({
      id: 'wf-1',
      name: 'w1',
      description: '磁盘手改描述',
      nodes: [{ id: 'only-dirty', type: 'process' }],
      edges: [],
    }, null, 2))
    write(root, ['workflows', 'w1', 'nodes', '局部A.md'], 'A 磁盘手改\n')
    write(root, ['workflows', 'w1', 'nodes', '手动.md'], '未跟踪\n')

    // 任一编辑动作派生草稿：底稿来自 HEAD，播种也来自 HEAD（不读工作区手改/未跟踪）
    wf.createLocalNode(root, 'w1', '局部B', 'B v1 草稿\n')
    const draft = readDraft(root, 'w1')!
    expect(draft.flow.description).toBe('HEAD 描述')
    const draftNodes = workflowDraftLocalNodesDir(root, 'w1')
    expect(fs.readFileSync(path.join(draftNodes, '局部A.md'), 'utf-8')).toBe('A v1 HEAD\n')
    expect(fs.existsSync(path.join(draftNodes, '手动.md'))).toBe(false)

    const saved = wf.save(root, 'w1')
    expect(saved.success).toBe(true)
    expect(saved.queued).toBe(true)
    const snap = new Map(
      readEntry(root, 'workflows', 'w1', saved.timestamp!)!.files.map((f) => [f.relPath, f.content]),
    )
    expect(snap.get('nodes/局部A.md')).toBe('A v1 HEAD\n')
    expect(snap.get('nodes/局部B.md')).toBe('B v1 草稿\n')
    expect(snap.has('nodes/手动.md')).toBe(false)
    expect(snap.get('meta-data/flow.json')).toContain('HEAD 描述')
    expect(snap.get('meta-data/flow.json')).not.toContain('磁盘手改')

    const approved = approveEntry(root, 'workflows', 'w1', saved.timestamp!)
    expect(approved.success).toBe(true)
    expect(read(root, 'workflows', 'w1', 'nodes', '局部A.md')).toBe('A v1 HEAD\n')
    expect(read(root, 'workflows', 'w1', 'nodes', '局部B.md')).toBe('B v1 草稿\n')
    expect(read(root, 'workflows', 'w1', 'nodes', '手动.md')).toBe('未跟踪\n')
    expect(gitNames(root).some((p) => p.includes('手动'))).toBe(false)
    expect(gitNames(root)).toContain('workflows/w1/nodes/局部B.md')
    // 局部A 的 HEAD 内容与快照相同（手改已被 checkout 回退），不会出现在本次提交里
    expect(gitNames(root)).not.toContain('workflows/w1/nodes/局部A.md')
  })
})

describe('baseRef / stale 判定仍只看 HEAD（与工作区脏无关）', () => {
  it('脏工作区不改变 baseRef / stale；同资产快照入队后手改工作区不使其 stale', () => {
    const root = tmpRoot()
    write(root, ['nodes', 'a.md'], NODE_A_V1)
    expect(initReviewGit(root).success).toBe(true)
    const beforeRef = headAssetRef(root, 'nodes', 'a').ref

    write(root, ['nodes', 'a.md'], `${NODE_A_V1}手改\n`)
    write(root, ['nodes', 'manual.md'], '# 未跟踪\n')
    const saved = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv2\n' }],
    })
    expect(saved.queued).toBe(true)
    const entry = readEntry(root, 'nodes', 'a', saved.timestamp!)!
    expect(entry.baseRef).toBe(beforeRef)
    expect(listQueue(root, 'pending')[0].stale).toBe(false)
    // 手改工作区后 stale 仍按 HEAD 算
    write(root, ['nodes', 'a.md'], '---\nname: a\n---\n\n又一手改\n')
    expect(listQueue(root, 'pending')[0].stale).toBe(false)
  })
})
