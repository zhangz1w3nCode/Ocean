import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { initReviewGit } from '../review-git'
import { saveAsset } from '../asset-write'
import { listQueue, readEntry } from '../review-queue'
import { approveEntry } from '../review-actions'

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-w-'))

describe('asset-write', () => {
  it('未托管时直写线上文件', () => {
    const r = root()
    const res = saveAsset(r, { kind: 'nodes', name: 'n', files: [{ relPath: 'n.md', content: '# n\n' }], source: 'create' })
    expect(res).toMatchObject({ success: true, queued: false })
    expect(fs.readFileSync(path.join(r, '.ocean', 'nodes', 'n.md'), 'utf-8')).toBe('# n\n')
  })

  it('已托管时入队且不写线上文件', () => {
    const r = root()
    initReviewGit(r)
    const res = saveAsset(r, { kind: 'nodes', name: 'n', files: [{ relPath: 'n.md', content: '---\nname: n\n---\n' }], source: 'update' })
    expect(res.queued).toBe(true)
    expect(fs.existsSync(path.join(r, '.ocean', 'nodes', 'n.md'))).toBe(false)
    const queued = listQueue(r, 'pending')
    expect(queued).toHaveLength(1)
    // 显式传入的 source 优先生效
    expect(queued[0].source).toBe('update')
  })

  it('不传 source 时按线上是否存在推断来源', () => {
    const r = root()
    fs.mkdirSync(path.join(r, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(r, '.ocean', 'nodes', '旧.md'), '---\nname: 旧\n---\n')
    initReviewGit(r)
    saveAsset(r, { kind: 'nodes', name: '新', files: [{ relPath: '新.md', content: '---\nname: 新\n---\n' }] })
    saveAsset(r, { kind: 'nodes', name: '旧', files: [{ relPath: '旧.md', content: '---\nname: 旧\n---\n改\n' }] })
    const sources = listQueue(r, 'pending').map((e) => `${e.name}:${e.source}`)
    expect(sources).toEqual(['新:create', '旧:update'])
  })

  it('非法资产名直接失败', () => {
    const r = root()
    expect(saveAsset(r, { kind: 'nodes', name: '../x', files: [], source: 'create' }).success).toBe(false)
  })

  it('已托管时脏工作区拒绝入队：不静默还原、不丢内容（P1-3）', () => {
    const r = root()
    fs.mkdirSync(path.join(r, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(r, '.ocean', 'nodes', 'a.md'), '# a\n')
    initReviewGit(r)
    fs.writeFileSync(path.join(r, '.ocean', 'nodes', 'a.md'), '# 脏改动\n')
    const res = saveAsset(r, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '# 新内容\n' }], source: 'update' })
    expect(res.success).toBe(false)
    expect(res.error).toContain('nodes/a.md')
    // 不静默还原：线上保持用户写入的内容，队列也不产生半成品
    expect(fs.readFileSync(path.join(r, '.ocean', 'nodes', 'a.md'), 'utf-8')).toBe('# 脏改动\n')
    expect(listQueue(r, 'pending')).toHaveLength(0)
  })

  it('已托管时资产目录存在未跟踪文件 → 入队被拒且文件仍在（P1-3）', () => {
    const r = root()
    fs.mkdirSync(path.join(r, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(r, '.ocean', 'nodes', 'a.md'), '# a\n')
    initReviewGit(r)
    fs.writeFileSync(path.join(r, '.ocean', 'nodes', 'draft.md'), '# 手写草稿\n')
    const res = saveAsset(r, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '# 新\n' }] })
    expect(res.success).toBe(false)
    expect(res.error).toContain('draft.md')
    expect(fs.readFileSync(path.join(r, '.ocean', 'nodes', 'draft.md'), 'utf-8')).toBe('# 手写草稿\n')
    expect(listQueue(r, 'pending')).toHaveLength(0)
  })

  it('单文件资产只接受 <name>.md', () => {
    const r = root()
    const res = saveAsset(r, { kind: 'nodes', name: 'n', files: [{ relPath: 'other.md', content: 'x' }], source: 'update' })
    expect(res.success).toBe(false)
  })

  it('目录型资产入队时把线上现有文件合并成完整快照（workflows 排除 instance/）', () => {
    const r = root()
    const wf = path.join(r, '.ocean', 'workflows', 'w1')
    fs.mkdirSync(path.join(wf, 'meta-data'), { recursive: true })
    fs.mkdirSync(path.join(wf, 'instance'), { recursive: true })
    fs.writeFileSync(path.join(wf, 'WORKFLOW.md'), '---\nname: w1\n---\n\n# v1\n')
    fs.writeFileSync(path.join(wf, 'meta-data', 'flow.json'), '{"nodes":[{"id":"start-1"}]}')
    fs.writeFileSync(path.join(wf, 'instance', 'run.json'), '{"runtime":true}')
    initReviewGit(r)

    const res = saveAsset(r, {
      kind: 'workflows',
      name: 'w1',
      files: [{ relPath: 'meta-data/flow.json', content: '{"nodes":[{"id":"start-1"},{"id":"process-2"}]}' }],
      source: 'update',
    })
    expect(res.queued).toBe(true)
    const pending = listQueue(r, 'pending')
    expect(pending).toHaveLength(1)
    const entry = readEntry(r, 'workflows', 'w1', res.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort()).toEqual(['WORKFLOW.md', 'meta-data/flow.json'])
    // 主 md 用线上内容补齐（本次没传）
    expect(entry.files.find((f) => f.relPath === 'WORKFLOW.md')!.content).toContain('# v1')
    // instance/ 与 .review.json 不进快照
    expect(entry.files.some((f) => f.relPath.includes('instance/'))).toBe(false)
    expect(entry.files.some((f) => f.relPath === '.review.json')).toBe(false)
  })

  it('一次目录型资产保存只产生 1 条待审，通过后 md 与 json 同一条提交', () => {
    const r = root()
    const wf = path.join(r, '.ocean', 'workflows', 'w1')
    fs.mkdirSync(path.join(wf, 'meta-data'), { recursive: true })
    fs.mkdirSync(path.join(wf, 'instance'), { recursive: true })
    fs.writeFileSync(path.join(wf, 'WORKFLOW.md'), '---\nname: w1\n---\n\n# v1\n')
    fs.writeFileSync(path.join(wf, 'meta-data', 'flow.json'), '{"nodes":[]}')
    fs.writeFileSync(path.join(wf, 'instance', 'run.json'), '{"runtime":true}')
    initReviewGit(r)

    const res = saveAsset(r, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: w1\n---\n\n# v2\n' },
        { relPath: 'meta-data/flow.json', content: '{"nodes":[{"id":"process-2"}]}' },
      ],
      source: 'update',
    })
    expect(listQueue(r, 'pending')).toHaveLength(1)
    expect(approveEntry(r, 'workflows', 'w1', res.timestamp!, { message: 'feat(workflows): w1 v2' }).success).toBe(true)

    expect(fs.readFileSync(path.join(wf, 'WORKFLOW.md'), 'utf-8')).toContain('# v2')
    expect(fs.readFileSync(path.join(wf, 'meta-data', 'flow.json'), 'utf-8')).toContain('process-2')
    expect(fs.readFileSync(path.join(wf, 'instance', 'run.json'), 'utf-8')).toBe('{"runtime":true}')
    const names = require('node:child_process').execFileSync(
      'git', ['-C', path.join(r, '.ocean'), 'show', '--name-only', '--format=', 'HEAD'], { encoding: 'utf-8' },
    ).split('\n').filter(Boolean).sort()
    expect(names).toEqual(['workflows/w1/WORKFLOW.md', 'workflows/w1/meta-data/flow.json'])
  })

  it('技能快照同样补齐 SKILL.md 与线上已有资源文件', () => {
    const r = root()
    const skill = path.join(r, '.ocean', 'skills', 's1')
    fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: s1\n---\n\n正文\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'x.mjs'), 'export const x = 1\n')
    initReviewGit(r)

    const res = saveAsset(r, {
      kind: 'skills',
      name: 's1',
      files: [{ relPath: 'scripts/y.mjs', content: 'export const y = 2\n' }],
      source: 'update',
    })
    const entry = readEntry(r, 'skills', 's1', res.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort()).toEqual(['SKILL.md', 'scripts/x.mjs', 'scripts/y.mjs'])
  })

  it('技能编辑器草稿（replaceScopes）：草稿里删掉的文件不进快照，子目录内容仍按线上补齐', () => {
    const r = root()
    const skill = path.join(r, '.ocean', 'skills', 's1')
    fs.mkdirSync(path.join(skill, 'scripts', 'lib'), { recursive: true })
    fs.mkdirSync(path.join(skill, 'references'), { recursive: true })
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: s1\n---\n\n正文\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'old.mjs'), 'export const old = 1\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'lib', 'keep.mjs'), 'keep\n')
    fs.writeFileSync(path.join(skill, 'references', 'old.md'), '# old\n')
    fs.writeFileSync(path.join(skill, 'NOTES.md'), '# 根目录说明\n')
    initReviewGit(r)

    const res = saveAsset(r, {
      kind: 'skills',
      name: 's1',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: s1\n---\n\n新正文\n' },
        { relPath: 'scripts/a.mjs', content: 'export const a = 1\n' },
        { relPath: 'scripts/b.mjs', content: 'export const b = 2\n' },
        { relPath: 'references/guide.md', content: '# 指南\n' },
      ],
      source: 'update',
      replaceScopes: ['scripts', 'references', 'examples'],
    })
    expect(res.queued).toBe(true)
    expect(listQueue(r, 'pending')).toHaveLength(1)
    const entry = readEntry(r, 'skills', 's1', res.timestamp!)!
    // replaceScopes 里的直接子文件（scripts/old.mjs、references/old.md）草稿没有 → 视为删除；
    // 子目录内容（scripts/lib/keep.mjs）与不在 scope 里的文件（NOTES.md）按线上保留
    expect(entry.files.map((f) => f.relPath).sort()).toEqual([
      'NOTES.md',
      'SKILL.md',
      'references/guide.md',
      'scripts/a.mjs',
      'scripts/b.mjs',
      'scripts/lib/keep.mjs',
    ])
    // 入队不写线上
    expect(fs.readFileSync(path.join(skill, 'scripts', 'old.mjs'), 'utf-8')).toBe('export const old = 1\n')
  })

  it('未托管时草稿里删掉的文件在保存时移除，且不误删草稿读不到的子目录内容', () => {
    const r = root()
    const skill = path.join(r, '.ocean', 'skills', 's1')
    fs.mkdirSync(path.join(skill, 'scripts', 'lib'), { recursive: true })
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: s1\n---\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'old.mjs'), 'old\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'lib', 'keep.mjs'), 'keep\n')

    const res = saveAsset(r, {
      kind: 'skills',
      name: 's1',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: s1\n---\n\n正文\n' },
        { relPath: 'scripts/new.mjs', content: 'new\n' },
      ],
      source: 'update',
      replaceScopes: ['scripts', 'references', 'examples'],
    })
    expect(res).toMatchObject({ success: true, queued: false })
    expect(fs.existsSync(path.join(skill, 'scripts', 'old.mjs'))).toBe(false)
    expect(fs.readFileSync(path.join(skill, 'scripts', 'new.mjs'), 'utf-8')).toBe('new\n')
    // 草稿只读得到 scripts 的直接子文件，子目录内容一律保留
    expect(fs.readFileSync(path.join(skill, 'scripts', 'lib', 'keep.mjs'), 'utf-8')).toBe('keep\n')
  })

  it('目录型资产缺主文件且线上不存在时拒绝入队', () => {
    const r = root()
    fs.mkdirSync(path.join(r, '.ocean', 'workflows'), { recursive: true })
    initReviewGit(r)
    const res = saveAsset(r, {
      kind: 'workflows',
      name: 'brand-new',
      files: [{ relPath: 'meta-data/flow.json', content: '{"nodes":[]}' }],
      source: 'create',
    })
    expect(res.success).toBe(false)
    expect(res.error).toContain('WORKFLOW.md')
    expect(listQueue(r, 'pending')).toHaveLength(0)
  })

  it('目录型资产按相对路径直写', () => {
    const r = root()
    const res = saveAsset(r, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: w1\n---\n' },
        { relPath: 'meta-data/flow.json', content: '{"nodes":[]}' },
      ],
      source: 'create',
    })
    expect(res.success).toBe(true)
    expect(fs.readFileSync(path.join(r, '.ocean', 'workflows', 'w1', 'meta-data', 'flow.json'), 'utf-8')).toBe('{"nodes":[]}')
  })
})