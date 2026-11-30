import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { initReviewGit, runGit } from '../review-git'
import { enqueue, readEntry } from '../review-queue'
import { approveEntry, getEntryDetail, listApproved, rejectEntry } from '../review-actions'

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-act-'))
  fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
  initReviewGit(root)
  return root
}

describe('review-actions', () => {
  it('通过：落盘 + 标 approved + 一条提交 + 删快照', () => {
    const root = setup()
    const ts = enqueue(root, { kind: 'nodes', name: '巡检', files: [{ relPath: '巡检.md', content: '---\nname: 巡检\n---\n新正文\n' }] }).timestamp!
    const res = approveEntry(root, 'nodes', '巡检', ts, { message: 'feat(nodes): 新增巡检' })
    expect(res.success).toBe(true)
    const live = path.join(root, '.ocean', 'nodes', '巡检.md')
    expect(fs.readFileSync(live, 'utf-8')).toContain('reviewStatus: approved')
    expect(fs.readFileSync(live, 'utf-8')).toContain('新正文')
    expect(readEntry(root, 'nodes', '巡检', ts)).toBeNull()
    const commits = listApproved(root)
    expect(commits).toHaveLength(1)
    expect(commits[0].message).toContain('新增巡检')
    expect(commits[0].kind).toBe('nodes')
    expect(commits[0].name).toBe('巡检')
  })

  it('拒绝：只改快照，不动线上与 git', () => {
    const root = setup()
    const ts = enqueue(root, { kind: 'nodes', name: '巡检', files: [{ relPath: '巡检.md', content: '---\nname: 巡检\n---\n新正文\n' }] }).timestamp!
    const res = rejectEntry(root, 'nodes', '巡检', ts, '描述不清')
    expect(res.success).toBe(true)
    expect(fs.existsSync(path.join(root, '.ocean', 'nodes', '巡检.md'))).toBe(false)
    const entry = readEntry(root, 'nodes', '巡检', ts)!
    expect(entry.status).toBe('rejected')
    expect(entry.reviewReason).toBe('描述不清')
    expect(runGit(root, ['rev-list', '--count', 'HEAD']).stdout).toContain('1')
  })

  it('拒绝原因为空时报错', () => {
    const root = setup()
    const ts = enqueue(root, { kind: 'nodes', name: 'n', files: [{ relPath: 'n.md', content: '---\nname: n\n---\n' }] }).timestamp!
    expect(rejectEntry(root, 'nodes', 'n', ts, '   ').success).toBe(false)
  })

  it('目录型资产整目录覆盖，instance 不被触碰', () => {
    const root = setup()
    const inst = path.join(root, '.ocean', 'workflows', 'w1', 'instance')
    fs.mkdirSync(inst, { recursive: true })
    fs.writeFileSync(path.join(inst, 'run.json'), '{"k":1}')
    const ts = enqueue(root, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: w1\n---\n' },
        { relPath: 'meta-data/flow.json', content: '{"nodes":[]}' },
      ],
    }).timestamp!
    expect(approveEntry(root, 'workflows', 'w1', ts, { message: 'feat(workflows): w1' }).success).toBe(true)
    expect(fs.readFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'meta-data', 'flow.json'), 'utf-8')).toBe('{"nodes":[]}')
    expect(fs.existsSync(path.join(inst, 'run.json'))).toBe(true)
  })

  it('重复通过与不存在的条目返回幂等错误', () => {
    const root = setup()
    const ts = enqueue(root, { kind: 'nodes', name: 'n', files: [{ relPath: 'n.md', content: '---\nname: n\n---\n' }] }).timestamp!
    // 快照仍在但已被处理（拒绝后不能再通过） → 幂等错误而非异常
    expect(rejectEntry(root, 'nodes', 'n', ts, '不合格').success).toBe(true)
    const handled = approveEntry(root, 'nodes', 'n', ts)
    expect(handled.success).toBe(false)
    expect(handled.error).toContain('已被处理')
    expect(approveEntry(root, 'nodes', '不存在', '1733901234567').error).toContain('不存在')

    const okTs = enqueue(root, { kind: 'nodes', name: 'm', files: [{ relPath: 'm.md', content: '---\nname: m\n---\n' }] }).timestamp!
    expect(approveEntry(root, 'nodes', 'm', okTs).success).toBe(true)
    // 通过后快照已删除 → 再次通过报「不存在」（幂等，不抛栈）
    expect(approveEntry(root, 'nodes', 'm', okTs).error).toContain('不存在')
  })

  it('知识通过时同步 status: validated（保持旧检索语义）', () => {
    const root = setup()
    fs.mkdirSync(path.join(root, '.ocean', 'knowledges'), { recursive: true })
    const ts = enqueue(root, {
      kind: 'knowledges',
      name: 'entities/foo',
      files: [{ relPath: 'entities/foo.md', content: '---\nname: foo\nstatus: pending\n---\n正文\n' }],
    }).timestamp!
    expect(approveEntry(root, 'knowledges', 'entities/foo', ts).success).toBe(true)
    const live = fs.readFileSync(path.join(root, '.ocean', 'knowledges', 'entities', 'foo.md'), 'utf-8')
    expect(live).toContain('status: validated')
    expect(live).toContain('reviewStatus: approved')
  })

  it('知识通过时若存在 INDEX.md 则按已通过内容重算并一起提交', () => {
    const root = setup()
    const dir = path.join(root, '.ocean', 'knowledges')
    fs.mkdirSync(path.join(dir, 'entities'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'INDEX.md'), '---\nname: INDEX\nstatus: validated\n---\n\n旧索引\n')
    fs.writeFileSync(
      path.join(dir, 'entities', 'foo.md'),
      '---\nname: foo\ndomain: entities\nstatus: validated\n---\n\n旧正文\n',
    )
    const ts = enqueue(root, {
      kind: 'knowledges',
      name: 'entities/foo',
      files: [{ relPath: 'entities/foo.md', content: '---\nname: foo\ndomain: entities\nstatus: pending\n---\n\n新正文\n' }],
    }).timestamp!
    expect(approveEntry(root, 'knowledges', 'entities/foo', ts, { message: 'feat(knowledges): foo' }).success).toBe(true)

    const index = fs.readFileSync(path.join(dir, 'INDEX.md'), 'utf-8')
    expect(index).toContain('entities')
    expect(index).toContain('foo.md')
    // INDEX.md 与知识文件在同一条提交里
    const names = require('node:child_process').execFileSync(
      'git', ['-C', path.join(root, '.ocean'), 'show', '--name-only', '--format=', 'HEAD'], { encoding: 'utf-8' },
    ).split('\n').filter(Boolean).sort()
    expect(names).toEqual(['knowledges/INDEX.md', 'knowledges/entities/foo.md'])
  })

  it('没有 INDEX.md 时不会凭空创建', () => {
    const root = setup()
    fs.mkdirSync(path.join(root, '.ocean', 'knowledges'), { recursive: true })
    const ts = enqueue(root, {
      kind: 'knowledges',
      name: 'k',
      files: [{ relPath: 'k.md', content: '---\nname: k\nstatus: pending\n---\n\n正文\n' }],
    }).timestamp!
    expect(approveEntry(root, 'knowledges', 'k', ts).success).toBe(true)
    expect(fs.existsSync(path.join(root, '.ocean', 'knowledges', 'INDEX.md'))).toBe(false)
  })

  it('详情返回快照与线上内容的配对', () => {
    const root = setup()
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', '巡检.md'), '---\nname: 巡检\n---\n旧正文\n')
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '巡检',
      files: [{ relPath: '巡检.md', content: '---\nname: 巡检\n---\n新正文\n' }],
    }).timestamp!
    const detail = getEntryDetail(root, 'nodes', '巡检', ts)
    expect(detail.success).toBe(true)
    expect(detail.files).toHaveLength(1)
    expect(detail.files![0].path).toBe('巡检.md')
    expect(detail.files![0].liveContent).toContain('旧正文')
    expect(detail.files![0].snapshotContent).toContain('新正文')
    // 新建资产没有线上内容
    const newTs = enqueue(root, { kind: 'nodes', name: '新', files: [{ relPath: '新.md', content: '---\nname: 新\n---\n' }] }).timestamp!
    expect(getEntryDetail(root, 'nodes', '新', newTs).files![0].liveContent).toBeNull()
  })
})