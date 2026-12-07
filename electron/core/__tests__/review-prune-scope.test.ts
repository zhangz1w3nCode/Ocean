import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { initReviewGit, runGit } from '../review-git'
import { approveEntry, getEntryDetail, reviewEntryDiff } from '../review-actions'
import { enqueue, readEntry } from '../review-queue'
import { isSnapshotRelPath } from '../review-paths'
import { saveAsset } from '../asset-write'

/**
 * 通过（approve）时 prune 的**快照域**口径（P1-T5-1 / P1-T3-1）。
 *
 * 核心约束：凡是 enqueue 不会写进快照的路径（`isSnapshotRelPath` 为 false），prune 一律不得删除。
 * 历史缺陷：这条规则有两个实现——enqueue 拒绝任何含 `instance` 段的路径，prune 只豁免
 * `workflows/<name>/instance/` 顶层，于是 `skills/<name>/…/instance/…` 下的已跟踪文件
 * 永远进不了快照、每次通过都被当成「作者删掉了」物理删除，且不进 skippedPruneFiles（零提示）。
 *
 * 另一半是可见性：真会被删的已跟踪文件（快照域内、不在快照里）必须能在通过之前从详情里看到，
 * 通过之后从结果里看到（`deletedFiles`），不能静默。
 */

const tmpRoots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-prune-scope-'))
  tmpRoots.push(root)
  return root
}

const live = (root: string, ...segments: string[]): string => path.join(root, '.ocean', ...segments)

const write = (root: string, segments: string[], content: string): void => {
  const target = live(root, ...segments)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf-8')
}

const read = (root: string, ...segments: string[]): string =>
  fs.readFileSync(live(root, ...segments), 'utf-8')

// 托管仓库里手工提交一次（模拟用户自己 git add + commit 的带外改动）
const commitAll = (root: string, message: string): void => {
  expect(runGit(root, ['add', '-A']).status).toBe(0)
  const res = runGit(root, [
    '-c', 'user.name=ocean', '-c', 'user.email=ocean@local', 'commit', '-m', message,
  ])
  expect(res.status, `${res.stderr}${res.stdout}`).toBe(0)
}

// 最新一次提交的 name-status（`M skills/sk/SKILL.md` 这种）
const headNameStatus = (root: string): string[] =>
  String(runGit(root, ['-c', 'core.quotepath=false', 'show', '--name-status', '--format=', 'HEAD']).stdout || '')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace('\t', ' '))
    .sort()

afterEach(() => {
  for (const root of tmpRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('P1-T5-1：skills 里名为 instance 的子目录（已跟踪）必须活过 approve', () => {
  it('scripts/instance/x.md 在通过后仍在磁盘上，既有内容不变，提交里没有 D', () => {
    const root = tmpRoot()
    write(root, ['skills', 'sk', 'SKILL.md'], '---\nname: sk\ndescription: d\n---\n\n正文 v1\n')
    write(root, ['skills', 'sk', 'scripts', 'keep.md'], '保留\n')
    write(root, ['skills', 'sk', 'scripts', 'instance', 'x.md'], 'nested instance data\n')
    expect(initReviewGit(root).success).toBe(true)
    // 前置：三个文件都已跟踪（instance 只有在 workflows 下才被 gitignore）
    expect(String(runGit(root, ['ls-files']).stdout)).toContain('skills/sk/scripts/instance/x.md')

    const saved = saveAsset(root, {
      kind: 'skills',
      name: 'sk',
      files: [{ relPath: 'SKILL.md', content: '---\nname: sk\ndescription: d\n---\n\n正文 v2\n' }],
      source: 'update',
    })
    expect(saved.success).toBe(true)
    expect(saved.queued).toBe(true)

    // enqueue 仍然不把 instance 段写进快照（预存语义不变）：这正是 prune 必须豁免它的理由
    const entry = readEntry(root, 'skills', 'sk', saved.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort()).toEqual(['SKILL.md', 'scripts/keep.md'])
    // 入队不变量：快照内的每条路径都必须过唯一的快照域谓词
    for (const file of entry.files) expect(isSnapshotRelPath(file.relPath)).toBe(true)
    expect(isSnapshotRelPath('scripts/instance/x.md')).toBe(false)

    // 通过之前：详情明确「不会被删」（列在保留里，不进 deletedFiles）
    const detail = getEntryDetail(root, 'skills', 'sk', saved.timestamp!)
    expect(detail.deletedFiles).toBeUndefined()
    expect(detail.skippedPruneFiles).toEqual(['scripts/instance/x.md'])
    // diff 视图同样不报「会删除」
    expect(reviewEntryDiff(root, 'skills', 'sk', saved.timestamp!).deletedFiles).toBeUndefined()

    const approved = approveEntry(root, 'skills', 'sk', saved.timestamp!)
    expect(approved.success).toBe(true)
    expect(approved.deletedFiles).toBeUndefined()
    expect(approved.skippedPruneFiles).toEqual(['scripts/instance/x.md'])

    // 文件还在，内容一个字节都没变
    expect(fs.existsSync(live(root, 'skills', 'sk', 'scripts', 'instance', 'x.md'))).toBe(true)
    expect(read(root, 'skills', 'sk', 'scripts', 'instance', 'x.md')).toBe('nested instance data\n')
    const nameStatus = headNameStatus(root)
    expect(nameStatus).toContain('M skills/sk/SKILL.md')
    expect(nameStatus.some((line) => line.startsWith('D ') && line.includes('instance'))).toBe(false)
    // 也没有被「顺手提交」成新内容
    expect(String(runGit(root, ['ls-files']).stdout)).toContain('skills/sk/scripts/instance/x.md')
  })
})

describe('P1-T3-1：真会被删的已跟踪文件必须在通过之前就可见（deletedFiles）', () => {
  it('技能：线上多出的已跟踪文件在详情/…diff/通过结果里都列出来，删除发生时不再静默', () => {
    const root = tmpRoot()
    write(root, ['skills', 's1', 'SKILL.md'], '---\nname: s1\ndescription: d\n---\n\n正文 v1\n')
    write(root, ['skills', 's1', 'scripts', 'orphan.md'], '孤儿\n')
    write(root, ['skills', 's1', 'scripts', 'manual.md'], '手写\n')
    expect(initReviewGit(root).success).toBe(true)

    // 快照只有 SKILL.md：orphan.md / manual.md 就是「作者在草稿里删掉的两个文件」
    const ts = enqueue(root, {
      kind: 'skills',
      name: 's1',
      files: [{ relPath: 'SKILL.md', content: '---\nname: s1\ndescription: d\n---\n\n正文 v2\n' }],
    }).timestamp!

    // 通过之前（审核详情）：必须先列出「本次通过会删除 N 个文件」
    const detail = getEntryDetail(root, 'skills', 's1', ts)
    expect(detail.deletedFiles).toEqual(['scripts/manual.md', 'scripts/orphan.md'])
    expect(detail.skippedPruneFiles).toBeUndefined()
    expect(reviewEntryDiff(root, 'skills', 's1', ts).deletedFiles).toEqual(['scripts/manual.md', 'scripts/orphan.md'])

    const approved = approveEntry(root, 'skills', 's1', ts)
    expect(approved.success).toBe(true)
    expect(approved.deletedFiles).toEqual(['scripts/manual.md', 'scripts/orphan.md'])
    expect(approved.skippedPruneFiles).toBeUndefined()
    expect(fs.existsSync(live(root, 'skills', 's1', 'scripts', 'orphan.md'))).toBe(false)
    expect(headNameStatus(root)).toContain('D skills/s1/scripts/orphan.md')
  })

  it('工作流：手工提交、不在草稿快照里的 nodes/*.md 通过时被删除，但结果里如实回报', () => {
    const root = tmpRoot()
    write(root, ['workflows', 'w1', 'WORKFLOW.md'], '---\nname: w1\n---\n\n# w1\n')
    write(root, ['workflows', 'w1', 'meta-data', 'flow.json'], '{"nodes":[]}')
    expect(initReviewGit(root).success).toBe(true)

    const first = saveAsset(root, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: w1\n---\n\n# w1 v2\n' },
        { relPath: 'meta-data/flow.json', content: '{"nodes":[]}' },
        { relPath: 'nodes/图内节点.md', content: '# 图内节点\n' },
      ],
      replaceScopes: ['nodes'],
    })
    expect(first.queued).toBe(true)
    expect(approveEntry(root, 'workflows', 'w1', first.timestamp!).success).toBe(true)

    // 带外手工提交一个「图里没有」的节点（已跟踪，nobody 把它放进过任何快照）
    write(root, ['workflows', 'w1', 'nodes', '孤儿.md'], '# 手工提交的孤儿\n')
    commitAll(root, 'manual orphan node')

    const second = saveAsset(root, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: w1\n---\n\n# w1 v3\n' },
        { relPath: 'meta-data/flow.json', content: '{"nodes":[]}' },
        { relPath: 'nodes/图内节点.md', content: '# 图内节点\n' },
      ],
      replaceScopes: ['nodes'],
    })
    expect(second.queued).toBe(true)

    const detail = getEntryDetail(root, 'workflows', 'w1', second.timestamp!)
    expect(detail.deletedFiles).toEqual(['nodes/孤儿.md'])

    const approved = approveEntry(root, 'workflows', 'w1', second.timestamp!)
    expect(approved.success).toBe(true)
    expect(approved.deletedFiles).toEqual(['nodes/孤儿.md'])
    expect(fs.existsSync(live(root, 'workflows', 'w1', 'nodes', '孤儿.md'))).toBe(false)
    expect(headNameStatus(root)).toContain('D workflows/w1/nodes/孤儿.md')
  })
})

describe('P1-T3-1 / P1-T5-1 交叉：快照域之外的已跟踪文件一律保留并说明', () => {
  it('skills 下任意深度的 instance 子目录与未跟踪文件：都不删、都列在保留里；只有快照域内的才出现在 deletedFiles', () => {
    const root = tmpRoot()
    write(root, ['skills', 'sk', 'SKILL.md'], '---\nname: sk\ndescription: d\n---\n\n正文 v1\n')
    write(root, ['skills', 'sk', 'scripts', 'instance', 'x.md'], 'nested\n')
    write(root, ['skills', 'sk', 'scripts', 'orphan.md'], '孤儿\n')
    expect(initReviewGit(root).success).toBe(true)

    const ts = enqueue(root, {
      kind: 'skills',
      name: 'sk',
      files: [{ relPath: 'SKILL.md', content: '---\nname: sk\ndescription: d\n---\n\n正文 v2\n' }],
    }).timestamp!
    // 排队之后用户往线上手写了一个未跟踪文件
    write(root, ['skills', 'sk', 'scripts', '手写遗留.md'], '未跟踪\n')

    const detail = getEntryDetail(root, 'skills', 'sk', ts)
    // 快照域内 + 已跟踪 → 会被删，必须列出
    expect(detail.deletedFiles).toEqual(['scripts/orphan.md'])
    // 快照域之外（instance 段）与未跟踪 → 保留，也必须列出
    expect(detail.skippedPruneFiles).toEqual(['scripts/instance/x.md', 'scripts/手写遗留.md'])

    const approved = approveEntry(root, 'skills', 'sk', ts)
    expect(approved.success).toBe(true)
    expect(approved.deletedFiles).toEqual(['scripts/orphan.md'])
    expect(approved.skippedPruneFiles).toEqual(['scripts/instance/x.md', 'scripts/手写遗留.md'])
    expect(fs.existsSync(live(root, 'skills', 'sk', 'scripts', 'orphan.md'))).toBe(false)
    expect(read(root, 'skills', 'sk', 'scripts', 'instance', 'x.md')).toBe('nested\n')
    expect(read(root, 'skills', 'sk', 'scripts', '手写遗留.md')).toBe('未跟踪\n')
  })
})