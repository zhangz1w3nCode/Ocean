import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { ABSENT_ASSET_REF, headAssetRef, headAssetRefs, initReviewGit } from '../review-git'
import { enqueue, listQueue, readEntry } from '../review-queue'
import { approveEntry } from '../review-actions'
import { saveAsset } from '../asset-write'

/**
 * P1 回归：旧待审快照不得静默回退线上内容。
 *
 * 时序：同一资产连续两次编辑 → 队列 2 条待审（t1 旧、t2 新）→ 通过 t2 → 再通过 t1。
 * 修复前：t2 通过后 t1 已是唯一 pending，越序检查（只比同资产其它 pending）失效 → t1 也成功，
 * 线上内容被换回旧版本，只产生一条普通 commit。
 * 修复后：入队时记录的 baseRef 与线上当前 HEAD 标识不一致 → 直接拒绝，--force 才放行。
 */

const tmpRoots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-baseref-'))
  tmpRoots.push(root)
  return root
}

const seedNode = (root: string, name: string, content: string): void => {
  fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
  fs.writeFileSync(path.join(root, '.ocean', 'nodes', `${name}.md`), content, 'utf-8')
}

const managedRoot = (): string => {
  const root = tmpRoot()
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  expect(initReviewGit(root).success).toBe(true)
  return root
}

const liveNode = (root: string, name: string): string =>
  fs.readFileSync(path.join(root, '.ocean', 'nodes', `${name}.md`), 'utf-8')

afterEach(() => {
  for (const root of tmpRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('baseRef 记录：入队时该资产在托管分支 HEAD 的标识', () => {
  it('单文件资产：已有线上版本时记录 blob SHA，目录型资产记录 tree SHA', () => {
    const root = tmpRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    const skillDir = path.join(root, '.ocean', 'skills', 'demo')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo\n---\n\n正文\n', 'utf-8')
    expect(initReviewGit(root).success).toBe(true)

    const nodeEntry = readEntry(root, 'nodes', 'a', enqueue(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv2\n' }],
    }).timestamp!)!
    expect(nodeEntry.baseRef).toBe(headAssetRef(root, 'nodes', 'a').ref)
    expect(nodeEntry.baseRef).toMatch(/^[0-9a-f]{40}$/)

    const skillEntry = readEntry(root, 'skills', 'demo', enqueue(root, {
      kind: 'skills',
      name: 'demo',
      files: [{ relPath: 'SKILL.md', content: '---\nname: demo\n---\n\n改过\n' }],
    }).timestamp!)!
    expect(skillEntry.baseRef).toBe(headAssetRef(root, 'skills', 'demo').ref)
    expect(skillEntry.baseRef).toMatch(/^[0-9a-f]{40}$/)
    // tree 与 blob 是两种对象，同一份内容也不会撞上
    expect(skillEntry.baseRef).not.toBe(nodeEntry.baseRef)
  })

  it('首次创建（HEAD 里没有该资产）记录固定值 absent，而不是 null/空值', () => {
    const root = managedRoot()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '新建',
      files: [{ relPath: '新建.md', content: '---\nname: 新建\n---\n\n正文\n' }],
    }).timestamp!
    const entry = readEntry(root, 'nodes', '新建', ts)!
    expect(entry.baseRef).toBe(ABSENT_ASSET_REF)
    expect(headAssetRef(root, 'nodes', '新建').ref).toBe(ABSENT_ASSET_REF)

    // absent 的快照照常能通过（首次创建不是「过时」）
    expect(listQueue(root, 'pending')[0].stale).toBe(false)
    expect(approveEntry(root, 'nodes', '新建', ts).success).toBe(true)
  })

  it('未托管时入队不写 baseRef（走原逻辑，不误判为过时）', () => {
    const root = tmpRoot()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: 'n',
      files: [{ relPath: 'n.md', content: '---\nname: n\n---\n' }],
    }).timestamp!
    const entry = readEntry(root, 'nodes', 'n', ts)!
    expect(entry.baseRef).toBeUndefined()
    // 未托管：批量基线读不到 → 不标过时（不误报）
    expect(listQueue(root, 'pending')[0].stale).toBe(false)
    expect(headAssetRefs(root, [{ kind: 'nodes', name: 'n' }]).error).toBeTruthy()
  })
})

describe('P1 越序通过：先过新快照、再过旧快照必须被拒', () => {
  it('单文件资产：通过新快照后线上前进，旧快照被拒且提示回退与 --force', () => {
    const root = tmpRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    expect(initReviewGit(root).success).toBe(true)

    const t1 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv2\n' }] }).timestamp!
    const t2 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv3\n' }] }).timestamp!
    expect(Number(t2)).toBeGreaterThan(Number(t1))

    // 通过较新的：线上 = v3
    expect(approveEntry(root, 'nodes', 'a', t2).success).toBe(true)
    expect(liveNode(root, 'a')).toContain('v3')

    // 再通过较旧的：必须被拒（此时 t1 已是唯一 pending，越序检查看不出问题）
    const blocked = approveEntry(root, 'nodes', 'a', t1)
    expect(blocked.success).toBe(false)
    expect(blocked.error).toContain('回退')
    expect(blocked.error).toContain('--force')
    expect(blocked.error).toContain('该待审快照入队时基于')
    // 线上没有被动过
    expect(liveNode(root, 'a')).toContain('v3')

    // --force 是显式逃生口：放行，并在结果里标明是强制的、放过了什么
    const forced = approveEntry(root, 'nodes', 'a', t1, { force: true })
    expect(forced.success).toBe(true)
    expect(forced.forced).toBe(true)
    expect((forced.forcedOverrides || []).join('')).toContain('回退')
    expect(liveNode(root, 'a')).toContain('v2')
  })

  it('首次创建两条快照：先过新的、再过旧的同样被拒（absent → blob）', () => {
    const root = managedRoot()
    const t1 = saveAsset(root, { kind: 'nodes', name: 'brand', files: [{ relPath: 'brand.md', content: '---\nname: brand\n---\n\n第一版\n' }] }).timestamp!
    const t2 = saveAsset(root, { kind: 'nodes', name: 'brand', files: [{ relPath: 'brand.md', content: '---\nname: brand\n---\n\n第二版\n' }] }).timestamp!

    expect(approveEntry(root, 'nodes', 'brand', t2).success).toBe(true)
    expect(liveNode(root, 'brand')).toContain('第二版')

    const blocked = approveEntry(root, 'nodes', 'brand', t1)
    expect(blocked.success).toBe(false)
    expect(blocked.error).toContain('回退')
    expect(blocked.error).toContain('HEAD 中尚不存在该资产')
    expect(liveNode(root, 'brand')).toContain('第二版')
  })

  it('目录型资产：tree hash 比对同样拦住旧快照（含子目录文件）', () => {
    const root = tmpRoot()
    const skillDir = path.join(root, '.ocean', 'skills', 'demo')
    fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo\n---\n\nv1\n', 'utf-8')
    fs.writeFileSync(path.join(skillDir, 'scripts', 'a.mjs'), 'export const a = 1\n', 'utf-8')
    expect(initReviewGit(root).success).toBe(true)

    const t1 = saveAsset(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: demo\n---\n\nv2\n' },
        { relPath: 'scripts/a.mjs', content: 'export const a = 2\n' },
      ],
    }).timestamp!
    const t2 = saveAsset(root, {
      kind: 'skills',
      name: 'demo',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: demo\n---\n\nv3\n' },
        { relPath: 'scripts/a.mjs', content: 'export const a = 3\n' },
      ],
    }).timestamp!

    expect(approveEntry(root, 'skills', 'demo', t2).success).toBe(true)
    expect(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8')).toContain('v3')

    const blocked = approveEntry(root, 'skills', 'demo', t1)
    expect(blocked.success).toBe(false)
    expect(blocked.error).toContain('回退')
    expect(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8')).toContain('v3')
    expect(fs.readFileSync(path.join(skillDir, 'scripts', 'a.mjs'), 'utf-8')).toBe('export const a = 3\n')

    expect(approveEntry(root, 'skills', 'demo', t1, { force: true }).success).toBe(true)
    expect(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8')).toContain('v2')
    expect(fs.readFileSync(path.join(skillDir, 'scripts', 'a.mjs'), 'utf-8')).toBe('export const a = 2\n')
  })

  it('其它资产通过导致 HEAD 前进，不影响本资产快照的合法性（只比对资产自己的标识）', () => {
    const root = tmpRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    seedNode(root, 'b', '---\nname: b\n---\n\nb1\n')
    expect(initReviewGit(root).success).toBe(true)

    const ta = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\na2\n' }] }).timestamp!
    const tb = saveAsset(root, { kind: 'nodes', name: 'b', files: [{ relPath: 'b.md', content: '---\nname: b\n---\n\nb2\n' }] }).timestamp!

    expect(approveEntry(root, 'nodes', 'b', tb).success).toBe(true)
    // b 的提交让 HEAD 前进，但 a 的 blob 没变 → a 的快照仍然可以正常通过
    expect(approveEntry(root, 'nodes', 'a', ta).success).toBe(true)
    expect(liveNode(root, 'a')).toContain('a2')
  })
})

describe('旧条目兼容：没有 baseRef 的队列条目走原逻辑', () => {
  it('删掉 .review.json 里的 baseRef 后仍能正常通过（不因缺字段报错）', () => {
    const root = tmpRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    expect(initReviewGit(root).success).toBe(true)

    const t1 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv2\n' }] }).timestamp!
    const t2 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv3\n' }] }).timestamp!
    expect(approveEntry(root, 'nodes', 'a', t2).success).toBe(true)

    // 模拟升级前入队的旧条目：把基线字段整条去掉
    const metaPath = path.join(root, '.ocean', 'reviewQueue', 'nodes', 'a', t1, '.review.json')
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>
    delete meta.baseRef
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf-8')
    expect(readEntry(root, 'nodes', 'a', t1)!.baseRef).toBeUndefined()

    // 旧条目不做基线校验：照原逻辑通过（越序检查也不拦，因为 t2 已不是 pending）
    const legacy = approveEntry(root, 'nodes', 'a', t1)
    expect(legacy.success).toBe(true)
    expect(legacy.forced).toBeUndefined()
    expect(liveNode(root, 'a')).toContain('v2')
  })

  it('旧条目仍在时，越序检查照旧生效（两条都未通过 → 拦住旧的那条）', () => {
    const root = tmpRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    expect(initReviewGit(root).success).toBe(true)
    const t1 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv2\n' }] }).timestamp!
    const t2 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv3\n' }] }).timestamp!

    const metaPath = path.join(root, '.ocean', 'reviewQueue', 'nodes', 'a', t1, '.review.json')
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>
    delete meta.baseRef
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf-8')

    const blocked = approveEntry(root, 'nodes', 'a', t1)
    expect(blocked.success).toBe(false)
    expect(blocked.error).toContain(t2)
    expect(liveNode(root, 'a')).toContain('v1')
  })
})

describe('桌面端「已过时」标识：listQueue 标注与 approve 拦截同一判定', () => {
  it('先过新快照后，旧条目 stale=true，新条目（已删）不再出现', () => {
    const root = tmpRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    expect(initReviewGit(root).success).toBe(true)
    const t1 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv2\n' }] }).timestamp!
    const t2 = saveAsset(root, { kind: 'nodes', name: 'a', files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\nv3\n' }] }).timestamp!

    // 两条都未通过时都不算过时（基线仍是入队时的 HEAD）
    expect(listQueue(root, 'pending').map((e) => e.stale)).toEqual([false, false])

    expect(approveEntry(root, 'nodes', 'a', t2).success).toBe(true)
    const pending = listQueue(root, 'pending')
    expect(pending).toHaveLength(1)
    expect(pending[0].timestamp).toBe(t1)
    expect(pending[0].stale).toBe(true)
  })

  it('批量基线一次算完：与单条 headAssetRef 逐个比对结果一致（含特殊的 [] 资产名）', () => {
    const root = tmpRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    // 知识名允许 /，且可以带 glob 字符：批量 pathspec 必须按字面量匹配
    fs.mkdirSync(path.join(root, '.ocean', 'knowledges', 'dom'), { recursive: true })
    fs.writeFileSync(
      path.join(root, '.ocean', 'knowledges', 'dom', 'we[ird].md'),
      '---\nname: we[ird]\n---\n',
      'utf-8',
    )
    const skillDir = path.join(root, '.ocean', 'skills', 'demo')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo\n---\n', 'utf-8')
    expect(initReviewGit(root).success).toBe(true)

    const assets = [
      { kind: 'nodes' as const, name: 'a' },
      { kind: 'knowledges' as const, name: 'dom/we[ird]' },
      { kind: 'skills' as const, name: 'demo' },
      { kind: 'nodes' as const, name: '不存在' },
    ]
    const batch = headAssetRefs(root, assets).refs!
    for (const asset of assets) {
      expect(batch.get(`${asset.kind}/${asset.name}`)).toBe(headAssetRef(root, asset.kind, asset.name).ref)
    }
    expect(batch.get('nodes/不存在')).toBe(ABSENT_ASSET_REF)
  })
})