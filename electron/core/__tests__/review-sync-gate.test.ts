import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  DEFAULT_BRANCH,
  commitPaths,
  getSyncGate,
  gitStatus,
  initReviewGit,
  readReviewConfig,
  setBranch,
  writeReviewConfig,
} from '../review-git'
import { applyAssetSync, planAssetSync } from '../review-sync'

/**
 * 一键同步资产「首次同步」门禁（item #20）：
 * - .ocean/review-git.json 记录所选托管分支 branch 与初始化提交 initialCommit（基线提交 hash）；
 * - 判定只看设置中选中的分支 refs/heads/<branch> 的 tip 是否等于 initialCommit：
 *   相等（或分支还没有提交）→ first；不等 → synced；未托管 → unmanaged；仓库不可用/校验失败 → error；
 * - 老项目（没有 initialCommit 字段）按该分支根提交兜底；
 * - synced 时 applyAssetSync 不写盘、不提交（changed=false + alreadySynced=true）；
 * - save-review-config 整对象回写不能抹掉磁盘上已有的 initialCommit；setBranch 不改 initialCommit。
 */

const tmpRoots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-sync-gate-'))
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

const configPath = (root: string): string => oceanPath(root, 'review-git.json')

const readConfigFile = (root: string): Record<string, any> =>
  JSON.parse(fs.readFileSync(configPath(root), 'utf-8'))

const gitOut = (root: string, args: string[]): string => {
  const res = spawnSync('git', ['-C', path.join(root, '.ocean'), ...args], { encoding: 'utf-8' })
  return String(res.stdout || '').trim()
}

const headHash = (root: string): string => gitOut(root, ['rev-parse', 'HEAD'])
const commitCount = (root: string): number => Number(gitOut(root, ['rev-list', '--count', 'HEAD']) || '0')
const statusShort = (root: string): string =>
  gitOut(root, ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'])

const BASELINE_NODE = '---\nname: a\ntype: business\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\nv1\n'

const managedRoot = (): string => {
  const root = tmpRoot()
  writeAsset(root, 'nodes/a.md', BASELINE_NODE)
  expect(initReviewGit(root).success).toBe(true)
  return root
}

// 去掉 review-git.json 里的 initialCommit（模拟老项目配置，文件里没有这个字段）
const stripInitialCommitField = (root: string): void => {
  const raw = readConfigFile(root)
  delete raw.initialCommit
  fs.writeFileSync(configPath(root), JSON.stringify(raw, null, 2) + '\n', 'utf-8')
}

describe('配置存储：initialCommit 写入与防抹掉', () => {
  it('initReviewGit 后 review-git.json 的 initialCommit == 基线提交 hash，branch 一致', () => {
    const root = managedRoot()
    const persisted = readConfigFile(root)
    const head = headHash(root)
    expect(persisted.branch).toBe(DEFAULT_BRANCH)
    expect(persisted.initialCommit).toBe(head)
    expect(persisted.initialCommit).toMatch(/^[0-9a-f]{40}$/)
    expect(readReviewConfig(root).initialCommit).toBe(head)
    expect(gitOut(root, ['log', '-1', '--format=%s'])).toBe('chore(review): 资产托管基线')
  })

  it('writeReviewConfig 传入缺失/空/非法 initialCommit（模拟 save-review-config 整对象回写）不抹掉磁盘已有值', () => {
    const root = managedRoot()
    const before = readReviewConfig(root).initialCommit
    expect(before).toMatch(/^[0-9a-f]{40}$/)

    // 渲染层对象不带 initialCommit（老前端 / 类型可选字段）
    const { initialCommit: _omitted, ...withoutField } = readReviewConfig(root)
    expect(writeReviewConfig(root, withoutField as any).success).toBe(true)
    expect(readConfigFile(root).initialCommit).toBe(before)

    // 空串 / undefined / 非法短串
    expect(writeReviewConfig(root, { ...readReviewConfig(root), initialCommit: '', llmModel: 'm2' }).success).toBe(true)
    expect(readConfigFile(root).initialCommit).toBe(before)
    expect(readConfigFile(root).llmModel).toBe('m2')

    expect(writeReviewConfig(root, { ...readReviewConfig(root), initialCommit: 'abc123' }).success).toBe(true)
    expect(readConfigFile(root).initialCommit).toBe(before)
  })

  it('writeReviewConfig 传入合法全 SHA 时正常写入（小写归一化）', () => {
    const root = managedRoot()
    const next = 'A'.repeat(40)
    expect(writeReviewConfig(root, { ...readReviewConfig(root), initialCommit: next }).success).toBe(true)
    expect(readConfigFile(root).initialCommit).toBe('a'.repeat(40))
  })

  it('alreadyManaged 的 initReviewGit 不覆盖已有 initialCommit；缺失时回填该分支根提交', () => {
    const root = managedRoot()
    stripInitialCommitField(root)
    const rootSha = headHash(root)
    const backfilled = initReviewGit(root)
    expect(backfilled.success).toBe(true)
    expect(backfilled.alreadyManaged).toBe(true)
    expect(backfilled.initialCommit).toBe(rootSha)
    expect(readConfigFile(root).initialCommit).toBe(rootSha)

    // 已有 initialCommit 时再次 init 不覆盖（即使分支 tip 已经前进）
    writeAsset(root, 'nodes/b.md', '# b\n')
    expect(applyAssetSync(root).changed).toBe(true)
    const tipAfterSync = headHash(root)
    const again = initReviewGit(root)
    expect(again.success).toBe(true)
    expect(again.alreadyManaged).toBe(true)
    expect(again.initialCommit).toBe(rootSha)
    expect(readConfigFile(root).initialCommit).toBe(rootSha)
    expect(getSyncGate(root)).toMatchObject({ state: 'synced', initialCommit: rootSha, tip: tipAfterSync })
  })

  it('setBranch 后 initialCommit 不变（不因切分支丢字段）', () => {
    const root = managedRoot()
    const before = readReviewConfig(root).initialCommit
    expect(setBranch(root, 'other').success).toBe(true)
    const after = readReviewConfig(root)
    expect(after.branch).toBe('other')
    expect(after.initialCommit).toBe(before)
    expect(readConfigFile(root).initialCommit).toBe(before)
  })
})

describe('getSyncGate / gitStatus 判定', () => {
  it('未托管 → unmanaged', () => {
    const root = tmpRoot()
    writeAsset(root, 'nodes/a.md', BASELINE_NODE)
    const gate = getSyncGate(root)
    expect(gate.state).toBe('unmanaged')
    expect(gate.branch).toBe(DEFAULT_BRANCH)
    const st = gitStatus(root)
    expect(st.syncState).toBe('unmanaged')
    expect(st.syncBranch).toBe(DEFAULT_BRANCH)
  })

  it('刚 init → first（tip == initialCommit）；首次同步成功后 → synced', () => {
    const root = managedRoot()
    const head = headHash(root)
    const gate = getSyncGate(root)
    expect(gate).toMatchObject({
      state: 'first',
      branch: DEFAULT_BRANCH,
      initialCommit: head,
      tip: head,
    })
    const st = gitStatus(root)
    expect(st).toMatchObject({ managed: true, syncState: 'first', syncBranch: DEFAULT_BRANCH })

    writeAsset(root, 'nodes/b.md', '# b\n')
    const plan = planAssetSync(root)
    expect(plan.syncState).toBe('first')

    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.alreadySynced).toBeUndefined()
    expect(res.syncState).toBe('first')
    expect(headHash(root)).not.toBe(head)

    const after = getSyncGate(root)
    expect(after.state).toBe('synced')
    expect(after.initialCommit).toBe(head)
    expect(after.tip).toBe(headHash(root))
    expect(gitStatus(root).syncState).toBe('synced')
    expect(planAssetSync(root).syncState).toBe('synced')
  })

  it('切分支：从初始提交切出的新分支 → first；从已同步提交切出的新分支 → synced', () => {
    const root = managedRoot()
    const initial = headHash(root)

    // 从初始提交切出新分支：tip 仍等于 initialCommit → first
    expect(setBranch(root, 'from-initial').success).toBe(true)
    expect(headHash(root)).toBe(initial)
    expect(getSyncGate(root)).toMatchObject({ state: 'first', branch: 'from-initial', initialCommit: initial, tip: initial })

    // 切回默认分支做第一次同步 → synced
    expect(setBranch(root, DEFAULT_BRANCH).success).toBe(true)
    writeAsset(root, 'nodes/sync1.md', '# sync1\n')
    expect(applyAssetSync(root).changed).toBe(true)
    expect(getSyncGate(root).state).toBe('synced')

    // 从已同步提交切出的新分支：tip != initialCommit → synced
    expect(setBranch(root, 'from-synced').success).toBe(true)
    expect(getSyncGate(root)).toMatchObject({ state: 'synced', branch: 'from-synced', initialCommit: initial })

    // 切回从初始提交切出的旧分支：该分支 tip 未变 → 仍可首次同步
    expect(setBranch(root, 'from-initial').success).toBe(true)
    expect(getSyncGate(root).state).toBe('first')
    writeAsset(root, 'nodes/other.md', '# other\n')
    const otherSync = applyAssetSync(root)
    expect(otherSync.success).toBe(true)
    expect(otherSync.changed).toBe(true)
    expect(getSyncGate(root).state).toBe('synced')
    // 原分支的 tip 未变，仍是已同步
    expect(setBranch(root, DEFAULT_BRANCH).success).toBe(true)
    expect(getSyncGate(root).state).toBe('synced')
  })

  it('判定取设置中选中的分支 config.branch，而不是碰巧 checkout 的 HEAD', () => {
    const root = managedRoot()
    const initial = headHash(root)
    expect(setBranch(root, 'other').success).toBe(true)
    expect(headHash(root)).toBe(initial)
    expect(setBranch(root, DEFAULT_BRANCH).success).toBe(true)

    // 在默认分支完成首次同步（HEAD = 已同步提交）
    writeAsset(root, 'nodes/sync1.md', '# sync1\n')
    expect(applyAssetSync(root).changed).toBe(true)
    expect(getSyncGate(root).state).toBe('synced')

    // 配置改选 other（不 checkout，HEAD 仍在已同步的默认分支）：按 other 的 tip（== 初始提交）判 first
    expect(writeReviewConfig(root, { ...readReviewConfig(root), branch: 'other' }).success).toBe(true)
    expect(gitStatus(root).branch).toBe(DEFAULT_BRANCH)
    const gate = getSyncGate(root)
    expect(gate).toMatchObject({ state: 'first', branch: 'other', initialCommit: initial, tip: initial })
    expect(gitStatus(root)).toMatchObject({ syncState: 'first', syncBranch: 'other' })
  })

  it('分支不存在（还没在该分支上提交过）→ 视为 first', () => {
    const root = managedRoot()
    // 直接用配置指向一个不存在的分支（不 checkout）
    expect(writeReviewConfig(root, { ...readReviewConfig(root), branch: 'not-created-yet' }).success).toBe(true)
    const gate = getSyncGate(root)
    expect(gate.state).toBe('first')
    expect(gate.branch).toBe('not-created-yet')
    expect(gate.tip).toBeUndefined()
    expect(gate.initialCommit).toBe(readReviewConfig(root).initialCommit)
  })

  it('仓库不可用 / 配置分支非法 → error（带错误原文）', () => {
    const root = managedRoot()
    // 配置里塞非法分支名（绕过 writeReviewConfig 校验，模拟损坏的本地配置）
    const raw = readConfigFile(root)
    raw.branch = 'bad..name'
    fs.writeFileSync(configPath(root), JSON.stringify(raw, null, 2) + '\n', 'utf-8')
    const gate = getSyncGate(root)
    expect(gate.state).toBe('error')
    expect(gate.error).toContain('非法的分支名')
    const st = gitStatus(root)
    expect(st.syncState).toBe('error')
    expect(st.syncError).toContain('非法的分支名')
  })
})

describe('老项目兜底：没有 initialCommit 字段时按该分支根提交判定', () => {
  it('刚 init 后删掉字段 → 仍判 first（根提交兜底），首次同步后判 synced', () => {
    const root = managedRoot()
    const initial = headHash(root)
    stripInitialCommitField(root)
    expect(readReviewConfig(root).initialCommit).toBe('')

    const gate = getSyncGate(root)
    expect(gate).toMatchObject({ state: 'first', branch: DEFAULT_BRANCH, initialCommit: initial, tip: initial })

    writeAsset(root, 'nodes/b.md', '# b\n')
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    // 兜底只读、不写盘：文件里仍然没有 initialCommit
    expect(readConfigFile(root).initialCommit).toBeUndefined()

    const after = getSyncGate(root)
    expect(after.state).toBe('synced')
    expect(after.initialCommit).toBe(initial)
    expect(after.tip).toBe(headHash(root))
  })

  it('老项目已有后续提交（无 initialCommit）→ tip != 根提交 → synced', () => {
    const root = managedRoot()
    stripInitialCommitField(root)
    writeAsset(root, 'nodes/b.md', '# b\n')
    expect(commitPaths(root, ['nodes/b.md'], 'chore(nodes): b').success).toBe(true)
    const gate = getSyncGate(root)
    expect(gate.state).toBe('synced')
    expect(gate.initialCommit).toBe(gitOut(root, ['rev-list', '--max-parents=0', `refs/heads/${DEFAULT_BRANCH}`]).split('\n')[0])
    expect(gate.tip).toBe(headHash(root))
    // 门禁拦截：不再重复提交
    writeAsset(root, 'nodes/c.md', '# c\n')
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(false)
    expect(res.alreadySynced).toBe(true)
  })

  it('老项目从初始提交切出新分支且无 initialCommit → 新分支根提交兜底 → first', () => {
    const root = managedRoot()
    stripInitialCommitField(root)
    expect(setBranch(root, 'legacy-branch').success).toBe(true)
    const gate = getSyncGate(root)
    expect(gate.state).toBe('first')
    expect(gate.branch).toBe('legacy-branch')
    expect(gate.initialCommit).toBe(headHash(root))
    expect(gate.tip).toBe(headHash(root))
  })
})

describe('applyAssetSync 在 synced 时拦截（不写盘、不提交）', () => {
  it('synced 时 plan 仍可列出改动，apply 返回 changed=false + alreadySynced=true，磁盘与提交都不变', () => {
    const root = managedRoot()
    writeAsset(root, 'nodes/first.md', '# first\n')
    const first = applyAssetSync(root)
    expect(first.changed).toBe(true)
    expect(commitCount(root)).toBe(2)

    // 已同步后又有新文件 + 已跟踪改动
    writeAsset(root, 'nodes/after.md', '# after\n')
    writeAsset(root, 'nodes/a.md', '---\nname: a\ntype: business\n---\n\nv2 手改\n')
    const headBefore = headHash(root)
    const commitsBefore = commitCount(root)
    const statusBefore = statusShort(root)
    const aBefore = readAsset(root, 'nodes/a.md')

    const plan = planAssetSync(root)
    expect(plan.success).toBe(true)
    expect(plan.syncState).toBe('synced')
    expect(plan.hasChanges).toBe(true)
    expect(plan.untrackedFiles).toContain('nodes/after.md')
    expect(plan.modifiedFiles).toContain('nodes/a.md')

    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(false)
    expect(res.alreadySynced).toBe(true)
    expect(res.syncState).toBe('synced')
    expect(res.normalizedFiles).toEqual([])
    expect(res.addedFiles).toEqual([])
    expect(res.modifiedFiles).toEqual([])
    expect(res.commitHash).toBeUndefined()
    expect(res.syncTip).toBe(headBefore)

    // 不写盘、不 stage、不提交
    expect(headHash(root)).toBe(headBefore)
    expect(commitCount(root)).toBe(commitsBefore)
    expect(statusShort(root)).toBe(statusBefore)
    expect(readAsset(root, 'nodes/a.md')).toBe(aBefore)
    expect(readAsset(root, 'nodes/after.md')).toBe('# after\n')
  })

  it('first 时 apply 照旧：规范化 + 提交', () => {
    const root = managedRoot()
    writeAsset(root, 'nodes/fresh.md', '# fresh\n')
    const res = applyAssetSync(root)
    expect(res.success).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.alreadySynced).toBeUndefined()
    expect(res.normalizedFiles).toEqual(['nodes/fresh.md'])
    expect(res.commitHash).toMatch(/^[0-9a-f]{7,}$/)
    expect(readAsset(root, 'nodes/fresh.md')).toContain('reviewStatus: approved')
    expect(statusShort(root)).toBe('')
  })
})
