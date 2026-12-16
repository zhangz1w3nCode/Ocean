import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * CLI 层回归（一键同步资产 ocean review sync [--apply] [--json]）：用 build:electron 产物
 * 以子进程方式验证参数、退出码与真实落盘。产物不存在时整组跳过。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)

const run = (root: string, args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, '--root', root, ...args], {
    cwd: root,
    encoding: 'utf-8',
    input: '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

const git = (root: string, args: string[]): string => {
  const r = spawnSync('git', ['-C', path.join(root, '.ocean'), ...args], { encoding: 'utf-8' })
  return String(r.stdout || '').trim()
}

const writeAsset = (root: string, rel: string, content: string): void => {
  const abs = path.join(root, '.ocean', ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

describe.skipIf(!CLI_EXISTS)('CLI 一键同步资产（子进程）', () => {
  let proj: string

  beforeEach(() => {
    proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-sync-'))
    fs.mkdirSync(path.join(proj, '.ocean'), { recursive: true })
    writeAsset(
      proj,
      'nodes/a.md',
      '---\nname: a\ntype: business\nreviewStatus: approved\nreviewedAt: 2026-01-01T00:00:00.000Z\n---\n\nv1\n',
    )
    const init = run(proj, ['review', 'init'])
    expect(init.code, init.stderr).toBe(0)
  })

  afterEach(() => {
    fs.rmSync(proj, { recursive: true, force: true })
  })

  it('默认 dry-run：只打印计划与提示，不写盘不提交', () => {
    writeAsset(proj, 'nodes/nofm.md', '# 无 frontmatter\n')
    const headBefore = git(proj, ['rev-parse', 'HEAD'])

    const dry = run(proj, ['review', 'sync'])
    expect(dry.code, dry.stderr).toBe(0)
    expect(dry.stdout).toContain('同步状态: 第一次同步（可同步）')
    expect(dry.stdout).toContain('--apply')
    expect(dry.stdout).toContain('将补齐审核标记的文件')
    expect(dry.stdout).toContain('nodes/nofm.md')
    expect(dry.stdout).toContain('受影响的过期待审条目')
    // 文件没被写、没有新提交
    expect(fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'nofm.md'), 'utf-8')).toBe('# 无 frontmatter\n')
    expect(git(proj, ['rev-parse', 'HEAD'])).toBe(headBefore)
  })

  it('--apply 执行：规范化 + 提交 + 工作区干净；再跑一次输出已同步且不产生新提交', () => {
    writeAsset(proj, 'nodes/nofm.md', '# 无 frontmatter\n')
    writeAsset(proj, 'skills/demo/SKILL.md', '---\nname: demo\n---\n\n技能\n')
    writeAsset(proj, 'skills/demo/instance/state.json', '{"runtime":true}\n')
    writeAsset(proj, 'resources/r.md', '---\nname: r\ntype: rule\n---\n\n资源\n')

    const applied = run(proj, ['review', 'sync', '--apply'])
    expect(applied.code, applied.stderr).toBe(0)
    expect(applied.stdout).toContain('规范化文件: 3 个')
    expect(applied.stdout).toContain('新增文件: 3 个')
    expect(applied.stdout).toContain('提交哈希:')
    expect(applied.stdout).toContain('受影响的过期待审条目: 0 条')
    // 被排除的文件要点出来，且没进提交
    expect(applied.stdout).toContain('skills/demo/instance/state.json（instance 段）')
    expect(git(proj, ['ls-files', '--', 'skills/demo'])).toBe('skills/demo/SKILL.md')
    // 纳入同步的文本文件已全部入库并带 approved 标记
    expect(git(proj, ['status', '--porcelain', '-uall', '--', 'nodes', 'resources', 'workflows', 'knowledges'])).toBe('')
    expect(fs.readFileSync(path.join(proj, '.ocean', 'nodes', 'nofm.md'), 'utf-8')).toContain('reviewStatus: approved')
    expect(git(proj, ['log', '-1', '--format=%s'])).toBe('chore(review): 同步 3 个资产')

    const headAfterApply = git(proj, ['rev-parse', 'HEAD'])
    const commitsAfterApply = git(proj, ['rev-list', '--count', 'HEAD'])
    const again = run(proj, ['review', 'sync', '--apply'])
    expect(again.code, again.stderr).toBe(0)
    expect(again.stdout).toContain('同步状态: 已同步（不会重复提交')
    expect(git(proj, ['rev-parse', 'HEAD'])).toBe(headAfterApply)
    expect(git(proj, ['rev-list', '--count', 'HEAD'])).toBe(commitsAfterApply)

    // dry-run 同样标出已同步
    const drySynced = run(proj, ['review', 'sync'])
    expect(drySynced.code, drySynced.stderr).toBe(0)
    expect(drySynced.stdout).toContain('同步状态: 已同步（不会重复提交')
  })

  it('--json：plan / apply 返回结构化，字段与 core 一致', () => {
    writeAsset(proj, 'nodes/nofm.md', '# 无 frontmatter\n')
    fs.mkdirSync(path.join(proj, '.ocean', 'skills', 'demo'), { recursive: true })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
    fs.writeFileSync(path.join(proj, '.ocean', 'skills', 'demo', 'logo.png'), png)

    const planRes = run(proj, ['review', 'sync', '--json'])
    expect(planRes.code, planRes.stderr).toBe(0)
    const plan = JSON.parse(planRes.stdout)
    expect(plan).toMatchObject({ success: true, hasChanges: true, stalePending: 0, syncState: 'first', syncBranch: 'ocean-assets' })
    expect(plan.syncInitialCommit).toMatch(/^[0-9a-f]{40}$/)
    expect(plan.syncTip).toBe(plan.syncInitialCommit)
    expect(plan.counts.nodes).toMatchObject({ total: 2, untracked: 1, modified: 0, normalize: 1 })
    expect(plan.counts.skills).toMatchObject({ total: 1, untracked: 1, modified: 0, normalize: 0 })
    expect(plan.untrackedFiles).toEqual(['nodes/nofm.md', 'skills/demo/logo.png'])
    expect(plan.normalizeFiles).toEqual([
      { path: 'nodes/nofm.md', kind: 'nodes', name: 'nofm', fields: ['reviewStatus', 'reviewedAt'] },
    ])
    // 二进制不是排除项：单独报在 binaryFiles 里（原样入库）
    expect(plan.skipped).toEqual([])
    expect(plan.binaryFiles).toEqual(['skills/demo/logo.png'])

    const applyRes = run(proj, ['review', 'sync', '--apply', '--json'])
    expect(applyRes.code, applyRes.stderr).toBe(0)
    const result = JSON.parse(applyRes.stdout)
    expect(result).toMatchObject({ success: true, changed: true, stalePending: 0, syncState: 'first' })
    expect(result.commitMessage.split('\n')[0]).toBe('chore(review): 同步 2 个资产')
    expect(result.commitMessage).toContain('nodes/nofm.md')
    expect(result.commitHash).toMatch(/^[0-9a-f]{7,}$/)
    expect(result.normalizedFiles).toEqual(['nodes/nofm.md'])
    expect(result.addedFiles).toEqual(['nodes/nofm.md', 'skills/demo/logo.png'])
    expect(result.binaryFiles).toEqual(['skills/demo/logo.png'])
    expect(result.counts.nodes.normalize).toBe(1)
    expect(result.skipped).toEqual([])
    // 二进制原样入库且字节未改；工作区干净
    expect(fs.readFileSync(path.join(proj, '.ocean', 'skills', 'demo', 'logo.png')).equals(png)).toBe(true)
    expect(git(proj, ['ls-files', '--', 'skills/demo'])).toBe('skills/demo/logo.png')
    expect(git(proj, ['status', '--porcelain', '-uall'])).toBe('')

    const again = JSON.parse(run(proj, ['review', 'sync', '--apply', '--json']).stdout)
    expect(again).toMatchObject({ success: true, changed: false, alreadySynced: true, syncState: 'synced', normalizedFiles: [], addedFiles: [] })
    expect(again.commitHash).toBeUndefined()
  })

  it('混合沙盒（二进制 + 文本新增 + 已跟踪改动）：--apply 后 git status 为空，随后 node update 能成功入队', () => {
    // 已跟踪改动
    writeAsset(proj, 'nodes/a.md', '---\nname: a\ntype: business\n---\n\n手工覆盖\n')
    // 文本新增 + 二进制新增
    writeAsset(proj, 'nodes/nofm.md', '# 无 frontmatter\n')
    fs.mkdirSync(path.join(proj, '.ocean', 'skills', 'demo', 'instance'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ocean', 'skills', 'demo', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeAsset(proj, 'skills/demo/SKILL.md', '---\nname: demo\n---\n\n技能\n')
    // instance 段：sync 不提交（与 isSnapshotRelPath 对齐），也不影响后续入队
    writeAsset(proj, 'skills/demo/instance/state.json', '{"runtime":true}\n')

    const applied = run(proj, ['review', 'sync', '--apply'])
    expect(applied.code, applied.stderr).toBe(0)
    expect(applied.stdout).toContain('原样入库的非文本文件（不补审核标记）: 1 个')
    expect(applied.stdout).toContain('skills/demo/instance/state.json（instance 段）')

    // 仓库里只剩 instance 段未跟踪（.review.json / .DS_Store 不会出现）
    expect(git(proj, ['status', '--porcelain', '-uall'])).toBe('?? skills/demo/instance/state.json')
    expect(git(proj, ['ls-files', '--', 'skills/demo']).split('\n').sort()).toEqual([
      'skills/demo/SKILL.md',
      'skills/demo/logo.png',
    ])

    // 随后编辑能成功入队（工作区有未跟踪/未提交文件不再拦入队）
    const updated = run(proj, ['node', 'update', 'a', '--content', '同步之后的新内容'])
    expect(updated.code, updated.stderr).toBe(0)
    expect(updated.stdout).toContain('queued nodes/a/')
  })

  it('仅含二进制 + 文本的沙盒：--apply 后 git status --short -uall 为空', () => {
    writeAsset(proj, 'nodes/a.md', '---\nname: a\ntype: business\n---\n\n覆盖\n')
    writeAsset(proj, 'nodes/nofm.md', '# 无 frontmatter\n')
    fs.mkdirSync(path.join(proj, '.ocean', 'skills', 'demo'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.ocean', 'skills', 'demo', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    writeAsset(proj, 'skills/demo/SKILL.md', '---\nname: demo\n---\n\n技能\n')
    fs.writeFileSync(path.join(proj, '.ocean', 'skills', 'demo', 'legacy.md'), Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0xff]))

    const applied = run(proj, ['review', 'sync', '--apply'])
    expect(applied.code, applied.stderr).toBe(0)
    expect(git(proj, ['status', '--short', '-uall'])).toBe('')
    expect(git(proj, ['ls-files', '--', 'skills/demo']).split('\n').sort()).toEqual([
      'skills/demo/SKILL.md',
      'skills/demo/legacy.md',
      'skills/demo/logo.png',
    ])
    // 没有新增待审条目
    const pending = JSON.parse(run(proj, ['review', 'list', '--json']).stdout)
    expect(pending).toEqual([])
  })

  it('旧待审条目在同步后被官方列表标 stale，且队列条目原样', () => {
    const queued = run(proj, ['node', 'update', 'a', '--content', '待审内容'])
    expect(queued.code, queued.stderr).toBe(0)
    const ts = /queued nodes\/a\/(\d+)/.exec(queued.stdout)?.[1]
    expect(ts).toBeTruthy()
    const entryFile = path.join(proj, '.ocean', 'reviewQueue', 'nodes', 'a', String(ts), 'a.md')
    const entryBefore = fs.readFileSync(entryFile, 'utf-8')

    // 线上 nodes/a.md 被手工改动（未提交）
    writeAsset(proj, 'nodes/a.md', '---\nname: a\ntype: business\n---\n\n手工覆盖\n')

    const dry = run(proj, ['review', 'sync', '--json'])
    expect(JSON.parse(dry.stdout).stalePending).toBe(1)

    const applied = run(proj, ['review', 'sync', '--apply', '--json'])
    expect(applied.code, applied.stderr).toBe(0)
    const result = JSON.parse(applied.stdout)
    expect(result.stalePending).toBe(1)

    const list = JSON.parse(run(proj, ['review', 'list', '--json']).stdout)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ kind: 'nodes', name: 'a', timestamp: ts, stale: true })
    expect(fs.readFileSync(entryFile, 'utf-8')).toBe(entryBefore)
  })

  it('失败退出码非 0 且原样打印错误（未托管）', () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-sync-bare-'))
    try {
      writeAsset(bare, 'nodes/x.md', '# x\n')
      const res = run(bare, ['review', 'sync'])
      expect(res.code).toBe(1)
      expect(res.stderr).toContain('尚未开启资产托管')
      expect(res.code).not.toBe(0)

      const resJson = run(bare, ['review', 'sync', '--apply', '--json'])
      expect(resJson.code).toBe(1)
      expect(JSON.parse(resJson.stderr.trim())).toMatchObject({ error: expect.stringContaining('尚未开启资产托管') })
    } finally {
      fs.rmSync(bare, { recursive: true, force: true })
    }
  })

  it('未知子命令的报错里列出 sync', () => {
    const res = run(proj, ['review', 'nope'])
    expect(res.code).toBe(2)
    expect(res.stderr).toContain('sync')
  })
})
