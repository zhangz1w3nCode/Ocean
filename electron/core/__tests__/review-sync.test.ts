import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as child_process from 'node:child_process'
import { headAssetFiles, initReviewGit, managedStateDetail, runGit } from '../review-git'
import { enqueue, listQueue, readEntry } from '../review-queue'
import { applyAssetSync, planAssetSync } from '../review-sync'

/**
 * 一键同步资产（ocean item #17）：把 `.ocean/` 下已有资产采纳为「已通过」并一次性提交。
 *
 * 守的边界：
 * - plan 纯读（不写任何文件、不产生提交），apply 才写盘 + 一条总提交；
 * - 字段集与 approve 同源（approvedContent），已 approved 且有 reviewedAt 的文件不动（幂等）；
 * - 排除项（instance 段 / .git 目录 / .DS_Store / .review.json / 快照域外）不写、不 stage、不删除；
 * - 二进制 / 非 UTF-8 不补审核标记但**原样入库**（内容字节不变），否则工作区永远不干净、入队永远被拦；
 * - 不动 reviewQueue：只统计受影响的过期待审条数，条目字节原样；
 * - 未托管 / 仓库不可用 / 嵌套旧 .git 直接报错。
 */

const tmpRoots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-sync-'))
  tmpRoots.push(root)
  return root
}

afterEach(() => {
  for (const root of tmpRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const oceanPath = (root: string, rel: string): string => path.join(root, '.ocean', ...rel.split('/'))

const writeAsset = (root: string, rel: string, content: string): void => {
  const abs = oceanPath(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

const readAsset = (root: string, rel: string): string => fs.readFileSync(oceanPath(root, rel), 'utf-8')

const gitOut = (root: string, args: string[]): string => {
  const res = child_process.spawnSync('git', ['-C', path.join(root, '.ocean'), ...args], { encoding: 'utf-8' })
  return String(res.stdout || '').trim()
}

const statusShort = (root: string): string =>
  gitOut(root, ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'])

const headHash = (root: string): string => gitOut(root, ['rev-parse', 'HEAD'])

const commitCount = (root: string): number =>
  Number(gitOut(root, ['rev-list', '--count', 'HEAD']) || '0')

// 目录快照（相对路径 → 内容）：用于证明「队列条目原样」
const snapshotDir = (dir: string): string => {
  const out: string[] = []
  const walk = (current: string): void => {
    for (const item of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, item.name)
      if (item.isDirectory()) walk(full)
      else out.push(`${path.relative(dir, full)}:${fs.readFileSync(full, 'utf-8')}`)
    }
  }
  walk(dir)
  return out.join('\n')
}

// 基线资产：已 approved 且有 reviewedAt（同步不该再动它）
const BASELINE_NODE = '---\nname: a\ntype: business\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\nv1\n'

const managedRoot = (): string => {
  const root = tmpRoot()
  writeAsset(root, 'nodes/a.md', BASELINE_NODE)
  expect(initReviewGit(root).success).toBe(true)
  return root
}

describe('planAssetSync / applyAssetSync：基础采纳', () => {
  it('未跟踪 + 已改动 + 缺审核标记的文件一次性采纳为已通过，工作区回到干净', () => {
    const root = managedRoot()
    // 已跟踪但有未提交改动（且审核标记被抹掉）
    writeAsset(root, 'nodes/a.md', '---\nname: a\ntype: business\n---\n\nv2 手工改过\n')
    // 未跟踪新文件（无 frontmatter 的 md）
    writeAsset(root, 'nodes/nofm.md', '# 没有 frontmatter\n正文\n')
    // 未跟踪的目录型资产（技能）
    writeAsset(root, 'skills/demo/SKILL.md', '---\nname: demo\ndescription: d\n---\n\n技能正文\n')

    const plan = planAssetSync(root)
    expect(plan.success).toBe(true)
    expect(plan.hasChanges).toBe(true)
    expect(plan.counts.nodes).toMatchObject({ total: 2, untracked: 1, modified: 1, normalize: 2, unchanged: 0 })
    expect(plan.counts.skills).toMatchObject({ total: 1, untracked: 1, modified: 0, normalize: 1, unchanged: 0 })
    expect(plan.untrackedFiles).toEqual(['nodes/nofm.md', 'skills/demo/SKILL.md'])
    expect(plan.modifiedFiles).toEqual(['nodes/a.md'])
    expect(plan.normalizeFiles.map((f) => f.path)).toEqual(['nodes/a.md', 'nodes/nofm.md', 'skills/demo/SKILL.md'])
    for (const item of plan.normalizeFiles) {
      expect(item.fields).toEqual(['reviewStatus', 'reviewedAt'])
    }
    expect(plan.normalizeFiles.find((f) => f.path === 'skills/demo/SKILL.md')).toMatchObject({
      kind: 'skills',
      name: 'demo',
    })
    expect(plan.stalePending).toBe(0)
    expect(plan.skipped).toEqual([])

    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.commitHash).toMatch(/^[0-9a-f]{7,}$/)
    expect(res.commitMessage).toMatch(/^chore\(review\): 同步 3 个资产/)
    // 按类型列明细
    expect(res.commitMessage).toContain('- nodes（新增 1、修改 1、规范化 2）')
    expect(res.commitMessage).toContain('- skills（新增 1、修改 0、规范化 1）')
    expect(res.normalizedFiles).toEqual(['nodes/a.md', 'nodes/nofm.md', 'skills/demo/SKILL.md'])
    expect(res.addedFiles).toEqual(['nodes/nofm.md', 'skills/demo/SKILL.md'])
    expect(res.modifiedFiles).toEqual(['nodes/a.md'])
    expect(res.counts.nodes.normalize).toBe(2)

    // 工作区干净 + 一条总提交
    expect(statusShort(root)).toBe('')
    expect(commitCount(root)).toBe(2)
    expect(gitOut(root, ['log', '-1', '--format=%s'])).toBe('chore(review): 同步 3 个资产')
    expect(headHash(root)).toBe(gitOut(root, ['rev-parse', 'HEAD']))

    // 写入结果：与 approve 同一份字段集（approvedContent），正文原样
    const nofm = readAsset(root, 'nodes/nofm.md')
    expect(nofm.startsWith('---\nreviewStatus: approved\nreviewedAt: ')).toBe(true)
    expect(nofm).toContain('---\n\n# 没有 frontmatter\n正文\n')
    const aContent = readAsset(root, 'nodes/a.md')
    expect(aContent).toContain('reviewStatus: approved')
    expect(aContent).toContain('reviewedAt: ')
    expect(aContent).toContain('v2 手工改过')
    const skill = readAsset(root, 'skills/demo/SKILL.md')
    expect(skill).toContain('reviewStatus: approved')
    expect(skill).toContain('description: d')
    expect(skill).toContain('技能正文')
  })

  it('plan 纯读：不改任何文件、不产生提交', () => {
    const root = managedRoot()
    writeAsset(root, 'nodes/nofm.md', '# 无 frontmatter\n')
    const before = {
      head: headHash(root),
      commits: commitCount(root),
      status: statusShort(root),
      nofm: readAsset(root, 'nodes/nofm.md'),
      a: readAsset(root, 'nodes/a.md'),
    }
    const plan = planAssetSync(root)
    expect(plan.success).toBe(true)
    expect(plan.hasChanges).toBe(true)
    expect(headHash(root)).toBe(before.head)
    expect(commitCount(root)).toBe(before.commits)
    expect(statusShort(root)).toBe(before.status)
    expect(readAsset(root, 'nodes/nofm.md')).toBe(before.nofm)
    expect(readAsset(root, 'nodes/a.md')).toBe(before.a)
  })

  it('幂等：第二次执行已被首次同步门禁拦下（changed=false、alreadySynced=true），不再产生提交', () => {
    const root = managedRoot()
    writeAsset(root, 'nodes/nofm.md', '# 无 frontmatter\n')
    const first = applyAssetSync(root)
    expect(first.changed).toBe(true)
    expect(first.syncState).toBe('first')
    const headAfterFirst = headHash(root)

    const second = applyAssetSync(root)
    expect(second.success).toBe(true)
    expect(second.changed).toBe(false)
    expect(second.alreadySynced).toBe(true)
    expect(second.syncState).toBe('synced')
    expect(second.normalizedFiles).toEqual([])
    expect(second.addedFiles).toEqual([])
    expect(second.commitHash).toBeUndefined()
    expect(headHash(root)).toBe(headAfterFirst)
    expect(commitCount(root)).toBe(2)

    // plan 也认为无事可做（只读，带门禁状态）
    const plan = planAssetSync(root)
    expect(plan.syncState).toBe('synced')
    expect(plan.hasChanges).toBe(false)
    expect(plan.normalizeFiles).toEqual([])
    expect(plan.counts.nodes.unchanged).toBe(2)
  })

  it('已是 approved 且有 reviewedAt 的文件一个字节都不动', () => {
    const root = managedRoot()
    const before = readAsset(root, 'nodes/a.md')
    const plan = planAssetSync(root)
    expect(plan.hasChanges).toBe(false)
    expect(plan.normalizeFiles).toEqual([])
    expect(readAsset(root, 'nodes/a.md')).toBe(before)
  })

  it('无改动时 apply 返回 changed=false 且不提交', () => {
    const root = managedRoot()
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(false)
    expect(res.commitHash).toBeUndefined()
    expect(commitCount(root)).toBe(1)
  })

  it('未知 frontmatter 字段、注释与正文原样保留', () => {
    const root = managedRoot()
    const raw = [
      '---',
      'name: keep',
      'type: business',
      '# 用户注释',
      'customField: "保留我"',
      'tags: [x, y]',
      'nested:',
      '  a: 1',
      '  b: 2',
      '---',
      '',
      '正文第一行',
      '',
      '正文第二行',
      '',
    ].join('\n')
    writeAsset(root, 'nodes/keep.md', raw)
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    const after = readAsset(root, 'nodes/keep.md')
    expect(after).toContain('# 用户注释')
    expect(after).toContain('customField: "保留我"')
    expect(after).toContain('tags: [x, y]')
    expect(after).toContain('nested:\n  a: 1\n  b: 2')
    expect(after).toContain('reviewStatus: approved')
    expect(after.match(/reviewStatus:/g)).toHaveLength(1)
    expect(after).toContain('正文第一行\n\n正文第二行')
    // 原 frontmatter 的字段顺序保持，新字段追加在末尾
    expect(after.indexOf('name: keep')).toBeLessThan(after.indexOf('reviewStatus: approved'))
  })

  it('只改了一个字段时也补齐两个字段（与 approve 的字段集一致）', () => {
    const root = managedRoot()
    writeAsset(
      root,
      'resources/r.md',
      '---\nname: r\ntype: rule\nreviewStatus: pending\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\n正文\n',
    )
    const plan = planAssetSync(root)
    const item = plan.normalizeFiles.find((f) => f.path === 'resources/r.md')
    expect(item?.fields).toEqual(['reviewStatus'])
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    const after = readAsset(root, 'resources/r.md')
    expect(after).toContain('reviewStatus: approved')
    expect(after.match(/reviewedAt:/g)).toHaveLength(1)
  })

  it('只有 reviewedAt 缺失时补 reviewedAt', () => {
    const root = managedRoot()
    writeAsset(root, 'agents/bot.md', '---\nname: bot\nreviewStatus: approved\n---\n\n正文\n')
    const plan = planAssetSync(root)
    expect(plan.normalizeFiles.find((f) => f.path === 'agents/bot.md')?.fields).toEqual(['reviewedAt'])
  })

  it('目录型资产的主文件约定：skills/<n>/SKILL.md、workflows/<n>/WORKFLOW.md 才会被规范化', () => {
    const root = managedRoot()
    writeAsset(root, 'skills/demo/SKILL.md', '---\nname: demo\n---\n\n技能\n')
    writeAsset(root, 'skills/demo/scripts/helper.mjs', 'console.log(1)\n')
    writeAsset(root, 'workflows/w1/WORKFLOW.md', '---\nname: w1\n---\n\n流程\n')
    writeAsset(root, 'workflows/w1/meta-data/flow.json', '{"nodes":[],"edges":[]}\n')
    const plan = planAssetSync(root)
    expect(plan.normalizeFiles.map((f) => f.path)).toEqual(['skills/demo/SKILL.md', 'workflows/w1/WORKFLOW.md'])
    expect(plan.counts.skills).toMatchObject({ total: 2, untracked: 2, normalize: 1 })
    expect(plan.counts.workflows).toMatchObject({ total: 2, untracked: 2, normalize: 1 })
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.addedFiles).toContain('skills/demo/scripts/helper.mjs')
    // 非主文件不写字段
    expect(readAsset(root, 'skills/demo/scripts/helper.mjs')).toBe('console.log(1)\n')
  })

  it('符号链接只原样入库，不向链接目标写审核字段', () => {
    const root = managedRoot()
    const outside = path.join(root, 'outside.md')
    fs.writeFileSync(outside, '---\nname: linked\n---\n\n链墅外部的文件\n', 'utf-8')
    fs.symlinkSync(outside, oceanPath(root, 'nodes/linked.md'))
    const plan = planAssetSync(root)
    expect(plan.untrackedFiles).toEqual(['nodes/linked.md'])
    expect(plan.normalizeFiles).toEqual([])
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.normalizedFiles).toEqual([])
    // 链接目标一个字节都没被动
    expect(fs.readFileSync(outside, 'utf-8')).toBe('---\nname: linked\n---\n\n链墅外部的文件\n')
    // 符号链接本身入了库（git 存链接）
    expect(gitOut(root, ['ls-files', '--', 'nodes/linked.md'])).toBe('nodes/linked.md')
  })

  it('已跟踪但已从磁盘删除的文件：删除随首次同步一起提交（不删任何磁盘上的文件）', () => {
    const root = tmpRoot()
    writeAsset(root, 'nodes/a.md', BASELINE_NODE)
    writeAsset(root, 'nodes/gone.md', '---\nname: gone\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\nx\n')
    expect(initReviewGit(root).success).toBe(true)
    fs.rmSync(oceanPath(root, 'nodes/gone.md'))
    const plan = planAssetSync(root)
    expect(plan.syncState).toBe('first')
    expect(plan.modifiedFiles).toContain('nodes/gone.md')
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    expect(statusShort(root)).toBe('')
    expect(gitOut(root, ['ls-files', '--', 'nodes/gone.md'])).toBe('')
  })
})

describe('排除项：不写、不 stage、不删除，只计入 skipped', () => {
  it('instance 段 / .DS_Store / .review.json / 域外 原样保留且不进提交', () => {
    const root = managedRoot()
    writeAsset(root, 'skills/demo/SKILL.md', '---\nname: demo\n---\n\n技能\n')
    // instance 段（skills/<n>/**/instance/** 也在排除范围内）
    writeAsset(root, 'skills/demo/instance/state.json', '{"runtime":true}\n')
    writeAsset(root, 'skills/demo/sub/instance/deep.txt', 'runtime\n')
    // 队列元数据与 .DS_Store
    writeAsset(root, 'skills/demo/.review.json', '{"reviewStatus":"pending"}\n')
    writeAsset(root, 'skills/demo/.DS_Store', 'dsstore\n')
    // 域外文件：不在六类目录内，同步绝不该碰
    writeAsset(root, 'tasks/t1.md', '# task\n')
    fs.writeFileSync(path.join(root, '.ocean', 'notes.txt'), '域外\n', 'utf-8')

    const instanceBefore = readAsset(root, 'skills/demo/instance/state.json')

    const plan = planAssetSync(root)
    expect(plan.success).toBe(true)
    expect(plan.skipped.map((s) => `${s.path}:${s.reason}`).sort()).toEqual([
      'skills/demo/.DS_Store:ds-store',
      'skills/demo/.review.json:review-meta',
      'skills/demo/instance/state.json:instance',
      'skills/demo/sub/instance/deep.txt:instance',
    ])
    expect(plan.skippedCounts).toMatchObject({
      instance: 2,
      'git-dir': 0,
      'ds-store': 1,
      'review-meta': 1,
      'outside-snapshot': 0,
    })
    // 域外文件不在 skipped 里（它根本不属六类资产目录），也不会被同步
    expect(plan.skipped.some((s) => s.path.startsWith('tasks/'))).toBe(false)
    // 被排除项不进任何计数与规范化清单
    expect(plan.counts.skills).toMatchObject({ total: 1, untracked: 1, modified: 0, normalize: 1 })
    expect(plan.normalizeFiles.map((f) => f.path)).toEqual(['skills/demo/SKILL.md'])

    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    expect(commitCount(root)).toBe(2)
    // 被排除的文件磁盘上原样，且没进提交
    expect(readAsset(root, 'skills/demo/instance/state.json')).toBe(instanceBefore)
    expect(readAsset(root, 'skills/demo/.review.json')).toBe('{"reviewStatus":"pending"}\n')
    expect(fs.existsSync(oceanPath(root, 'skills/demo/.DS_Store'))).toBe(true)
    expect(gitOut(root, ['ls-files', '--', 'skills/demo'])).toBe('skills/demo/SKILL.md')
    expect(gitOut(root, ['ls-files', '--', 'tasks'])).toBe('')
    // 被排除项依旧未跟踪（不删、不 stage）
    const dirty = statusShort(root)
    expect(dirty).toContain('skills/demo/instance/state.json')
    expect(dirty).toContain('skills/demo/.review.json')
  })

  it('被排除的目录不因同步被写入审核标记', () => {
    const root = managedRoot()
    writeAsset(root, 'skills/demo/SKILL.md', '---\nname: demo\n---\n\n技能\n')
    fs.mkdirSync(oceanPath(root, 'skills/demo/instance'), { recursive: true })
    writeAsset(root, 'skills/demo/instance/notes.md', '---\nname: notes\n---\n\nruntime\n')
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    // 只有 SKILL.md 被规范化并入库
    expect(res.normalizedFiles).toEqual(['skills/demo/SKILL.md'])
    expect(readAsset(root, 'skills/demo/instance/notes.md')).toBe('---\nname: notes\n---\n\nruntime\n')
    expect(gitOut(root, ['ls-files', '--', 'skills/demo/instance'])).toBe('')
    expect(gitOut(root, ['ls-files', '--', 'skills/demo'])).toBe('skills/demo/SKILL.md')
  })
})

describe('二进制 / 非 UTF-8：不补审核标记，但必须原样入库', () => {
  it('混合沙盒（二进制 + 非 UTF-8 md + 文本新增 + 已跟踪改动）：apply 后工作区干净、字节未改、后续可入队', () => {
    const root = managedRoot()
    // 已跟踪改动
    writeAsset(root, 'nodes/a.md', '---\nname: a\ntype: business\n---\n\n手工覆盖\n')
    // 文本新增（要被规范化）
    writeAsset(root, 'nodes/nofm.md', '# 无 frontmatter\n')
    // 二进制（png 字节）与扩展名是 .md 但内容不是合法 UTF-8（GBK 字节）
    fs.mkdirSync(oceanPath(root, 'skills/demo'), { recursive: true })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe])
    const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0xff, 0x00, 0x01])
    fs.writeFileSync(oceanPath(root, 'skills/demo/logo.png'), png)
    fs.writeFileSync(oceanPath(root, 'skills/demo/legacy.md'), gbk)
    writeAsset(root, 'skills/demo/SKILL.md', '---\nname: demo\ndescription: d\n---\n\n技能\n')

    const plan = planAssetSync(root)
    expect(plan.success).toBe(true)
    expect(plan.skipped).toEqual([])
    // 非文本单独报出，不进规范化清单
    expect(plan.binaryFiles).toEqual(['skills/demo/legacy.md', 'skills/demo/logo.png'])
    expect(plan.normalizeFiles.map((f) => f.path)).toEqual(['nodes/a.md', 'nodes/nofm.md', 'skills/demo/SKILL.md'])
    // 非文本计入 total/untracked，normalize 不计
    expect(plan.counts.skills).toMatchObject({ total: 3, untracked: 3, modified: 0, normalize: 1 })
    expect(plan.counts.nodes).toMatchObject({ total: 2, untracked: 1, modified: 1, normalize: 2 })
    expect(plan.hasChanges).toBe(true)

    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.normalizedFiles).toEqual(['nodes/a.md', 'nodes/nofm.md', 'skills/demo/SKILL.md'])
    expect(res.addedFiles).toEqual(['nodes/nofm.md', 'skills/demo/legacy.md', 'skills/demo/logo.png', 'skills/demo/SKILL.md'])
    expect(res.binaryFiles).toEqual(['skills/demo/legacy.md', 'skills/demo/logo.png'])

    // 非文本字节一字未改（没被写审核字段、没被当成文本重编码）
    expect(fs.readFileSync(oceanPath(root, 'skills/demo/logo.png')).equals(png)).toBe(true)
    expect(fs.readFileSync(oceanPath(root, 'skills/demo/legacy.md')).equals(gbk)).toBe(true)
    // 非文本也在库里
    expect(gitOut(root, ['ls-files', '--', 'skills/demo']).split('\n').sort()).toEqual([
      'skills/demo/SKILL.md',
      'skills/demo/legacy.md',
      'skills/demo/logo.png',
    ])
    // 验收点：git status 干净（不再有 ??），HEAD 树里已包含全部入库文件（含二进制/非 UTF-8）
    expect(statusShort(root)).toBe('')
    expect(headAssetFiles(root, 'skills', 'demo')).toEqual(['SKILL.md', 'legacy.md', 'logo.png'])
    // 幂等：第二次无需同步
    const again = applyAssetSync(root)
    expect(again.changed).toBe(false)
    expect(again.binaryFiles).toEqual(['skills/demo/legacy.md', 'skills/demo/logo.png'])
  })

  it('已跟踪的二进制文件被改动：内容原样入库（不规范化），仍反在工作区清洁', () => {
    const root = tmpRoot()
    writeAsset(root, 'nodes/a.md', BASELINE_NODE)
    fs.mkdirSync(oceanPath(root, 'skills/demo'), { recursive: true })
    fs.writeFileSync(oceanPath(root, 'skills/demo/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    expect(initReviewGit(root).success).toBe(true)
    // 修改已跟踪二进制文件的字节（此时仍是首次同步）
    const png2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff])
    fs.writeFileSync(oceanPath(root, 'skills/demo/logo.png'), png2)
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.modifiedFiles).toContain('skills/demo/logo.png')
    expect(res.normalizedFiles).toEqual([])
    expect(res.binaryFiles).toEqual(['skills/demo/logo.png'])
    expect(fs.readFileSync(oceanPath(root, 'skills/demo/logo.png')).equals(png2)).toBe(true)
    expect(statusShort(root)).toBe('')
  })
})

describe('审核队列：只统计受影响的过期待审条数，不删不改', () => {
  it('stalePending 在 plan 里预告、apply 后队列条目字节原样且列表官方标 stale', () => {
    const root = managedRoot()
    // 入队一条待审（基于基线 nodes/a.md）
    const queued = enqueue(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\n待审内容\n' }],
    })
    expect(queued.queued).toBe(true)
    const ts = queued.timestamp!
    const entryDir = oceanPath(root, `reviewQueue/nodes/a/${ts}`)
    const entryBefore = snapshotDir(entryDir)
    expect(listQueue(root, 'pending')[0].stale).toBe(false)

    // 线上 nodes/a.md 被手工改动（未提交）→ 同步会推进该资产的基线
    writeAsset(root, 'nodes/a.md', '---\nname: a\ntype: business\n---\n\n手工覆盖\n')

    const plan = planAssetSync(root)
    expect(plan.stalePending).toBe(1)

    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.stalePending).toBe(1)

    // 队列条目原样：文件清单与内容逐字节一致、仍是 pending
    expect(snapshotDir(entryDir)).toBe(entryBefore)
    const entry = readEntry(root, 'nodes', 'a', ts)!
    expect(entry.status).toBe('pending')

    // 官方列表现在标 stale（与 approve 的拦截同一判定）
    const pending = listQueue(root, 'pending')
    expect(pending).toHaveLength(1)
    expect(pending[0].stale).toBe(true)
  })

  it('不动其它资产与已 stale 的条目：stalePending 只数受影响的', () => {
    const root = managedRoot()
    writeAsset(root, 'nodes/b.md', '---\nname: b\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\nb\n')
    expect(applyAssetSync(root).changed).toBe(true)
    // 两条待审：a、b 各一
    expect(enqueue(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: 'v2 a\n' }] }).queued).toBe(true)
    expect(enqueue(root, { kind: 'nodes', name: 'b', files: [{ relPath: 'b.md', content: 'v2 b\n' }] }).queued).toBe(true)
    // 只改 a 的线上文件
    writeAsset(root, 'nodes/a.md', '---\nname: a\ntype: business\n---\n\nv3 a\n')
    const plan = planAssetSync(root)
    expect(plan.stalePending).toBe(1)
  })

  it('没有待审条目时 stalePending 为 0', () => {
    const root = managedRoot()
    writeAsset(root, 'nodes/x.md', '# x\n')
    expect(planAssetSync(root).stalePending).toBe(0)
    expect(applyAssetSync(root).stalePending).toBe(0)
  })
})

describe('入口检查：未托管 / 仓库不可用 / 嵌套旧 .git', () => {
  it('未托管：plan 与 apply 都返回 error，且不创建任何文件', () => {
    const root = tmpRoot()
    writeAsset(root, 'nodes/a.md', '# 无 frontmatter\n')
    const plan = planAssetSync(root)
    expect(plan.success).toBe(false)
    expect(plan.error).toContain('尚未开启资产托管')
    expect(plan.hasChanges).toBe(false)
    const res = applyAssetSync(root)
    expect(res.success).toBe(false)
    expect(res.error).toContain('尚未开启资产托管')
    expect(res.changed).toBe(false)
    // 未托管时绝不写盘
    expect(readAsset(root, 'nodes/a.md')).toBe('# 无 frontmatter\n')
    expect(fs.existsSync(path.join(root, '.ocean', '.git'))).toBe(false)
  })

  it('仓库存在但损坏：返回仓库不可用的原始错误，不当「未托管」处理', () => {
    const root = tmpRoot()
    writeAsset(root, 'nodes/a.md', '# x\n')
    // 有 .ocean/.git 但不是有效仓库（空目录）
    fs.mkdirSync(path.join(root, '.ocean', '.git'), { recursive: true })
    expect(managedStateDetail(root).state).toBe('error')
    const plan = planAssetSync(root)
    expect(plan.success).toBe(false)
    expect(plan.error).toContain('资产托管仓库不可用')
    const res = applyAssetSync(root)
    expect(res.success).toBe(false)
    expect(res.error).toContain('资产托管仓库不可用')
  })

  it('资产目录内有嵌套 .git：返回错误并指出路径', () => {
    const root = managedRoot()
    fs.mkdirSync(oceanPath(root, 'skills/vendor/.git'), { recursive: true })
    const plan = planAssetSync(root)
    expect(plan.success).toBe(false)
    expect(plan.error).toContain('.ocean/skills/vendor/.git')
    const res = applyAssetSync(root)
    expect(res.success).toBe(false)
    expect(res.error).toContain('检测到资产目录内的旧 git 仓库')
  })
})

describe('提交信息与不越界', () => {
  it('提交信息：标题为 chore(review): 同步 N 个资产，body 按类型列明细', () => {
    const root = managedRoot()
    writeAsset(root, 'nodes/n1.md', '# n1\n')
    writeAsset(root, 'nodes/n2.md', '# n2\n')
    writeAsset(root, 'knowledges/k1.md', '---\nname: k1\n---\n\n知识\n')
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    const message = res.commitMessage || ''
    // 事件涉及的资产：nodes/n1、nodes/n2、knowledges/k1（基线 nodes/a 未动）
    expect(message.split('\n')[0]).toBe('chore(review): 同步 3 个资产')
    expect(message).toContain('- nodes（新增 2、修改 0、规范化 2）')
    expect(message).toContain('- knowledges（新增 1、修改 0、规范化 1）')
    expect(message).toContain('nodes/n1.md')
  })

  it('不碰 .gitignore、review-git.json 与队列目录', () => {
    const root = managedRoot()
    const gitignoreBefore = readAsset(root, '.gitignore')
    const configBefore = readAsset(root, 'review-git.json')
    writeAsset(root, 'nodes/n1.md', '# n1\n')
    expect(enqueue(root, { kind: 'nodes', name: 'n1', files: [{ relPath: 'n1.md', content: 'v2\n' }] }).queued).toBe(true)
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(readAsset(root, '.gitignore')).toBe(gitignoreBefore)
    expect(readAsset(root, 'review-git.json')).toBe(configBefore)
    expect(gitOut(root, ['status', '--porcelain', '--', 'reviewQueue'])).toBe('')
    expect(gitOut(root, ['ls-files', '--', 'reviewQueue'])).toBe('')
  })
})
