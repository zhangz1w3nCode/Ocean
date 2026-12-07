import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { initReviewGit } from '../review-git'
import { approveEntry } from '../review-actions'
import { listQueue, readEntry } from '../review-queue'
import { saveAsset } from '../asset-write'
import * as node from '../node'
import * as skill from '../skill'

/**
 * owner 决策「无内容变更的保存不入队」的行为回归。
 *
 * 口径与 `ocean review diff` 一致：剥离审核字段（reviewStatus / reviewedAt / reviewReason）
 * 后逐文件比较；完全相同就不建快照。否则「打开已通过资产、什么都不改直接保存」会入队，
 * 通过后留下一条只改 reviewStatus 的空提交。
 *
 * 全部落在真实 tmp 项目 + 真实 git 仓库（不 mock git），断言用户能观察到的结果。
 * 注意：托管仓库的基线提交包含种子文件，所以必须「先写线上种子、再 initReviewGit」，
 * 否则未跟踪文件会让 alignToBranchHead 中止入队。
 */

const tmpRoots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-noop-'))
  tmpRoots.push(root)
  return root
}

const livePath = (root: string, ...segments: string[]): string =>
  path.join(root, '.ocean', ...segments)

const readLive = (root: string, ...segments: string[]): string =>
  fs.readFileSync(livePath(root, ...segments), 'utf-8')

const writeLive = (root: string, segments: string[], content: string): void => {
  const target = livePath(root, ...segments)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content, 'utf-8')
}

const seedNode = (root: string, name: string, content: string): void =>
  writeLive(root, ['nodes', `${name}.md`], content)

const seedSkill = (root: string, name: string, files: Record<string, string>): void => {
  for (const [relPath, content] of Object.entries(files)) {
    writeLive(root, ['skills', name, ...relPath.split('/')], content)
  }
}

const seedWorkflow = (root: string, name: string, md: string, flowJson: string): void => {
  writeLive(root, ['workflows', name, 'WORKFLOW.md'], md)
  writeLive(root, ['workflows', name, 'meta-data', 'flow.json'], flowJson)
}

// 种子写完后开启托管（基线提交 = 种子内容）
const managed = (seed: (root: string) => void = () => {}): string => {
  const root = tmpRoot()
  seed(root)
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  expect(initReviewGit(root).success).toBe(true)
  return root
}

// 把「线上当前内容」原样当快照提交（= 用户打开已通过资产、什么都不改就保存）
const saveLiveAsIs = (root: string, kind: 'nodes' | 'skills' | 'workflows', name: string) => {
  const base = kind === 'nodes' ? livePath(root, 'nodes') : livePath(root, kind, name)
  const files: Array<{ relPath: string; content: string }> = []
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name === '.review.json') continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      const relPath = path.relative(base, full).split(path.sep).join('/')
      files.push({ relPath, content: fs.readFileSync(full, 'utf-8') })
    }
  }
  walk(base)
  return saveAsset(root, { kind, name, files, source: 'update' })
}

afterEach(() => {
  for (const root of tmpRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('无内容变更的保存不入队（剥离审核字段后逐文件相同）', () => {
  it('单文件资产：原样再保存一次 → unchanged、队列 0 条、线上不变', () => {
    const root = managed((r) => seedNode(r, 'a', '---\nname: a\n---\n\nv0\n'))

    const t1 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv1\n' }] })
    expect(t1.queued).toBe(true)
    expect(approveEntry(root, 'nodes', 'a', t1.timestamp!).success).toBe(true)
    const approved = readLive(root, 'nodes', 'a.md')
    expect(approved).toContain('reviewStatus: approved')
    expect(listQueue(root, 'pending')).toHaveLength(0)

    // 打开已通过资产、什么都不改直接保存（编辑器读到的就是带审核字段的原文）
    const noop = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: approved }] })
    expect(noop.success).toBe(true)
    expect(noop.queued).toBe(false)
    expect(noop.unchanged).toBe(true)
    expect(noop.timestamp).toBeUndefined()
    expect(listQueue(root, 'pending')).toHaveLength(0)
    // 线上内容一个字节都没动
    expect(readLive(root, 'nodes', 'a.md')).toBe(approved)
  })

  it('只改审核字段（reviewStatus 等）同样是无差异：不入队', () => {
    const root = managed((r) => seedNode(r, 'a', '---\nname: a\n---\n\nv0\n'))
    const t1 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv1\n' }] })
    expect(t1.queued).toBe(true)
    expect(approveEntry(root, 'nodes', 'a', t1.timestamp!).success).toBe(true)

    // 三个审核字段全不一样，正文与其它 frontmatter 相同
    const onlyReviewFields = '---\nname: a\nreviewStatus: pending\nreviewedAt: 1999-01-01T00:00:00.000Z\nreviewReason: 换个状态\n---\n\nv1\n'
    const res = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: onlyReviewFields }] })
    expect(res.unchanged).toBe(true)
    expect(res.queued).toBe(false)
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })

  it('有真实变更仍入队（正文、以及 frontmatter 里的非审核字段）', () => {
    const root = managed((r) => seedNode(r, 'a', '---\nname: a\ndescription: 原描述\n---\n\nv0\n'))
    const t1 = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\ndescription: 原描述\n---\n\nv1\n' }],
    })
    expect(t1.queued).toBe(true)
    expect(approveEntry(root, 'nodes', 'a', t1.timestamp!).success).toBe(true)
    const approved = readLive(root, 'nodes', 'a.md')

    // 正文变化
    const body = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: approved.replace('v1', 'v2') }],
    })
    expect(body.queued).toBe(true)
    expect(body.unchanged).toBeUndefined()
    expect(listQueue(root, 'pending')).toHaveLength(1)
    expect(approveEntry(root, 'nodes', 'a', body.timestamp!).success).toBe(true)

    // 真实元信息变化（description）也不能被剥掉：必须入队
    const meta = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: readLive(root, 'nodes', 'a.md').replace('原描述', '新描述') }],
    })
    expect(meta.queued).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(1)
  })

  it('目录型资产（技能整目录）：原样再保存 → unchanged；删掉线上文件才算变更', () => {
    const root = managed((r) => seedSkill(r, 'demo', {
      'SKILL.md': '---\nname: demo\ndescription: d\n---\n\n正文\n',
      'scripts/a.mjs': 'export const a = 1\n',
      'references/ref.md': '# 参考资料\n',
    }))
    const files = [
      { relPath: 'SKILL.md', content: '---\nname: demo\ndescription: d\n---\n\n又改了一版\n' },
      { relPath: 'scripts/a.mjs', content: 'export const a = 2\n' },
      { relPath: 'references/ref.md', content: '# 参考资料\n' },
    ]
    const t1 = saveAsset(root, { kind: 'skills', name: 'demo', files })
    expect(t1.queued).toBe(true)
    expect(approveEntry(root, 'skills', 'demo', t1.timestamp!).success).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)

    // 整目录原样保存（编辑器把目录里的文件全读回来提交，SKILL.md 带 approved）
    const noop = saveLiveAsIs(root, 'skills', 'demo')
    expect(noop.success).toBe(true)
    expect(noop.queued).toBe(false)
    expect(noop.unchanged).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)

    // 只改 SKILL.md 的审核字段：仍然无差异
    const reviewOnly = saveAsset(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: readLive(root, 'skills', 'demo', 'SKILL.md').replace('reviewStatus: approved', 'reviewStatus: pending') },
        { relPath: 'scripts/a.mjs', content: 'export const a = 2\n' },
        { relPath: 'references/ref.md', content: '# 参考资料\n' },
      ],
    })
    expect(reviewOnly.unchanged).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)

    // replaceScopes 删掉一个线上文件 = 真实变更（文件删除不能被判成无差异）
    const deleted = saveAsset(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: readLive(root, 'skills', 'demo', 'SKILL.md') },
        { relPath: 'scripts/a.mjs', content: 'export const a = 2\n' },
      ],
      replaceScopes: ['scripts', 'references'],
    })
    expect(deleted.queued).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(1)
  })

  it('目录型资产（工作流 WORKFLOW.md + meta-data/flow.json）：原样再保存 → unchanged', () => {
    const flowJson = JSON.stringify({ id: 'wf-1', name: 'w1', nodes: [], edges: [] }, null, 2)
    const root = managed((r) => seedWorkflow(r, 'w1', '---\nname: w1\n---\n\n# w1 v1\n', flowJson))

    const t1 = saveAsset(root, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: '---\nname: w1\n---\n\n# w1 v2\n' },
        { relPath: 'meta-data/flow.json', content: flowJson },
      ],
    })
    expect(t1.queued).toBe(true)
    expect(approveEntry(root, 'workflows', 'w1', t1.timestamp!).success).toBe(true)

    const noop = saveLiveAsIs(root, 'workflows', 'w1')
    expect(noop.unchanged).toBe(true)
    expect(noop.queued).toBe(false)
    expect(listQueue(root, 'pending')).toHaveLength(0)

    // flow.json 变一个字节就入队（不是「只有 md 才算内容」）
    const changed = saveAsset(root, {
      kind: 'workflows',
      name: 'w1',
      files: [
        { relPath: 'WORKFLOW.md', content: readLive(root, 'workflows', 'w1', 'WORKFLOW.md') },
        { relPath: 'meta-data/flow.json', content: flowJson.replace('"w1"', '"w1-改"') },
      ],
    })
    expect(changed.queued).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(1)
  })

  it('未托管态不受影响：照旧直写、不入队、不标 unchanged', () => {
    const root = tmpRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    const res = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv1\n' }] })
    expect(res.success).toBe(true)
    expect(res.queued).toBe(false)
    expect(res.unchanged).toBeUndefined()
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })

  it('唯一差异是被跳过的非文本文件：不入队，但仍如实回报 skippedBinaryFiles', () => {
    const gbkBytes = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a])
    const root = managed((r) => {
      writeLive(r, ['skills', 'demo', 'SKILL.md'], '---\nname: demo\n---\n\n正文\n')
      // GBK 字节的 .md（非法 UTF-8）：内容永远不能当文本写回
      const gbkTarget = livePath(r, 'skills', 'demo', 'scripts', 'notes.md')
      fs.mkdirSync(path.dirname(gbkTarget), { recursive: true })
      fs.writeFileSync(gbkTarget, gbkBytes)
    })
    const gbkPath = livePath(root, 'skills', 'demo', 'scripts', 'notes.md')

    const res = saveAsset(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: demo\n---\n\n正文\n' },
        { relPath: 'scripts/notes.md', content: '\uFFFD\uFFFD\uFFFD\n' },
      ],
      replaceScopes: ['scripts'],
    })
    expect(res.success).toBe(true)
    expect(res.unchanged).toBe(true)
    expect(res.queued).toBe(false)
    expect(res.skippedBinaryFiles).toEqual(['scripts/notes.md'])
    expect(listQueue(root, 'pending')).toHaveLength(0)
    // 原 GBK 文件没被动过
    expect(fs.readFileSync(gbkPath).equals(gbkBytes)).toBe(true)
  })
})

/**
 * 生产路径的 noop：内容不是「把线上原文逐字节喂回」，而是经 create / update 各自的
 * 序列化器重新生成一次（P2-T5-6 的缺口：create 写 `\n${content}\n`、update 写
 * `normalizeBody(content) + '\n'`，只喂原文测不到序列化器之间的差异）。
 *
 * 边界：这里的内容**不带结尾换行**。带结尾换行时 create 会多写一个空行
 * （`…正文 v1\n\n` vs update 的 `…正文 v1\n`），仍会被判为有变更、仍入队 —— 那是
 * P2-T5-1，属于 create/update 的正文归一化口径，不在本次修复范围。
 */
describe('noop 走真实序列化器（create 序列化 → approve → update 序列化同一份内容）', () => {
  it('node：create(v1) → approve → update(v1) == unchanged，队列 0 条', () => {
    const root = managed()
    const created = node.create(root, 'a', 'v1')
    expect(created.success).toBe(true)
    expect(created.queued).toBe(true)
    expect(approveEntry(root, 'nodes', 'a', created.timestamp!).success).toBe(true)
    expect(readLive(root, 'nodes', 'a.md')).toContain('reviewStatus: approved')

    const again = node.update(root, 'a', 'v1')
    expect(again.success).toBe(true)
    expect(again.queued).toBe(false)
    expect(again.unchanged).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })

  it('skill：create(正文 v1) → approve → update(正文 v1) == unchanged，队列 0 条', () => {
    const root = managed()
    const created = skill.create(root, 'sk', '正文 v1', 'd')
    expect(created.success).toBe(true)
    expect(created.queued).toBe(true)
    expect(approveEntry(root, 'skills', 'sk', created.timestamp!).success).toBe(true)
    expect(readLive(root, 'skills', 'sk', 'SKILL.md')).toContain('reviewStatus: approved')

    const again = skill.update(root, 'sk', '正文 v1')
    expect(again.success).toBe(true)
    expect(again.queued).toBe(false)
    expect(again.unchanged).toBe(true)
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })
})
