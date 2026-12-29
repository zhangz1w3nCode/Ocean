import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { initReviewGit, runGit } from '../review-git'
import { enqueue, readEntry } from '../review-queue'
import { approveEntry, getEntryDetail, listApproved, rejectEntry } from '../review-actions'

function setup(seed?: (root: string) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-act-'))
  fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
  seed?.(root)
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

  it('目录型资产通过后与快照全量一致：线上多出的文件被删除且 commit 里有 D', () => {
    const root = setup()
    const skill = path.join(root, '.ocean', 'skills', 'demo')
    fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: demo\n---\n\n旧正文\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'a.mjs'), 'export const a = 1\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'b.mjs'), 'export const b = 2\n')
    runGit(root, ['add', '-A'])
    runGit(root, ['-c', 'user.name=ocean', '-c', 'user.email=ocean@local', 'commit', '-m', 'baseline'])

    // 快照只有 a.mjs：b.mjs 就是在草稿里删掉的那个文件
    const ts = enqueue(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: demo\n---\n\n新正文\n' },
        { relPath: 'scripts/a.mjs', content: 'export const a = 1\n' },
      ],
    }).timestamp!
    expect(approveEntry(root, 'skills', 'demo', ts, { message: 'feat(skills): demo 删除脚本' }).success).toBe(true)

    expect(fs.existsSync(path.join(skill, 'scripts', 'b.mjs'))).toBe(false)
    expect(fs.readFileSync(path.join(skill, 'scripts', 'a.mjs'), 'utf-8')).toBe('export const a = 1\n')
    const nameStatus = require('node:child_process').execFileSync(
      'git', ['-C', path.join(root, '.ocean'), 'show', '--name-status', '--format=', 'HEAD'], { encoding: 'utf-8' },
    ).split('\n').filter(Boolean).map((line: string) => line.replace('\t', ' ')).sort()
    expect(nameStatus).toContain('D skills/demo/scripts/b.mjs')
    expect(nameStatus).toContain('M skills/demo/SKILL.md')
  })

  it('目录型资产通过时 instance/ 里的运行时文件不被删除', () => {
    const root = setup()
    const wf = path.join(root, '.ocean', 'workflows', 'w1')
    fs.mkdirSync(path.join(wf, 'meta-data'), { recursive: true })
    fs.mkdirSync(path.join(wf, 'instance'), { recursive: true })
    fs.writeFileSync(path.join(wf, 'WORKFLOW.md'), '---\nname: w1\n---\n')
    fs.writeFileSync(path.join(wf, 'meta-data', 'flow.json'), '{"nodes":[]}')
    fs.writeFileSync(path.join(wf, 'instance', 'run.json'), '{"runtime":true}')
    runGit(root, ['add', '-A'])
    runGit(root, ['-c', 'user.name=ocean', '-c', 'user.email=ocean@local', 'commit', '-m', 'baseline'])

    const ts = enqueue(root, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: w1\n---\n\n# v2\n' },
        { relPath: 'meta-data/flow.json', content: '{"nodes":[{"id":"p"}]}' },
      ],
    }).timestamp!
    expect(approveEntry(root, 'workflows', 'w1', ts).success).toBe(true)
    expect(fs.readFileSync(path.join(wf, 'instance', 'run.json'), 'utf-8')).toBe('{"runtime":true}')
    expect(fs.readFileSync(path.join(wf, 'meta-data', 'flow.json'), 'utf-8')).toContain('"p"')
  })

  it('快照包含线上全部文件时不会误删（回归）', () => {
    const root = setup()
    const skill = path.join(root, '.ocean', 'skills', 'demo')
    fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: demo\n---\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'a.mjs'), 'a\n')
    fs.writeFileSync(path.join(skill, 'scripts', 'b.mjs'), 'b\n')
    runGit(root, ['add', '-A'])
    runGit(root, ['-c', 'user.name=ocean', '-c', 'user.email=ocean@local', 'commit', '-m', 'baseline'])

    const ts = enqueue(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: demo\n---\n\n新正文\n' },
        { relPath: 'scripts/a.mjs', content: 'a2\n' },
        { relPath: 'scripts/b.mjs', content: 'b\n' },
      ],
    }).timestamp!
    expect(approveEntry(root, 'skills', 'demo', ts).success).toBe(true)
    expect(fs.existsSync(path.join(skill, 'scripts', 'a.mjs'))).toBe(true)
    expect(fs.existsSync(path.join(skill, 'scripts', 'b.mjs'))).toBe(true)
    expect(fs.readFileSync(path.join(skill, 'scripts', 'a.mjs'), 'utf-8')).toBe('a2\n')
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

  it('知识通过：只写 reviewStatus/reviewedAt，不再写 status', () => {
    const root = setup()
    fs.mkdirSync(path.join(root, '.ocean', 'knowledges'), { recursive: true })
    const ts = enqueue(root, {
      kind: 'knowledges',
      name: 'entities/foo',
      files: [{ relPath: 'entities/foo.md', content: '---\nname: foo\ndomain: entities\n---\n正文\n' }],
    }).timestamp!
    expect(approveEntry(root, 'knowledges', 'entities/foo', ts).success).toBe(true)
    const live = fs.readFileSync(path.join(root, '.ocean', 'knowledges', 'entities', 'foo.md'), 'utf-8')
    expect(live).toContain('reviewStatus: approved')
    expect(live).toContain('reviewedAt:')
    expect(live).not.toMatch(/^status:/m)
    expect(live).toContain('domain: entities')
  })

  it('知识通过时若存在 INDEX.md 则按线上（HEAD）全部知识（不按 status 过滤）重算并一起提交', () => {
    const root = setup((r) => {
      const dir = path.join(r, '.ocean', 'knowledges')
      fs.mkdirSync(path.join(dir, 'entities'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'INDEX.md'), '---\nname: INDEX\n---\n\n旧索引\n')
      fs.writeFileSync(
        path.join(dir, 'entities', 'foo.md'),
        '---\nname: foo\ndomain: entities\nstatus: pending\n---\n\n旧正文\n',
      )
      // 存量知识（从未审核过、无 reviewStatus）也必须进索引
      fs.writeFileSync(
        path.join(dir, 'entities', 'bar.md'),
        '---\nname: bar\ndomain: entities\n---\n\n存量正文\n',
      )
    })
    const dir = path.join(root, '.ocean', 'knowledges')
    const ts = enqueue(root, {
      kind: 'knowledges',
      name: 'entities/foo',
      files: [{ relPath: 'entities/foo.md', content: '---\nname: foo\ndomain: entities\n---\n\n新正文\n' }],
    }).timestamp!
    expect(approveEntry(root, 'knowledges', 'entities/foo', ts, { message: 'feat(knowledges): foo' }).success).toBe(true)

    const index = fs.readFileSync(path.join(dir, 'INDEX.md'), 'utf-8')
    expect(index).toContain('entities')
    expect(index).toContain('foo.md')
    expect(index).toContain('bar.md')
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
      files: [{ relPath: 'k.md', content: '---\nname: k\n---\n\n正文\n' }],
    }).timestamp!
    expect(approveEntry(root, 'knowledges', 'k', ts).success).toBe(true)
    expect(fs.existsSync(path.join(root, '.ocean', 'knowledges', 'INDEX.md'))).toBe(false)
  })

  it('工作流通过：只补 reviewStatus/reviewedAt，WORKFLOW.md 的 id 不丢', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\ntype: workflow\nid: wf-123\nname: w1\n---\n\n# w1\n' },
        { relPath: 'meta-data/flow.json', content: '{"name":"w1","nodes":[],"edges":[]}' },
      ],
    }).timestamp!
    expect(approveEntry(root, 'workflows', 'w1', ts).success).toBe(true)
    const live = fs.readFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'WORKFLOW.md'), 'utf-8')
    expect(live).toContain('id: wf-123')
    expect(live).toContain('reviewStatus: approved')
  })

  it('详情返回快照与线上内容的配对', () => {
    const root = setup((r) => {
      fs.writeFileSync(path.join(r, '.ocean', 'nodes', '巡检.md'), '---\nname: 巡检\n---\n旧正文\n')
    })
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

  it('桌面详情可包含快照外删除文件（HEAD 旧内容）与二进制节点；默认口径保持旧行为', () => {
    const root = setup((r) => {
      const skill = path.join(r, '.ocean', 'skills', 'demo')
      fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true })
      fs.mkdirSync(path.join(skill, 'assets'), { recursive: true })
      fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: demo\n---\n\n旧正文\n')
      fs.writeFileSync(path.join(skill, 'scripts', 'old.md'), '旧指南第一行\n旧指南第二行\n')
      fs.writeFileSync(path.join(skill, 'assets', 'logo.bin'), Buffer.from([0, 1, 2, 3]))
    })
    const ts = enqueue(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: demo\n---\n\n新正文\n' },
        { relPath: 'scripts/new.md', content: '# 新增\n' },
      ],
    }).timestamp!

    const oldDefault = getEntryDetail(root, 'skills', 'demo', ts)
    expect(oldDefault.files!.map((file) => file.path).sort()).toEqual(['SKILL.md', 'scripts/new.md'])

    const detail = getEntryDetail(root, 'skills', 'demo', ts, { includeNonSnapshotFiles: true })
    const deleted = detail.files!.find((file) => file.path === 'scripts/old.md')
    expect(deleted).toMatchObject({ status: 'deleted', adds: 0, liveContent: '旧指南第一行\n旧指南第二行\n' })
    expect(deleted!.dels).toBeGreaterThan(0)
    const binary = detail.files!.find((file) => file.path === 'assets/logo.bin')
    expect(binary).toMatchObject({ binary: true, liveContent: null, adds: 0, dels: 0 })
    expect(detail.binaryFiles).toContain('assets/logo.bin')
    expect(detail.deletedFiles).toContain('scripts/old.md')
  })
})
