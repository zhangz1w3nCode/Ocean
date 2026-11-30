import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { initReviewGit } from '../review-git'
import { saveAsset } from '../asset-write'
import { listQueue } from '../review-queue'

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

  it('已托管时入队前把工作区对齐到托管分支 HEAD', () => {
    const r = root()
    fs.mkdirSync(path.join(r, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(r, '.ocean', 'nodes', 'a.md'), '# a\n')
    initReviewGit(r)
    fs.writeFileSync(path.join(r, '.ocean', 'nodes', 'a.md'), '# 脏改动\n')
    const res = saveAsset(r, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '# 新内容\n' }], source: 'update' })
    expect(res.queued).toBe(true)
    // 线上文件回到分支 HEAD，新内容只在队列里
    expect(fs.readFileSync(path.join(r, '.ocean', 'nodes', 'a.md'), 'utf-8')).toBe('# a\n')
    const queued = listQueue(r, 'pending')
    expect(queued).toHaveLength(1)
    expect(queued[0].files[0].content).toContain('新内容')
  })

  it('单文件资产只接受 <name>.md', () => {
    const r = root()
    const res = saveAsset(r, { kind: 'nodes', name: 'n', files: [{ relPath: 'other.md', content: 'x' }], source: 'update' })
    expect(res.success).toBe(false)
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