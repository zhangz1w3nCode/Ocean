import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { saveAsset } from '../asset-write'
import { approveEntry, atomicWriteTextFileSync } from '../review-actions'
import { initReviewGit, readReviewConfig, runGit, writeReviewConfig } from '../review-git'
import { listQueue, readEntry } from '../review-queue'
import { applyAssetSync } from '../review-sync'

const roots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-reference-hooks-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const oceanPath = (root: string, rel: string): string => path.join(root, '.ocean', ...rel.split('/'))

const write = (root: string, rel: string, content: string): void => {
  const abs = oceanPath(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

const read = (root: string, rel: string): string => fs.readFileSync(oceanPath(root, rel), 'utf-8')

describe('reference hooks', () => {
  it('未托管 saveAsset 直写时生成并校验 reference', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/target.md`|依赖]]\n' }],
      source: 'create',
    })
    expect(res).toMatchObject({ success: true, queued: false })
    expect(read(root, 'nodes/source.md')).toContain('reference: [{ type: nodes, name: target, relation: 依赖 }]')
  })

  it('saveAsset 的 relationOverrides 覆盖正文已有 relation', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/target.md`|旧]]\n' }],
      source: 'create',
      relationOverrides: { 'nodes/target': '新' },
    })
    expect(res.success).toBe(true)
    expect(read(root, 'nodes/source.md')).toContain('relation: 新')
    expect(read(root, 'nodes/source.md')).not.toContain('relation: 旧')
  })

  it('saveAsset 的 relationOverrides 给正文无 label 的引用补上 relation', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/target.md`]]\n' }],
      source: 'create',
      relationOverrides: { 'nodes/target': '新' },
    })
    expect(res.success).toBe(true)
    expect(read(root, 'nodes/source.md')).toContain('reference: [{ type: nodes, name: target, relation: 新 }]')
  })

  it('不传 relationOverrides 时正文 relation 原样保留', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/target.md`|旧]]\n' }],
      source: 'create',
    })
    expect(res.success).toBe(true)
    expect(read(root, 'nodes/source.md')).toContain('reference: [{ type: nodes, name: target, relation: 旧 }]')
  })

  it('saveAsset 的 flow.json 解析失败返回结构化错误且不写盘', () => {
    const root = tmpRoot()
    const res = saveAsset(root, {
      kind: 'workflows',
      name: 'bad',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: bad\n---\n\n## 节点\n' },
        { relPath: 'meta-data/flow.json', content: '{broken' },
      ],
      source: 'create',
    })
    expect(res.success).toBe(false)
    expect(res.referenceError?.diagnostics[0].code).toBe('invalid-flow-json')
    expect(fs.existsSync(oceanPath(root, 'workflows/bad/WORKFLOW.md'))).toBe(false)
  })

  it('未托管目录型资产没有主 Markdown 时保持原有部分直写行为', () => {
    const root = tmpRoot()
    const res = saveAsset(root, {
      kind: 'skills',
      name: 'partial',
      files: [{ relPath: 'scripts/a.mjs', content: 'export {}\n' }],
      source: 'update',
    })
    expect(res.success).toBe(true)
    expect(read(root, 'skills/partial/scripts/a.mjs')).toBe('export {}\n')
  })

  it('同名歧义裸引用让保存成功但不写 reference，并返回 unresolved', () => {
    const root = tmpRoot()
    write(root, 'skills/same/SKILL.md', '---\nname: same\n---\n')
    write(root, 'workflows/same/WORKFLOW.md', '---\nname: same\n---\n')
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[same]]\n' }],
      source: 'create',
    })
    expect(res.success).toBe(true)
    expect(res.referenceUnresolved?.[0]).toMatchObject({ raw: 'same', reason: 'ambiguous-bare-name' })
    expect(read(root, 'nodes/source.md')).not.toContain('reference:')
  })

  it('悬空目标照常写入 reference', () => {
    const root = tmpRoot()
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/missing.md`]]\n' }],
      source: 'create',
    })
    expect(res.success).toBe(true)
    expect(read(root, 'nodes/source.md')).toContain('reference: [{ type: nodes, name: missing }]')
  })

  it('同名歧义裸引用不阻断 approveEntry', () => {
    const root = tmpRoot()
    write(root, 'skills/same/SKILL.md', '---\nname: same\n---\n')
    write(root, 'workflows/same/WORKFLOW.md', '---\nname: same\n---\n')
    expect(initReviewGit(root).success).toBe(true)
    const saved = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[same]]\n' }],
      source: 'create',
    })
    expect(saved.success).toBe(true)
    const approved = approveEntry(root, 'nodes', 'source', saved.timestamp!)
    expect(approved.success).toBe(true)
    expect(approved.referenceUnresolved?.[0]).toMatchObject({ raw: 'same', reason: 'ambiguous-bare-name' })
    expect(read(root, 'nodes/source.md')).not.toContain('reference:')
  })

  it('托管 saveAsset 在快照合并后生成 reference，入队内容与线上都使用新声明', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    expect(initReviewGit(root).success).toBe(true)
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/target.md`]]\n' }],
      source: 'create',
    })
    expect(res.queued).toBe(true)
    const entry = readEntry(root, 'nodes', 'source', res.timestamp!)!
    expect(entry.files[0].content).toContain('reference: [{ type: nodes, name: target }]')
    expect(fs.existsSync(oceanPath(root, 'nodes/source.md'))).toBe(false)
  })

  it('托管 saveAsset + approve 保留 relationOverrides 覆盖', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    expect(initReviewGit(root).success).toBe(true)
    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/target.md`|旧]]\n' }],
      source: 'create',
      relationOverrides: { 'nodes/target': '新' },
    })
    expect(res.queued).toBe(true)
    const entry = readEntry(root, 'nodes', 'source', res.timestamp!)!
    expect(entry.files[0].content).toContain('relation: 新')
    const approved = approveEntry(root, 'nodes', 'source', res.timestamp!)
    expect(approved.success).toBe(true)
    expect(read(root, 'nodes/source.md')).toContain('relation: 新')
  })

  it('approveEntry 在写盘前重解析快照，reference 被篡改时拒绝且不落线上', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    expect(initReviewGit(root).success).toBe(true)
    const saved = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/target.md`]]\n' }],
      source: 'create',
    })
    const queueFile = oceanPath(root, `reviewQueue/nodes/source/${saved.timestamp}/source.md`)
    fs.writeFileSync(
      queueFile,
      fs.readFileSync(queueFile, 'utf-8').replace(/^reference:.*\n/m, 'reference: []\n'),
      'utf-8',
    )

    const approved = approveEntry(root, 'nodes', 'source', saved.timestamp!)
    expect(approved.success).toBe(false)
    expect(approved.error).toContain('reference')
    expect(approved.referenceError?.missing).toEqual([{ type: 'nodes', name: 'target' }])
    expect(fs.existsSync(oceanPath(root, 'nodes/source.md'))).toBe(false)
  })

  it('旧待审快照没有 reference 字段时先按正文生成再通过，不直接拒绝', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    expect(initReviewGit(root).success).toBe(true)
    const saved = saveAsset(root, {
      kind: 'nodes',
      name: 'source',
      files: [{ relPath: 'source.md', content: '---\nname: source\n---\n\n[[`nodes/target.md`]]\n' }],
      source: 'create',
    })
    const queueFile = oceanPath(root, `reviewQueue/nodes/source/${saved.timestamp}/source.md`)
    fs.writeFileSync(queueFile, fs.readFileSync(queueFile, 'utf-8').replace(/^reference:.*\n/m, ''), 'utf-8')

    const approved = approveEntry(root, 'nodes', 'source', saved.timestamp!)
    expect(approved.success).toBe(true)
    expect(read(root, 'nodes/source.md')).toContain('reference: [{ type: nodes, name: target }]')
  })

  it('queue 回填使用同目录 tmp+rename，rename 失败时原目标保持完整', () => {
    const root = tmpRoot()
    const target = path.join(root, 'queue-primary.md')
    fs.writeFileSync(target, 'original', 'utf-8')

    expect(() => atomicWriteTextFileSync(target, 'new', {
      writeFileSync: (file, data, encoding) => fs.writeFileSync(file, data, encoding),
      renameSync: () => { throw new Error('rename failed') },
      existsSync: (file) => fs.existsSync(file),
      unlinkSync: (file) => fs.unlinkSync(file),
    })).toThrow('rename failed')
    expect(fs.readFileSync(target, 'utf-8')).toBe('original')
    expect(fs.readdirSync(root).some((name) => name.endsWith('.tmp'))).toBe(false)

    atomicWriteTextFileSync(target, 'replacement')
    expect(fs.readFileSync(target, 'utf-8')).toBe('replacement')

    const source = fs.readFileSync(path.resolve(__dirname, '../review-actions.ts'), 'utf-8')
    expect(source).toContain('atomicWriteTextFileSync(queuePath, generatedPrimary.content)')
  })

  it('旧工作流快照缺 reference 时按 flow.json nodeRefPath 生成后通过', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    expect(initReviewGit(root).success).toBe(true)
    const saved = saveAsset(root, {
      kind: 'workflows',
      name: 'legacy-flow',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: legacy-flow\n---\n\n# legacy\n' },
        {
          relPath: 'meta-data/flow.json',
          content: JSON.stringify({ nodes: [{ type: 'business', data: { nodeRefPath: 'nodes/target.md' } }] }),
        },
      ],
      source: 'create',
    })
    expect(saved.success).toBe(true)
    const queueFile = oceanPath(root, `reviewQueue/workflows/legacy-flow/${saved.timestamp}/WORKFLOW.md`)
    fs.writeFileSync(queueFile, fs.readFileSync(queueFile, 'utf-8').replace(/^reference:.*\n/m, ''), 'utf-8')

    const approved = approveEntry(root, 'workflows', 'legacy-flow', saved.timestamp!)
    expect(approved.success).toBe(true)
    expect(read(root, 'workflows/legacy-flow/WORKFLOW.md')).toContain('reference: [{ type: nodes, name: target }]')
  })

  it('review init 在基线提交前生成 reference，单项 flow.json 损坏只记录跳过', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\n---\n')
    write(root, 'nodes/source.md', '---\nname: source\n---\n\n[[`nodes/target.md`]]\n')
    write(root, 'workflows/bad/WORKFLOW.md', '---\nname: bad\n---\n\n## 节点\n')
    write(root, 'workflows/bad/meta-data/flow.json', '{broken')
    const init = initReviewGit(root)
    expect(init.success).toBe(true)
    expect(init.referenceFiles).toContain('nodes/source.md')
    expect(init.referenceSkipped).toContainEqual(expect.objectContaining({ path: 'workflows/bad/WORKFLOW.md' }))
    expect(read(root, 'nodes/source.md')).toContain('reference: [{ type: nodes, name: target }]')
  })

  it('review sync 单项 reference 失败跳过并汇总，不阻断其它资产', () => {
    const root = tmpRoot()
    write(root, 'nodes/base.md', '---\nname: base\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n')
    expect(initReviewGit(root).success).toBe(true)

    write(root, 'nodes/target.md', '---\nname: target\n---\n\n# target\n')
    write(root, 'nodes/source.md', '---\nname: source\n---\n\n[[`nodes/target.md`]]\n')
    write(root, 'workflows/bad/WORKFLOW.md', '---\nname: bad\n---\n\n## 节点\n')
    write(root, 'workflows/bad/meta-data/flow.json', '{broken')

    const synced = applyAssetSync(root)
    expect(synced.success).toBe(true)
    expect(synced.changed).toBe(true)
    expect(synced.referenceFiles).toContain('nodes/source.md')
    expect(synced.referenceSkipped).toContainEqual(expect.objectContaining({ path: 'workflows/bad/WORKFLOW.md' }))
    expect(read(root, 'nodes/source.md')).toContain('reference: [{ type: nodes, name: target }]')
    expect(read(root, 'workflows/bad/meta-data/flow.json')).toBe('{broken')
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })

  it('review sync 在 plan.hasChanges=false 时仍会补生成并提交 reference', () => {
    const root = tmpRoot()
    write(root, 'nodes/target.md', '---\nname: target\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n')
    write(root, 'nodes/source.md', '---\nname: source\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n[[`nodes/target.md`]]\n')
    expect(initReviewGit(root).success).toBe(true)

    const withoutReference = read(root, 'nodes/source.md').replace(/^reference:.*\n/m, '')
    fs.writeFileSync(oceanPath(root, 'nodes/source.md'), withoutReference, 'utf-8')
    const add = runGit(root, ['add', '--', 'nodes/source.md'])
    expect(add.status).toBe(0)
    const commit = runGit(root, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'test: stale reference'])
    expect(commit.status).toBe(0)
    const head = runGit(root, ['rev-parse', 'HEAD'])
    const initialCommit = String(head.stdout || '').trim()
    expect(writeReviewConfig(root, { ...readReviewConfig(root), initialCommit }).success).toBe(true)

    const synced = applyAssetSync(root)
    expect(synced.success).toBe(true)
    expect(synced.changed).toBe(true)
    expect(synced.referenceFiles).toContain('nodes/source.md')
    expect(read(root, 'nodes/source.md')).toContain('reference: [{ type: nodes, name: target }]')
  })
})
