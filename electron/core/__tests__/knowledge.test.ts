import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as knowledge from '../knowledge'
import { initReviewGit } from '../review-git'
import { readEntry } from '../review-queue'
import { approveEntry } from '../review-actions'

function tmpRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-knowledge-'))
}

describe('knowledge.create 不写 status', () => {
  it('托管新建：入队快照只有 reviewStatus: pending；通过后线上只有 reviewStatus: approved + reviewedAt', () => {
    const root = tmpRoot()
    initReviewGit(root)
    const res = knowledge.create(root, 'entities/foo', '正文', { summary: '摘要', tags: ['t'] })
    expect(res.success).toBe(true)
    expect(res.queued).toBe(true)

    const entry = readEntry(root, 'knowledges', 'entities/foo', res.timestamp!)!
    expect(entry).not.toBeNull()
    const snapshot = entry.files.find((f) => f.relPath === 'entities/foo.md')!.content
    expect(snapshot).toContain('reviewStatus: pending')
    expect(snapshot).not.toMatch(/^status:/m)

    expect(approveEntry(root, 'knowledges', 'entities/foo', res.timestamp!).success).toBe(true)
    const live = fs.readFileSync(path.join(root, '.ocean', 'knowledges', 'entities', 'foo.md'), 'utf-8')
    expect(live).toContain('reviewStatus: approved')
    expect(live).toContain('reviewedAt:')
    expect(live).not.toMatch(/^status:/m)
    expect(live).toContain('正文')
  })

  it('未托管新建：线上文件同样不写 status', () => {
    const root = tmpRoot()
    const res = knowledge.create(root, 'plain', '正文', { summary: '摘要', tags: [] })
    expect(res.success).toBe(true)
    expect(res.queued).toBe(false)
    const live = fs.readFileSync(path.join(root, '.ocean', 'knowledges', 'plain.md'), 'utf-8')
    expect(live).not.toMatch(/^status:/m)
    expect(live).toContain('name: plain')
  })
})

describe('knowledge.update 惰性清理旧 status', () => {
  it('旧文件含 status: pending，保存后 status 行消失、domain/reviewStatus 等其它字段保留', () => {
    const root = tmpRoot()
    const dir = path.join(root, '.ocean', 'knowledges', 'entities')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'foo.md')
    fs.writeFileSync(
      file,
      '---\nname: foo\ndomain: entities\nsummary: 旧摘要\nstatus: pending\nreviewStatus: approved\n---\n\n旧正文\n',
    )

    const res = knowledge.update(root, 'entities/foo', '新正文', { summary: '新摘要' })
    expect(res.success).toBe(true)
    const live = fs.readFileSync(file, 'utf-8')
    expect(live).not.toMatch(/^status:/m)
    expect(live).toContain('domain: entities')
    expect(live).toContain('summary: 新摘要')
    expect(live).toContain('reviewStatus: approved')
    expect(live).toContain('新正文')
  })
})

describe('knowledge.search 检索全部线上知识', () => {
  it('带 status: pending 的存量知识能被检索到，INDEX.md 仍被排除', () => {
    const root = tmpRoot()
    const dir = path.join(root, '.ocean', 'knowledges')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'legacy.md'), '---\nname: legacy\nstatus: pending\n---\n\n口令是 banana\n')
    fs.writeFileSync(path.join(dir, 'INDEX.md'), '---\nname: INDEX\n---\n\nbanana 索引\n')

    const results = knowledge.search(root, 'banana')
    expect(results.map((r) => r.path)).toEqual(['legacy.md'])
    expect(results[0].name).toBe('legacy')
    // 已废弃的 status 也不再出现在检索元数据里
    expect(results[0].metadata.status).toBeUndefined()
  })

  it('无关键词时返回空数组', () => {
    const root = tmpRoot()
    expect(knowledge.search(root, '   ')).toEqual([])
  })
})