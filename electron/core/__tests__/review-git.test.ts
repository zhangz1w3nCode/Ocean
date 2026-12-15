import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  DEFAULT_BRANCH,
  alignToBranchHead,
  assetCommitDiff,
  assetHistory,
  commitPaths,
  gitStatus,
  hasLegacyKnowledgeRepo,
  initReviewGit,
  isManaged,
  readReviewConfig,
  removeLegacyKnowledgeRepo,
  setBranch,
} from '../review-git'

function tmpRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-review-'))
  fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
  fs.mkdirSync(path.join(root, '.ocean', 'tasks'), { recursive: true })
  fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), '# a\n')
  fs.writeFileSync(path.join(root, '.ocean', 'tasks', 't.md'), '# runtime\n')
  return root
}

function runGitTracked(root: string): string[] {
  return execFileSync('git', ['-C', path.join(root, '.ocean'), 'ls-files'], { encoding: 'utf-8' })
    .split('\n')
    .filter(Boolean)
}

describe('review-git', () => {
  it('init 建仓库、白名单只收六类资产、其余忽略', () => {
    const root = tmpRoot()
    expect(isManaged(root)).toBe(false)
    const res = initReviewGit(root)
    expect(res.success).toBe(true)
    expect(isManaged(root)).toBe(true)

    const tracked = runGitTracked(root)
    expect(tracked).toContain('nodes/a.md')
    expect(tracked).not.toContain('tasks/t.md')

    const st = gitStatus(root)
    expect(st.managed).toBe(true)
    expect(st.branch).toBe(DEFAULT_BRANCH)
    expect(st.hasCommits).toBe(true)
  })

  it('workflows/*/instance 不入库', () => {
    const root = tmpRoot()
    const inst = path.join(root, '.ocean', 'workflows', 'w1', 'instance')
    fs.mkdirSync(inst, { recursive: true })
    fs.writeFileSync(path.join(inst, 'run.json'), '{}')
    fs.mkdirSync(path.join(root, '.ocean', 'workflows', 'w1', 'meta-data'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'WORKFLOW.md'), '---\nname: w1\n---\n')
    initReviewGit(root)
    const tracked = runGitTracked(root)
    expect(tracked).toContain('workflows/w1/WORKFLOW.md')
    expect(tracked.some((p) => p.includes('instance/'))).toBe(false)
  })

  it('commitPaths 只提交指定路径', () => {
    const root = tmpRoot()
    initReviewGit(root)
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'b.md'), '# b\n')
    const res = commitPaths(root, ['.ocean/nodes/b.md'], 'feat(nodes): add b')
    expect(res.success).toBe(true)
    expect(res.hash).toMatch(/^[0-9a-f]{7,}$/)
  })

  it('setBranch 切换并保留历史', () => {
    const root = tmpRoot()
    initReviewGit(root)
    const res = setBranch(root, 'assets-2')
    expect(res.success).toBe(true)
    expect(gitStatus(root).branch).toBe('assets-2')
  })

  it('读配置是只读的：旧 knowledge-git.json 只在 init 时迁移落盘', () => {
    const root = tmpRoot()
    fs.writeFileSync(
      path.join(root, '.ocean', 'knowledge-git.json'),
      JSON.stringify({ llmCommitMessageEnabled: true, llmModel: 'm1', llmProviderId: 'p1', llmCommitMessagePrompt: 'x{{diff}}' }),
      'utf-8',
    )
    const config = readReviewConfig(root)
    expect(config.llmCommitMessageEnabled).toBe(true)
    expect(config.llmModel).toBe('m1')
    // 只是查询，不产生任何新文件（CLI status 不能污染真实项目）
    expect(fs.existsSync(path.join(root, '.ocean', 'review-git.json'))).toBe(false)

    initReviewGit(root)
    const persisted = JSON.parse(fs.readFileSync(path.join(root, '.ocean', 'review-git.json'), 'utf-8'))
    expect(persisted.branch).toBe(DEFAULT_BRANCH)
    expect(persisted.llmCommitMessageEnabled).toBe(true)
    expect(persisted.llmModel).toBe('m1')
  })

  it('资产目录内有旧 git 仓库时拒绝开启托管', () => {
    const root = tmpRoot()
    const legacy = path.join(root, '.ocean', 'knowledges', '.git')
    fs.mkdirSync(legacy, { recursive: true })
    const res = initReviewGit(root)
    expect(res.success).toBe(false)
    expect(res.error).toContain('.ocean/knowledges/.git')
    expect(isManaged(root)).toBe(false)
  })

  it('commitPaths 不把其他已暂存改动带进提交', () => {
    const root = tmpRoot()
    initReviewGit(root)
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), '# a2\n')
    // 一个不属于本次通过的 staged 改动
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'staged.md'), '# staged\n')
    execFileSync('git', ['-C', path.join(root, '.ocean'), 'add', '--', 'nodes/staged.md'])

    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'b.md'), '# b\n')
    const res = commitPaths(root, ['.ocean/nodes/b.md'], 'feat(nodes): add b')
    expect(res.success).toBe(true)

    const names = execFileSync('git', ['-C', path.join(root, '.ocean'), 'show', '--name-only', '--format=', 'HEAD'], { encoding: 'utf-8' })
      .split('\n').filter(Boolean)
    expect(names).toEqual(['nodes/b.md'])
  })

  it('旧知识仓库只删 .git，保留知识文件，删完即可初始化', () => {
    const root = tmpRoot()
    const knowledges = path.join(root, '.ocean', 'knowledges')
    fs.mkdirSync(path.join(knowledges, 'entities'), { recursive: true })
    fs.writeFileSync(path.join(knowledges, 'entities', 'foo.md'), '---\nname: foo\n---\n')
    fs.mkdirSync(path.join(knowledges, '.git'), { recursive: true })
    fs.writeFileSync(path.join(knowledges, '.git', 'HEAD'), 'ref: refs/heads/ocean-knowledge\n')

    expect(hasLegacyKnowledgeRepo(root)).toBe(true)
    const res = removeLegacyKnowledgeRepo(root)
    expect(res.success).toBe(true)
    expect(hasLegacyKnowledgeRepo(root)).toBe(false)
    expect(fs.existsSync(path.join(knowledges, 'entities', 'foo.md'))).toBe(true)
    expect(initReviewGit(root).success).toBe(true)
    expect(execFileSync('git', ['-C', path.join(root, '.ocean'), 'ls-files'], { encoding: 'utf-8' }))
      .toContain('knowledges/entities/foo.md')
  })

  it('alignToBranchHead 不静默丢弃工作区改动：报错并列出脏文件（P1-3）', () => {
    const root = tmpRoot()
    initReviewGit(root)
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), '# dirty\n')
    const res = alignToBranchHead(root)
    expect(res.success).toBe(false)
    expect(res.files).toEqual(['nodes/a.md'])
    expect(res.error).toContain('nodes/a.md')
    // 数据保留：既不还原成 HEAD，也不删除
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), 'utf-8')).toBe('# dirty\n')
  })

  it('alignToBranchHead 不静默删除未跟踪文件与未跟踪目录（P1-3）', () => {
    const root = tmpRoot()
    initReviewGit(root)
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'manual-untracked.md'), '# 手写\n')
    fs.mkdirSync(path.join(root, '.ocean', 'nodes', 'draft-dir'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'draft-dir', 'x.md'), '# x\n')

    const res = alignToBranchHead(root)
    expect(res.success).toBe(false)
    expect(res.files).toContain('nodes/manual-untracked.md')
    expect(res.files).toContain('nodes/draft-dir/x.md')
    expect(res.error).toContain('处理建议')
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 'manual-untracked.md'), 'utf-8')).toBe('# 手写\n')
    expect(fs.existsSync(path.join(root, '.ocean', 'nodes', 'draft-dir', 'x.md'))).toBe(true)
  })

  it('alignToBranchHead 也拒绝失败提交留下的 staged 改动（不静默清空）', () => {
    const root = tmpRoot()
    initReviewGit(root)
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), '# staged-dirty\n')
    execFileSync('git', ['-C', path.join(root, '.ocean'), 'add', '--', 'nodes/a.md'])
    const res = alignToBranchHead(root)
    expect(res.success).toBe(false)
    expect(res.files).toEqual(['nodes/a.md'])
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), 'utf-8')).toBe('# staged-dirty\n')
  })

  it('alignToBranchHead 放行工作流局部节点（flow.json 的派生文件）与 instance/', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'workflows', 'w1'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'WORKFLOW.md'), '---\nname: w1\n---\n')
    initReviewGit(root)
    // 局部节点属于快照（P1-B）但线上副本只由「通过」写入，编辑期不再直写：
    // 历史遗留的未提交副本不应阻塞该工作流的后续入队
    fs.mkdirSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'nodes', 'local.md'), '# local\n')
    fs.mkdirSync(path.join(root, '.ocean', 'workflows', 'w1', 'instance'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'instance', 'run.json'), '{}')
    expect(alignToBranchHead(root).success).toBe(true)
  })

  it('alignToBranchHead 豁免任何含 instance 段的路径（与 isSnapshotRelPath 同一口径，含 skills/**/instance/**）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'SKILL.md'), '---\nname: s1\n---\n')
    initReviewGit(root)
    // skills/<n>/**/instance/**：isSnapshotRelPath 永不进快照，因此绝不能阻塞入队（P1-T5-1 同类问题）
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1', 'instance'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'instance', 'a.txt'), 'runtime\n')
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1', 'sub', 'instance'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'sub', 'instance', 'b.txt'), 'runtime\n')
    fs.mkdirSync(path.join(root, '.ocean', 'knowledges', 'instance'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'knowledges', 'instance', 'c.md'), 'runtime\n')
    // 另一个技能目录的未跟踪 instance 也不得抬死其它资产的入队
    const res = alignToBranchHead(root)
    expect(res.success).toBe(true)
    expect(res.files).toBeUndefined()
  })

  it('alignToBranchHead 豁免 .review.json 与 .DS_Store（sync 不会提交它们，也不得阻塞入队）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'SKILL.md'), '---\nname: s1\n---\n')
    initReviewGit(root)
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', '.review.json'), '{"reviewStatus":"pending"}\n')
    fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', '.DS_Store'), 'x')
    expect(alignToBranchHead(root).success).toBe(true)
  })

  it('alignToBranchHead 仍然拦下真正的胜文件（非 instance / 非 .review.json）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'SKILL.md'), '---\nname: s1\n---\n')
    initReviewGit(root)
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1', 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'scripts', 'x.mjs'), 'export const x = 1\n')
    const res = alignToBranchHead(root)
    expect(res.success).toBe(false)
    expect(res.files).toEqual(['skills/s1/scripts/x.mjs'])
  })

  it('assetHistory 只返回触及该资产的提交（含目录型资产多文件只算一次）', () => {
    const root = tmpRoot()
    initReviewGit(root)
    // 单文件资产：两次提交
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), '# a1\n')
    commitPaths(root, ['nodes/a.md'], 'feat(nodes): a1')
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), '# a2\n')
    commitPaths(root, ['nodes/a.md'], 'feat(nodes): a2')
    // 别的资产
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'b.md'), '# b\n')
    commitPaths(root, ['nodes/b.md'], 'feat(nodes): b')
    // 目录型资产：一次提交改两个文件
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1', 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'SKILL.md'), '# s1\n')
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'scripts', 'x.mjs'), 'export const x = 1\n')
    commitPaths(root, ['skills/s1/SKILL.md', 'skills/s1/scripts/x.mjs'], 'feat(skills): s1')

    // 基线提交也包含 a.md（fixture 先建文件后 init），历史里如实出现
    const aHistory = assetHistory(root, 'nodes', 'a')
    expect(aHistory.map((c) => c.message)).toEqual(['feat(nodes): a2', 'feat(nodes): a1', 'chore(review): 资产托管基线'])
    const bHistory = assetHistory(root, 'nodes', 'b')
    expect(bHistory.map((c) => c.message)).toEqual(['feat(nodes): b'])
    const skillHistory = assetHistory(root, 'skills', 's1')
    expect(skillHistory).toHaveLength(1)

    // diff：目录型资产该次提交的两个文件
    const diff = assetCommitDiff(root, 'skills', 's1', skillHistory[0].hash)
    expect(diff.success).toBe(true)
    expect(diff.files!.map((f) => f.path).sort()).toEqual(['SKILL.md', 'scripts/x.mjs'])
    expect(diff.files!.find((f) => f.path === 'scripts/x.mjs')!.after).toContain('export const x = 1')
    expect(diff.files!.find((f) => f.path === 'scripts/x.mjs')!.before).toBe('')
  })

  it('assetHistory / assetCommitDiff 未托管或非法入参返回空', () => {
    const root = tmpRoot()
    expect(assetHistory(root, 'nodes', 'a')).toEqual([])
    expect(assetCommitDiff(root, 'nodes', 'a', 'deadbeef').success).toBe(false)
    initReviewGit(root)
    expect(assetCommitDiff(root, 'nodes', 'a', 'not-a-hash').success).toBe(false)
    expect(assetHistory(root, 'nodes', '../x')).toEqual([])
  })

  it('存在未跟踪/空资产目录时对齐不报错', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'skills'), { recursive: true })
    initReviewGit(root)
    // skills 是空目录：git 不会把它算成改动
    expect(alignToBranchHead(root).success).toBe(true)
    expect(gitStatus(root).uncommitted).toBe(0)
  })

  it('对齐失败的文件列表带上 git 的真实路径（含目录型资产）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'SKILL.md'), '# s1\n')
    initReviewGit(root)
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'SKILL.md'), '# dirty\n')
    const res = alignToBranchHead(root)
    expect(res.success).toBe(false)
    expect(res.files).toEqual(['skills/s1/SKILL.md'])
  })
})