import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  DEFAULT_BRANCH,
  GITIGNORE_CONTENT,
  LEGACY_GITIGNORE_CONTENTS,
  assetCommitDiff,
  assetHistory,
  commitPaths,
  ensureGitignore,
  gitStatus,
  hasLegacyKnowledgeRepo,
  headAssetFiles,
  headAssetTreeFiles,
  initReviewGit,
  isManaged,
  readHeadAssetBytes,
  readHeadAssetText,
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

  it('headAssetFiles / readHeadAssetText 只读 HEAD 树：工作区手动改动与未跟踪文件不出现', () => {
    const root = tmpRoot()
    const skill = path.join(root, '.ocean', 'skills', 's1')
    fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true })
    fs.mkdirSync(path.join(skill, 'scripts', 'instance'), { recursive: true })
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: s1\n---\n基线正文\n', 'utf-8')
    fs.writeFileSync(path.join(skill, 'scripts', '使用 说明.mjs'), 'export const x = 1\n', 'utf-8')
    fs.writeFileSync(path.join(skill, 'scripts', 'instance', 'x.md'), 'runtime\n', 'utf-8')
    fs.writeFileSync(path.join(skill, '.review.json'), '{"reviewStatus":"pending"}\n', 'utf-8')
    fs.writeFileSync(path.join(skill, '.DS_Store'), 'junk', 'utf-8')
    // 知识子目录（单文件资产也支持中文/子目录）
    fs.mkdirSync(path.join(root, '.ocean', 'knowledges', 'domain'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'knowledges', 'domain', '卡 片.md'), '---\nname: 卡 片\n---\n', 'utf-8')
    expect(initReviewGit(root).success).toBe(true)

    // 工作区手动改动 / 未跟踪文件：HEAD 读取完全不受影响
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), '# dirty\n', 'utf-8')
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: s1\n---\n手改\n', 'utf-8')
    fs.writeFileSync(path.join(skill, 'untracked.mjs'), 'untracked\n', 'utf-8')

    expect(headAssetFiles(root, 'nodes', 'a')).toEqual(['a.md'])
    expect(readHeadAssetText(root, 'nodes', 'a', 'a.md')).toBe('# a\n')
    expect(readHeadAssetText(root, 'nodes', '不存在', '不存在.md')).toBeNull()
    expect(readHeadAssetText(root, 'nodes', 'a', 'other.md')).toBeNull()

    expect(headAssetFiles(root, 'skills', 's1')).toEqual(['SKILL.md', 'scripts/使用 说明.mjs'])
    expect(readHeadAssetText(root, 'skills', 's1', 'SKILL.md')).toContain('基线正文')
    expect(readHeadAssetText(root, 'skills', 's1', 'untracked.mjs')).toBeNull()
    // 树清单（审核链路分类用）包含快照域外的 instance，但仍排掉 .review.json / .DS_Store
    expect(headAssetTreeFiles(root, 'skills', 's1')).toEqual([
      'SKILL.md',
      'scripts/instance/x.md',
      'scripts/使用 说明.mjs',
    ])

    expect(headAssetFiles(root, 'knowledges', 'domain/卡 片')).toEqual(['domain/卡 片.md'])
    expect(readHeadAssetText(root, 'knowledges', 'domain/卡 片', 'domain/卡 片.md')).toContain('name: 卡 片')
  })

  it('readHeadAssetText 用同一把尺子判文本：非 UTF-8 / 二进制扩展名返回 null，字节接口仍可拿到', () => {
    const root = tmpRoot()
    const broken = Buffer.from([0x23, 0x20, 0x80, 0x0a])
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'bad.md'), broken)
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'SKILL.md'), '---\nname: s1\n---\n')
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'logo.png'), 'not-really-a-png\n')
    expect(initReviewGit(root).success).toBe(true)

    expect(headAssetFiles(root, 'nodes', 'bad')).toEqual(['bad.md'])
    expect(readHeadAssetBytes(root, 'nodes', 'bad', 'bad.md')?.equals(broken)).toBe(true)
    expect(readHeadAssetText(root, 'nodes', 'bad', 'bad.md')).toBeNull()
    expect(headAssetFiles(root, 'skills', 's1')).toContain('logo.png')
    expect(readHeadAssetText(root, 'skills', 's1', 'logo.png')).toBeNull()
  })

  it('无 HEAD 提交 / 未托管时 headAssetFiles 返回 []、readHeadAssetText 返回 null，不抛错', () => {
    const root = tmpRoot()
    expect(headAssetFiles(root, 'nodes', 'a')).toEqual([])
    expect(readHeadAssetText(root, 'nodes', 'a', 'a.md')).toBeNull()
    initReviewGit(root)
    // 非法资产名 / 资产不在 HEAD
    expect(headAssetFiles(root, 'nodes', '../x')).toEqual([])
    expect(headAssetFiles(root, 'nodes', 'nope')).toEqual([])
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

  it('空资产目录不影响 HEAD 读取与 gitStatus（不产生未提交变更）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'skills'), { recursive: true })
    initReviewGit(root)
    expect(headAssetFiles(root, 'skills', 'none')).toEqual([])
    expect(gitStatus(root).uncommitted).toBe(0)
  })
})

describe('ensureGitignore：幂等白名单升级', () => {
  function gitignoreFile(root: string): string {
    return path.join(root, '.ocean', '.gitignore')
  }

  it('不存在 .gitignore → 写入当前白名单（updated:true）', () => {
    const root = tmpRoot()
    expect(fs.existsSync(gitignoreFile(root))).toBe(false)
    const res = ensureGitignore(root)
    expect(res.updated).toBe(true)
    expect(res.custom).toBeUndefined()
    expect(fs.readFileSync(gitignoreFile(root), 'utf-8')).toBe(GITIGNORE_CONTENT)
  })

  it('旧版 .gitignore → 升级为当前白名单且含 !eval/tasks/**（updated:true）', () => {
    const root = tmpRoot()
    fs.writeFileSync(gitignoreFile(root), LEGACY_GITIGNORE_CONTENTS[0])
    const res = ensureGitignore(root)
    expect(res.updated).toBe(true)
    const content = fs.readFileSync(gitignoreFile(root), 'utf-8')
    expect(content).toBe(GITIGNORE_CONTENT)
    expect(content.split('\n')).toContain('!eval/tasks/**')
  })

  it('自定义 .gitignore → 不被覆盖，返回 custom 且未自动升级', () => {
    const root = tmpRoot()
    const custom = '*\n!*/\n!.gitignore\n!my-own-rule/**\n'
    fs.writeFileSync(gitignoreFile(root), custom)
    const res = ensureGitignore(root)
    expect(res.updated).toBe(false)
    expect(res.custom).toBe(true)
    expect(res.hasEvalTasksWhitelist).toBe(false)
    expect(fs.readFileSync(gitignoreFile(root), 'utf-8')).toBe(custom)
  })

  it('自定义但已含 !eval/tasks/** → 不覆盖，custom:true 且 hasEvalTasksWhitelist:true', () => {
    const root = tmpRoot()
    const custom = '*\n!*/\n!.gitignore\n!my-own-rule/**\n!eval/tasks/**\n'
    fs.writeFileSync(gitignoreFile(root), custom)
    const res = ensureGitignore(root)
    expect(res.updated).toBe(false)
    expect(res.custom).toBe(true)
    expect(res.hasEvalTasksWhitelist).toBe(true)
    expect(fs.readFileSync(gitignoreFile(root), 'utf-8')).toBe(custom)
  })

  it('与当前白名单一致 → 不写盘（mtime 不变）', () => {
    const root = tmpRoot()
    fs.writeFileSync(gitignoreFile(root), GITIGNORE_CONTENT)
    const past = new Date(Date.now() - 60_000)
    fs.utimesSync(gitignoreFile(root), past, past)
    const before = fs.statSync(gitignoreFile(root)).mtimeMs
    const res = ensureGitignore(root)
    expect(res.updated).toBe(false)
    expect(res.custom).toBeUndefined()
    expect(fs.statSync(gitignoreFile(root)).mtimeMs).toBe(before)
  })

  it('已托管仓库被降级成旧版后，initReviewGit 复用 ensure 升级（alreadyManaged + updated）', () => {
    const root = tmpRoot()
    expect(initReviewGit(root).success).toBe(true)
    // 模拟早于 eval/tasks 白名单的旧托管仓库
    fs.writeFileSync(gitignoreFile(root), LEGACY_GITIGNORE_CONTENTS[0])
    const res = initReviewGit(root)
    expect(res.success).toBe(true)
    expect(res.alreadyManaged).toBe(true)
    expect(res.gitignore?.updated).toBe(true)
    expect(fs.readFileSync(gitignoreFile(root), 'utf-8')).toBe(GITIGNORE_CONTENT)
  })
})
