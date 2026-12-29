import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  REVIEW_FIELDS_NOTE,
  diffReviewDetailFiles,
  diffLines,
  diffReviewFiles,
  hasVisibleDiff,
  stripReviewFields,
} from '../review-diff'
import { reviewEntryDiff } from '../review-actions'
import { enqueue } from '../review-queue'
import { initReviewGit } from '../review-git'

const lines = (...items: string[]): string => items.map((l) => `${l}\n`).join('')

const hunkHeaders = (diff: string): string[] => diff.split('\n').filter((l) => l.startsWith('@@ '))

describe('stripReviewFields：只剥审核字段', () => {
  it('只改 reviewStatus / reviewedAt → 剥完完全相同', () => {
    const live = '---\nname: 巡检\ndescription: 定时巡检\ntype: business\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n正文\n'
    const pending = '---\nname: 巡检\ndescription: 定时巡检\ntype: business\nreviewStatus: pending\nreviewedAt: 2025-12-31T00:00:00.000Z\n---\n\n正文\n'
    expect(stripReviewFields(live)).toBe(stripReviewFields(pending))
    expect(stripReviewFields(live)).not.toContain('reviewStatus')
    expect(stripReviewFields(live)).not.toContain('reviewedAt')
  })

  it('真实元信息（description / tags）变更必须保留', () => {
    const live = '---\nname: a\ndescription: 旧描述\ntags: [x]\nreviewStatus: approved\n---\n\n正文\n'
    const pending = '---\nname: a\ndescription: 新描述\ntags: [x, y]\nreviewStatus: pending\n---\n\n正文\n'
    const before = stripReviewFields(live)
    const after = stripReviewFields(pending)
    expect(before).not.toBe(after)
    expect(before).toContain('description: 旧描述')
    expect(after).toContain('description: 新描述')
    expect(after).toContain('tags: [x, y]')
  })

  it('正文变更保留；reviewReason 一并剥掉', () => {
    const live = '---\nname: a\nreviewStatus: rejected\nreviewReason: 描述不清\n---\n\n旧正文\n'
    const pending = '---\nname: a\n---\n\n新正文\n'
    const before = stripReviewFields(live)
    expect(before).not.toContain('reviewReason')
    expect(before).not.toContain('描述不清')
    expect(diffLines(before, stripReviewFields(pending)).diff).toContain('+新正文')
  })

  it('无 frontmatter 或没有审核字段时是恒等函数（不重写文件）', () => {
    const plain = 'export const a = 1\n'
    expect(stripReviewFields(plain)).toBe(plain)
    const noReview = '---\nname: a\ndescription: d\n---\n\n正文\n'
    expect(stripReviewFields(noReview)).toBe(noReview)
    // 正文里出现同名字样不能被误删（只动 frontmatter）
    const inBody = '---\nname: a\n---\n\nreviewStatus: 这是正文里的示例\n'
    expect(stripReviewFields(inBody)).toBe(inBody)
  })

  it('frontmatter 只有审核字段时连同空壳一起去掉，不留假差异', () => {
    const onlyReview = '---\nreviewStatus: pending\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n正文\n'
    expect(stripReviewFields(onlyReview)).toBe('正文\n')
  })
})

describe('diffReviewDetailFiles：状态、统计与保守重命名', () => {
  it('A/M/D/U 状态与行数都来自 diffReviewFiles；删除是完整 deletion diff', () => {
    const res = diffReviewDetailFiles([
      { relPath: 'added.md', before: null, after: 'a\nb\n' },
      { relPath: 'modified.md', before: 'old\n', after: 'new\n' },
      { relPath: 'deleted.md', before: 'gone-1\ngone-2\n', after: null },
      {
        relPath: 'unchanged.md',
        before: '---\nreviewStatus: approved\n---\nbody\n',
        after: '---\nreviewStatus: pending\n---\nbody\n',
      },
    ])
    expect(res.files.map((file) => [file.relPath, file.status, file.adds, file.dels])).toEqual([
      ['added.md', 'added', 2, 0],
      ['modified.md', 'modified', 1, 1],
      ['deleted.md', 'deleted', 0, 2],
      ['unchanged.md', 'unchanged', 0, 0],
    ])
    expect(res.files[2].diff).toContain('-gone-1\n-gone-2')
  })

  it('唯一删除 + 唯一新增且剥完审核字段完全相同 → renamed', () => {
    const res = diffReviewDetailFiles([
      {
        relPath: 'references/new.md',
        before: null,
        after: '---\nreviewStatus: pending\n---\n同一份内容\n',
      },
      {
        relPath: 'references/old.md',
        before: '---\nreviewStatus: approved\n---\n同一份内容\n',
        after: null,
      },
    ])
    expect(res.files).toHaveLength(1)
    expect(res.files[0]).toMatchObject({
      relPath: 'references/new.md',
      oldPath: 'references/old.md',
      status: 'renamed',
      adds: 0,
      dels: 0,
    })
  })

  it('同一内容存在多个候选时不猜，降级为 D + A', () => {
    const res = diffReviewDetailFiles([
      { relPath: 'new.md', before: null, after: 'same\n' },
      { relPath: 'old-a.md', before: 'same\n', after: null },
      { relPath: 'old-b.md', before: 'same\n', after: null },
    ])
    expect(res.files.map((file) => file.status).sort()).toEqual(['added', 'deleted', 'deleted'])
    expect(res.files.some((file) => file.status === 'renamed')).toBe(false)
  })
})

describe('diffLines：行级 unified diff', () => {
  it('新建文件：全文新增，旧区间是 -0,0', () => {
    const res = diffLines('', lines('a', 'b'))
    expect(res.adds).toBe(2)
    expect(res.dels).toBe(0)
    expect(res.diff).toBe('--- a\n+++ b\n@@ -0,0 +1,2 @@\n+a\n+b\n')
  })

  it('删除行', () => {
    const res = diffLines(lines('a', 'b', 'c'), lines('a', 'c'))
    expect(res.adds).toBe(0)
    expect(res.dels).toBe(1)
    expect(res.diff).toBe('--- a\n+++ b\n@@ -1,3 +1,2 @@\n a\n-b\n c\n')
  })

  it('修改行', () => {
    const res = diffLines(lines('a', 'b', 'c'), lines('a', 'B', 'c'), 3, {
      oldLabel: 'a/巡检.md',
      newLabel: 'b/巡检.md',
    })
    expect(res.adds).toBe(1)
    expect(res.dels).toBe(1)
    expect(res.diff).toContain('--- a/巡检.md')
    expect(res.diff).toContain('+++ b/巡检.md')
    expect(res.diff).toContain('@@ -1,3 +1,3 @@')
    expect(res.diff).toContain('-b')
    expect(res.diff).toContain('+B')
  })

  it('两组改动间隔超过 2*context 时切成多个 hunk', () => {
    const before = Array.from({ length: 20 }, (_, i) => `L${i + 1}`)
    const after = before.slice()
    after[1] = 'L2x'
    after[17] = 'L18x'
    const res = diffLines(lines(...before), lines(...after))
    const headers = hunkHeaders(res.diff)
    expect(headers).toHaveLength(2)
    expect(headers[0]).toBe('@@ -1,5 +1,5 @@')
    expect(headers[1]).toBe('@@ -15,6 +15,6 @@')

    // 间隔 <= 2*context 时并成一个 hunk
    const near = before.slice()
    near[1] = 'L2x'
    near[8] = 'L9x'
    expect(hunkHeaders(diffLines(lines(...before), lines(...near)).diff)).toHaveLength(1)
  })

  it('context 可控：0 时不带上下文行', () => {
    const res = diffLines(lines('a', 'b', 'c'), lines('a', 'B', 'c'), 0)
    expect(res.diff).toBe('--- a\n+++ b\n@@ -2,1 +2,1 @@\n-b\n+B\n')
    expect(diffLines(lines('a', 'b', 'c'), lines('a', 'B', 'c'), 99).diff).toBe(
      '--- a\n+++ b\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n',
    )
  })

  it('完全相同 → 空字符串与 0/0', () => {
    expect(diffLines(lines('a', 'b'), lines('a', 'b'))).toEqual({ diff: '', adds: 0, dels: 0 })
    expect(diffLines('', '')).toEqual({ diff: '', adds: 0, dels: 0 })
  })

  it('CRLF 与 LF 视为同一行（不把整个文件标成差异），真实改动照常输出', () => {
    expect(diffLines('a\r\nb\r\nc\r\n', 'a\nb\nc\n')).toEqual({ diff: '', adds: 0, dels: 0 })
    const res = diffLines(lines('a', 'b', 'c'), 'a\r\nB\r\nc\r\n')
    expect(res.adds).toBe(1)
    expect(res.dels).toBe(1)
    expect(res.diff).toContain('-b')
    expect(res.diff).toContain('+B')
  })

  it('末行缺换行是真实差异，输出 \\ No newline at end of file', () => {
    const res = diffLines('a\nb', 'a\nb\n')
    expect(res.adds).toBe(1)
    expect(res.dels).toBe(1)
    expect(res.diff).toContain('\\ No newline at end of file')
    // 两侧都缺换行 → 内容相同
    expect(diffLines('a\nb', 'a\nb').diff).toBe('')
  })
})

describe('diffReviewFiles：逐文件 + 提示行', () => {
  it('剥过审核字段才给 note；二进制只标记不比较', () => {
    const res = diffReviewFiles([
      {
        relPath: 'a.md',
        before: '---\nname: a\nreviewStatus: approved\n---\n\n旧\n',
        after: '---\nname: a\nreviewStatus: pending\n---\n\n新\n',
      },
      { relPath: 'logo.png', before: null, after: '', binary: true },
    ])
    expect(res.note).toBe(REVIEW_FIELDS_NOTE)
    expect(res.files[0].diff).toContain('+新')
    expect(res.files[0].diff).not.toContain('reviewStatus')
    expect(res.files[1]).toEqual({ relPath: 'logo.png', binary: true, adds: 0, dels: 0, diff: '' })
    expect(hasVisibleDiff(res.files)).toBe(true)
  })

  it('没有审核字段时不产生 note', () => {
    const res = diffReviewFiles([{ relPath: 'a.mjs', before: 'a\n', after: 'b\n' }])
    expect(res.note).toBeUndefined()
    expect(hasVisibleDiff(res.files)).toBe(true)
    expect(hasVisibleDiff(diffReviewFiles([{ relPath: 'a', before: 'x\n', after: 'x\n' }]).files)).toBe(false)
  })
})

describe('reviewEntryDiff：待审快照 vs 线上（HEAD）', () => {
  // 线上 = 托管分支 HEAD：基线文件必须在 initReviewGit 之前写入（成为 HEAD 内容）
  const setup = (seed?: (root: string) => void) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-rdiff-'))
    fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
    seed?.(root)
    initReviewGit(root)
    return root
  }

  it('单文件资产（线上有内容）：只比正文，审核字段剥净', () => {
    const root = setup((r) => {
      fs.writeFileSync(
        path.join(r, '.ocean', 'nodes', '巡检.md'),
        '---\nname: 巡检\ndescription: 定时巡检\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n旧正文\n',
        'utf-8',
      )
    })
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '巡检',
      files: [{
        relPath: '巡检.md',
        content: '---\nname: 巡检\ndescription: 定时巡检\nreviewStatus: pending\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n新正文\n',
      }],
    }).timestamp!

    const res = reviewEntryDiff(root, 'nodes', '巡检', ts)
    expect(res.success).toBe(true)
    expect(res.files).toHaveLength(1)
    expect(res.files[0].relPath).toBe('巡检.md')
    expect(res.files[0].binary).toBe(false)
    expect(res.files[0].adds).toBe(1)
    expect(res.files[0].dels).toBe(1)
    expect(res.files[0].diff).toContain('--- a/巡检.md')
    expect(res.files[0].diff).toContain('@@')
    expect(res.files[0].diff).toContain('-旧正文')
    expect(res.files[0].diff).toContain('+新正文')
    expect(res.files[0].diff).not.toContain('reviewStatus')
    expect(res.files[0].diff).not.toContain('reviewedAt')
    expect(res.note).toContain('已忽略审核字段')
  })

  it('只改审核字段 → 无可见差异，但有提示', () => {
    const root = setup((r) => {
      fs.writeFileSync(
        path.join(r, '.ocean', 'nodes', 'a.md'),
        '---\nname: a\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n正文\n',
        'utf-8',
      )
    })
    const ts = enqueue(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\nreviewStatus: pending\n---\n\n正文\n' }],
    }).timestamp!
    const res = reviewEntryDiff(root, 'nodes', 'a', ts)
    expect(res.success).toBe(true)
    expect(hasVisibleDiff(res.files)).toBe(false)
    expect(res.note).toBe(REVIEW_FIELDS_NOTE)
  })

  it('新建资产（线上没有该文件）按空内容对比：全文新增', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '新建',
      files: [{ relPath: '新建.md', content: '---\nname: 新建\n---\n\n正文\n' }],
    }).timestamp!
    const res = reviewEntryDiff(root, 'nodes', '新建', ts)
    expect(res.success).toBe(true)
    expect(res.files[0].diff).toContain('@@ -0,0 +1,')
    expect(res.files[0].dels).toBe(0)
    expect(res.files[0].adds).toBeGreaterThan(0)
  })

  it('目录型资产多文件：逐文件产出，新增文件全文新增', () => {
    const root = setup((r) => {
      const skill = path.join(r, '.ocean', 'skills', 'demo')
      fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true })
      fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: demo\nreviewStatus: approved\n---\n\n旧\n', 'utf-8')
      fs.writeFileSync(path.join(skill, 'scripts', 'a.mjs'), 'export const a = 1\n', 'utf-8')
    })

    const ts = enqueue(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: demo\nreviewStatus: pending\n---\n\n新\n' },
        { relPath: 'scripts/a.mjs', content: 'export const a = 1\n' },
        { relPath: 'scripts/b.mjs', content: 'export const b = 2\n' },
      ],
    }).timestamp!

    const res = reviewEntryDiff(root, 'skills', 'demo', ts)
    expect(res.success).toBe(true)
    // 队列读取按目录遍历顺序，比较时按路径排序（输出顺序不是契约）
    expect(res.files.map((f) => f.relPath).sort()).toEqual(['SKILL.md', 'scripts/a.mjs', 'scripts/b.mjs'])
    const byPath = new Map(res.files.map((f) => [f.relPath, f]))
    expect(byPath.get('SKILL.md')!.diff).toContain('+新')
    expect(byPath.get('scripts/a.mjs')!.diff).toBe('')
    expect(byPath.get('scripts/b.mjs')!.diff).toContain('+export const b = 2')
  })

  it('二进制快照文件只标记 binary，不产 diff', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'skills',
      name: 'bin',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: bin\n---\n\n正文\n' },
        { relPath: 'assets/logo.png', content: 'not-really-a-png' },
      ],
    }).timestamp!
    const res = reviewEntryDiff(root, 'skills', 'bin', ts)
    expect(res.success).toBe(true)
    const logo = res.files.find((f) => f.relPath === 'assets/logo.png')!
    expect(logo.binary).toBe(true)
    expect(logo.diff).toBe('')
    expect(logo.adds).toBe(0)
  })

  it('条目不存在 → success=false 且带 error', () => {
    const root = setup()
    const res = reviewEntryDiff(root, 'nodes', '不存在', '1733901234567')
    expect(res.success).toBe(false)
    expect(res.error).toContain('待审条目不存在')
    expect(res.files).toEqual([])
  })
})
