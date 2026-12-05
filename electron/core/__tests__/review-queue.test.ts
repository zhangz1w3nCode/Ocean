import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { enqueue, listQueue, readEntry, removeEntry, setEntryStatus } from '../review-queue'
import { readFrontmatterField } from '../review-frontmatter'

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-q-'))

describe('review-queue', () => {
  it('单文件资产入队写 pending 与快照', () => {
    const r = root()
    const res = enqueue(r, { kind: 'nodes', name: '巡检', files: [{ relPath: '巡检.md', content: '---\nname: 巡检\n---\n正文\n' }] })
    expect(res.queued).toBe(true)
    const entry = readEntry(r, 'nodes', '巡检', res.timestamp!)
    expect(entry).not.toBeNull()
    expect(entry!.files[0].relPath).toBe('巡检.md')
    expect(readFrontmatterField(entry!.files[0].content, 'reviewStatus')).toBe('pending')
  })

  it('目录型资产保留多文件，排除 instance', () => {
    const r = root()
    const res = enqueue(r, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: w1\n---\n' },
        { relPath: 'meta-data/flow.json', content: '{}' },
        { relPath: 'instance/run.json', content: '{"runtime":true}' },
      ],
    })
    const entry = readEntry(r, 'workflows', 'w1', res.timestamp!)
    expect(entry!.files.map((f) => f.relPath).sort()).toEqual(['WORKFLOW.md', 'meta-data/flow.json'])
  })

  it('listQueue 默认只返回 pending，拒绝后出现在 rejected', () => {
    const r = root()
    const a = enqueue(r, { kind: 'agents', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n' }] })
    expect(listQueue(r, 'pending')).toHaveLength(1)
    setEntryStatus(r, 'agents', 'a', a.timestamp!, 'rejected', { reason: '描述不清' })
    expect(listQueue(r, 'pending')).toHaveLength(0)
    const rejected = listQueue(r, 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reviewReason).toBe('描述不清')
  })

  it('removeEntry 删除整个时间戳目录', () => {
    const r = root()
    const a = enqueue(r, { kind: 'nodes', name: 'n', files: [{ relPath: 'n.md', content: '---\nname: n\n---\n' }] })
    removeEntry(r, 'nodes', 'n', a.timestamp!)
    expect(readEntry(r, 'nodes', 'n', a.timestamp!)).toBeNull()
  })

  it('处理完最后一个条目时删除空的 <kind>/<name>/ 目录', () => {
    const r = root()
    const a = enqueue(r, { kind: 'nodes', name: 'n', files: [{ relPath: 'n.md', content: '---\nname: n\n---\n' }] })
    const b = enqueue(r, { kind: 'nodes', name: 'n', files: [{ relPath: 'n.md', content: '---\nname: n\n---\n第二版\n' }] })
    const assetDir = path.join(r, '.ocean', 'reviewQueue', 'nodes', 'n')
    removeEntry(r, 'nodes', 'n', a.timestamp!)
    // 还有一条待审：父目录必须保留
    expect(fs.existsSync(assetDir)).toBe(true)
    removeEntry(r, 'nodes', 'n', b.timestamp!)
    // 最后一条处理完：<kind>/<name> 清空后删除，但 nodes 层保留
    expect(fs.existsSync(assetDir)).toBe(false)
    expect(fs.existsSync(path.join(r, '.ocean', 'reviewQueue', 'nodes'))).toBe(true)
  })

  it('知识子目录路径按层级保存，同一资产多条待审按时间戳升序', () => {
    const r = root()
    const a = enqueue(r, { kind: 'knowledges', name: 'entities/foo', files: [{ relPath: 'entities/foo.md', content: '---\nname: foo\n---\n' }] })
    const b = enqueue(r, { kind: 'knowledges', name: 'entities/foo', files: [{ relPath: 'entities/foo.md', content: '---\nname: foo\n---\n二\n' }] })
    expect(Number(b.timestamp)).toBeGreaterThan(Number(a.timestamp))
    const list = listQueue(r, 'pending')
    expect(list.map((e) => e.name)).toEqual(['entities/foo', 'entities/foo'])
    expect(list[0].timestamp).toBe(a.timestamp)
    expect(fs.existsSync(path.join(r, '.ocean', 'reviewQueue', 'knowledges', 'entities', 'foo', a.timestamp!, 'entities', 'foo.md'))).toBe(true)
  })

  it('拒绝非法资产名与空文件', () => {
    const r = root()
    expect(enqueue(r, { kind: 'nodes', name: '../x', files: [{ relPath: 'x.md', content: '' }] }).queued).toBe(false)
    expect(enqueue(r, { kind: 'nodes', name: 'n', files: [] }).queued).toBe(false)
  })
})