import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { assetVersionDiff } from '../review-diff'

/**
 * `ocean diff` 的 core 层：真实 tmp git 仓库 + 两个已通过版本之间的比较。
 *
 * 与 reviewEntryDiff（待审 vs 线上）刻意分开断言：这里只有 git 历史，没有审核队列。
 */

const REPO = (root: string): string => path.join(root, '.ocean')

const tmpDirs: string[] = []

afterEach(() => {
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

function git(root: string, args: string[]): string {
  return execFileSync('git', ['-C', REPO(root), ...args], { encoding: 'utf-8' })
}

// 把当前工作区全部纳入提交（-f：测试要能把 instance/ 这类被 .gitignore 挡住的路径也提交进去）
function commitAll(root: string, message: string): void {
  git(root, ['add', '-A', '-f', '.'])
  git(root, ['-c', 'user.email=ocean@local', '-c', 'user.name=Ocean', 'commit', '-q', '-m', message])
}

function setupRepo(withGitignore: boolean = false): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-vdiff-'))
  tmpDirs.push(root)
  fs.mkdirSync(REPO(root), { recursive: true })
  git(root, ['init', '-q', '-b', 'ocean-assets'])
  if (withGitignore) {
    // 与 initReviewGit 的白名单一致：instance/ 被忽略，只有 -f 才进得去
    fs.writeFileSync(
      path.join(REPO(root), '.gitignore'),
      '*\n!*/\n!.gitignore\n!nodes/**\n!skills/**\n!workflows/**\nworkflows/*/instance/\n',
    )
  }
  return root
}

function write(root: string, rel: string, content: string | Buffer): void {
  const full = path.join(REPO(root), rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

const approvedNode = (name: string, description: string, body: string, reviewedAt: string): string =>
  `---\nname: ${name}\ndescription: ${description}\nreviewStatus: approved\nreviewedAt: ${reviewedAt}\n---\n\n${body}\n`

describe('assetVersionDiff：两个已通过版本之间（单文件资产）', () => {
  it('两次提交 → 逐文件 unified diff；正文 + 真实元信息都在，审核字段剥净并提示', () => {
    const root = setupRepo()
    write(root, 'nodes/a.md', approvedNode('a', '说明 v1', 'v1 正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')
    write(root, 'nodes/a.md', approvedNode('a', '说明 v2', 'v2 正文', '2026-02-02T00:00:00.000Z'))
    commitAll(root, 'v2')

    const res = assetVersionDiff(root, 'nodes', 'a', 'HEAD~1', 'HEAD')
    expect(res.success).toBe(true)
    // 返回解析后的完整 SHA，不是用户输入的 ref
    expect(res.from).toMatch(/^[0-9a-f]{40}$/)
    expect(res.to).toMatch(/^[0-9a-f]{40}$/)
    expect(res.from).not.toBe(res.to)
    expect(res.files).toHaveLength(1)
    expect(res.files[0]).toMatchObject({ relPath: 'a.md', status: 'M', binary: false })
    expect(res.files[0].adds).toBeGreaterThan(0)
    expect(res.files[0].dels).toBeGreaterThan(0)
    expect(res.files[0].diff).toContain('--- a/a.md')
    expect(res.files[0].diff).toContain('+++ b/a.md')
    expect(res.files[0].diff).toContain('@@')
    expect(res.files[0].diff).toContain('-v1 正文')
    expect(res.files[0].diff).toContain('+v2 正文')
    expect(res.files[0].diff).toContain('-description: 说明 v1')
    expect(res.files[0].diff).toContain('+description: 说明 v2')
    expect(res.files[0].diff).not.toContain('reviewStatus')
    expect(res.files[0].diff).not.toContain('reviewedAt')
    expect(res.note).toContain('已忽略审核字段')
  })

  it('只改 description：差异必须保留（不能整段剥 frontmatter）', () => {
    const root = setupRepo()
    write(root, 'nodes/a.md', approvedNode('a', '旧说明', '同一段正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')
    write(root, 'nodes/a.md', approvedNode('a', '新说明', '同一段正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v2')

    const res = assetVersionDiff(root, 'nodes', 'a', 'HEAD~1', 'HEAD')
    expect(res.success).toBe(true)
    expect(res.files).toHaveLength(1)
    expect(res.files[0].diff).toContain('-description: 旧说明')
    expect(res.files[0].diff).toContain('+description: 新说明')
    expect(res.files[0].diff).not.toContain('reviewStatus')
    // 只改了一行元信息：不能把正文也标成差异（adds/dels 各 1）
    expect(res.files[0].adds).toBe(1)
    expect(res.files[0].dels).toBe(1)
  })

  it('只改审核字段：内容差异为零，但给出剥字段提示', () => {
    const root = setupRepo()
    write(root, 'nodes/a.md', approvedNode('a', '说明', '正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')
    write(root, 'nodes/a.md', approvedNode('a', '说明', '正文', '2026-09-09T00:00:00.000Z'))
    commitAll(root, 'v2')

    const res = assetVersionDiff(root, 'nodes', 'a', 'HEAD~1', 'HEAD')
    expect(res.success).toBe(true)
    expect(res.files).toEqual([])
    expect(res.note).toContain('已忽略审核字段')
  })

  it('同一次提交自比：无差异，且不提示剥字段（逐字节相同，没有东西被隐藏）', () => {
    const root = setupRepo()
    write(root, 'nodes/a.md', approvedNode('a', '说明', '正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')

    const res = assetVersionDiff(root, 'nodes', 'a', 'HEAD', 'HEAD')
    expect(res.success).toBe(true)
    expect(res.from).toBe(res.to)
    expect(res.files).toEqual([])
    expect(res.note).toBeUndefined()
  })

  it('带 domain 子目录的知识：relPath 保留层级（domain/name.md）', () => {
    const root = setupRepo()
    write(root, 'knowledges/ops/巡检.md', approvedNode('巡检', '说明', 'v1', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')
    write(root, 'knowledges/ops/巡检.md', approvedNode('巡检', '说明', 'v2', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v2')

    const res = assetVersionDiff(root, 'knowledges', 'ops/巡检', 'HEAD~1', 'HEAD')
    expect(res.success).toBe(true)
    expect(res.files).toHaveLength(1)
    expect(res.files[0].relPath).toBe('ops/巡检.md')
    expect(res.files[0].diff).toContain('--- a/ops/巡检.md')
    expect(res.files[0].diff).toContain('+v2')
  })

  it('新增资产 A / 反向 D（缺失侧按空内容比较）', () => {
    const root = setupRepo()
    write(root, 'nodes/a.md', approvedNode('a', '说明', 'v1', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')
    write(root, 'nodes/b.md', approvedNode('b', '新增', 'b 正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v2')

    const added = assetVersionDiff(root, 'nodes', 'b', 'HEAD~1', 'HEAD')
    expect(added.success).toBe(true)
    expect(added.files).toHaveLength(1)
    expect(added.files[0].status).toBe('A')
    expect(added.files[0].dels).toBe(0)
    expect(added.files[0].adds).toBeGreaterThan(0)
    expect(added.files[0].diff).toContain('+b 正文')

    const deleted = assetVersionDiff(root, 'nodes', 'b', 'HEAD', 'HEAD~1')
    expect(deleted.success).toBe(true)
    expect(deleted.files[0].status).toBe('D')
    expect(deleted.files[0].adds).toBe(0)
    expect(deleted.files[0].dels).toBeGreaterThan(0)
    expect(deleted.files[0].diff).toContain('-b 正文')
  })

  it('--context 生效：0 时 hunk 头带显式行数且不带上下文行', () => {
    const root = setupRepo()
    const long = Array.from({ length: 20 }, (_, i) => `行 ${i + 1}`).join('\n')
    write(root, 'nodes/a.md', approvedNode('a', '说明', long, '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')
    write(root, 'nodes/a.md', approvedNode('a', '说明', long.replace('行 10', '行 10 改了'), '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v2')

    const wide = assetVersionDiff(root, 'nodes', 'a', 'HEAD~1', 'HEAD')
    expect(wide.files[0].diff).toContain('行 9')

    const narrow = assetVersionDiff(root, 'nodes', 'a', 'HEAD~1', 'HEAD', { context: 0 })
    expect(narrow.files[0].diff).toMatch(/@@ -\d+,1 \+\d+,1 @@/)
    expect(narrow.files[0].diff).not.toContain('行 9')
    expect(narrow.files[0].diff).toContain('-行 10')
    expect(narrow.files[0].diff).toContain('+行 10 改了')
  })
})

describe('assetVersionDiff：目录型资产', () => {
  it('逐文件产出 M / A / D，且运行期 instance/ 不出现', () => {
    const root = setupRepo(true)
    write(root, 'workflows/wf1/WORKFLOW.md', '---\nname: wf1\n---\n\n旧流程\n')
    write(root, 'workflows/wf1/meta-data/flow.json', '{"nodes":[]}\n')
    write(root, 'workflows/wf1/instance/run-1/state.json', '{"step":1}\n')
    commitAll(root, 'v1')

    write(root, 'workflows/wf1/WORKFLOW.md', '---\nname: wf1\n---\n\n新流程\n')
    fs.rmSync(path.join(REPO(root), 'workflows/wf1/meta-data/flow.json'))
    write(root, 'workflows/wf1/scripts/new.mjs', 'export const a = 1\n')
    write(root, 'workflows/wf1/instance/run-1/state.json', '{"step":2}\n')
    commitAll(root, 'v2')

    const res = assetVersionDiff(root, 'workflows', 'wf1', 'HEAD~1', 'HEAD')
    expect(res.success).toBe(true)
    const byPath = new Map(res.files.map((f) => [f.relPath, f]))
    expect([...byPath.keys()].sort()).toEqual(['WORKFLOW.md', 'meta-data/flow.json', 'scripts/new.mjs'])
    expect(byPath.get('WORKFLOW.md')!.status).toBe('M')
    expect(byPath.get('WORKFLOW.md')!.diff).toContain('+新流程')
    expect(byPath.get('scripts/new.mjs')!.status).toBe('A')
    expect(byPath.get('scripts/new.mjs')!.diff).toContain('+export const a = 1')
    expect(byPath.get('meta-data/flow.json')!.status).toBe('D')
    expect(byPath.get('meta-data/flow.json')!.diff).toContain('-{"nodes":[]}')
    // instance/ 一个都不能出现（哪怕是变更过的）
    expect(res.files.some((f) => f.relPath.includes('instance'))).toBe(false)
  })

  it('二进制文件只标记 binary，不产 diff；未改动的二进制不列', () => {
    const root = setupRepo()
    write(root, 'skills/demo/SKILL.md', '---\nname: demo\n---\n\n正文\n')
    write(root, 'skills/demo/assets/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))
    write(root, 'skills/demo/assets/keep.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02]))
    commitAll(root, 'v1')
    write(root, 'skills/demo/assets/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]))
    commitAll(root, 'v2')

    const res = assetVersionDiff(root, 'skills', 'demo', 'HEAD~1', 'HEAD')
    expect(res.success).toBe(true)
    expect(res.files).toHaveLength(1)
    expect(res.files[0]).toMatchObject({
      relPath: 'assets/logo.png',
      status: 'M',
      binary: true,
      adds: 0,
      dels: 0,
      diff: '',
    })
  })
})

describe('assetVersionDiff：错误路径', () => {
  it('未托管 → 需开启资产托管后才有版本历史', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-vdiff-none-'))
    tmpDirs.push(root)
    fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
    const res = assetVersionDiff(root, 'nodes', 'a', 'HEAD~1', 'HEAD')
    expect(res.success).toBe(false)
    expect(res.error).toContain('需开启资产托管后才有版本历史')
    expect(res.files).toEqual([])
  })

  it('非法 ref（--from / --to）→ 明确报错', () => {
    const root = setupRepo()
    write(root, 'nodes/a.md', approvedNode('a', '说明', '正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')

    const badFrom = assetVersionDiff(root, 'nodes', 'a', 'no-such-ref', 'HEAD')
    expect(badFrom.success).toBe(false)
    expect(badFrom.error).toContain('非法的 --from 引用: no-such-ref')

    const badTo = assetVersionDiff(root, 'nodes', 'a', 'HEAD', 'no-such-ref')
    expect(badTo.success).toBe(false)
    expect(badTo.error).toContain('非法的 --to 引用: no-such-ref')

    // 以 - 开头的值会被 git 当选项，必须在进 git 之前就拦住
    const dash = assetVersionDiff(root, 'nodes', 'a', '-p', 'HEAD')
    expect(dash.success).toBe(false)
    expect(dash.error).toContain('非法的 --from 引用')
  })

  it('资产在两个版本里都不存在 → 报错并指路 review list --status approved', () => {
    const root = setupRepo()
    write(root, 'nodes/a.md', approvedNode('a', '说明', '正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')
    // 第二次提交必须真有内容，否则 git 拒绝空提交
    write(root, 'nodes/b.md', approvedNode('b', '说明', '正文', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v2')

    const res = assetVersionDiff(root, 'nodes', '不存在', 'HEAD~1', 'HEAD')
    expect(res.success).toBe(false)
    expect(res.error).toContain('两个版本里都不存在')
    expect(res.error).toContain('ocean review list --status approved')
  })

  it('非法资产类型 / 非法资产名 → 报错', () => {
    const root = setupRepo()
    const badKind = assetVersionDiff(root, 'tasks' as any, 'a', 'HEAD~1', 'HEAD')
    expect(badKind.success).toBe(false)
    expect(badKind.error).toContain('未知资产类型: tasks')

    const badName = assetVersionDiff(root, 'nodes', '../a', 'HEAD~1', 'HEAD')
    expect(badName.success).toBe(false)
    expect(badName.error).toContain('非法资产名')
  })

  it('短 SHA 与 tag 都能解析成同一次提交', () => {
    const root = setupRepo()
    write(root, 'nodes/a.md', approvedNode('a', '说明', 'v1', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v1')
    git(root, ['tag', 'v1-tag'])
    const shortSha = git(root, ['rev-parse', '--short', 'HEAD']).trim()
    write(root, 'nodes/a.md', approvedNode('a', '说明', 'v2', '2026-01-01T00:00:00.000Z'))
    commitAll(root, 'v2')

    const byTag = assetVersionDiff(root, 'nodes', 'a', 'v1-tag', 'HEAD')
    const byShort = assetVersionDiff(root, 'nodes', 'a', shortSha, 'HEAD')
    expect(byTag.success).toBe(true)
    expect(byShort.success).toBe(true)
    expect(byTag.from).toBe(byShort.from)
    expect(byTag.files[0].diff).toBe(byShort.files[0].diff)
  })
})