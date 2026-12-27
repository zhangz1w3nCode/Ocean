import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { primaryAssetOf, scanAssets, walkAssetFiles } from '../asset-scan'

const roots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-asset-scan-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const write = (root: string, rel: string, content: string): void => {
  const abs = path.join(root, '.ocean', ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

describe('asset-scan', () => {
  it('primaryAssetOf 保持六类主文档约定，局部节点不是主文档', () => {
    expect(primaryAssetOf('nodes/a.md')).toEqual({ kind: 'nodes', name: 'a' })
    expect(primaryAssetOf('knowledges/domain/a.md')).toEqual({ kind: 'knowledges', name: 'domain/a' })
    expect(primaryAssetOf('skills/s/SKILL.md')).toEqual({ kind: 'skills', name: 's' })
    expect(primaryAssetOf('workflows/w/WORKFLOW.md')).toEqual({ kind: 'workflows', name: 'w' })
    expect(primaryAssetOf('workflows/w/nodes/local.md')).toBeNull()
    expect(primaryAssetOf('nodes/sub/a.md')).toBeNull()
  })

  it('枚举六类资产并读取 worktree 当前主文档与 flow.json，不读 git HEAD', () => {
    const root = tmpRoot()
    write(root, 'nodes/a.md', '---\nname: a\n---\n\nv1\n')
    write(root, 'resources/r.md', '---\nname: r\n---\n')
    write(root, 'agents/a.md', '---\nname: a\n---\n')
    write(root, 'knowledges/domain/k.md', '---\nname: k\n---\n')
    write(root, 'knowledges/INDEX.md', '---\nname: index\n---\n')
    write(root, 'skills/s/SKILL.md', '---\nname: s\n---\n')
    write(root, 'skills/s/scripts/a.mjs', 'export {}\n')
    write(root, 'workflows/w/WORKFLOW.md', '---\nname: w\n---\n')
    write(root, 'workflows/w/meta-data/flow.json', '{"nodes":[]}')
    write(root, 'workflows/w/nodes/local.md', '# local\n')
    write(root, 'knowledges/instance/runtime.md', '---\nname: runtime\n---\n')
    write(root, 'nodes/not-primary.txt', 'ignored\n')

    const scan = scanAssets(root)
    expect(scan.assets.map((asset) => asset.path)).toEqual([
      'agents/a.md',
      'knowledges/domain/k.md',
      'nodes/a.md',
      'resources/r.md',
      'skills/s/SKILL.md',
      'workflows/w/WORKFLOW.md',
    ])
    expect(scan.assets.find((asset) => asset.path === 'workflows/w/WORKFLOW.md')?.flowJson).toBe('{"nodes":[]}')
    expect(scan.ignored).toEqual(expect.arrayContaining([
      { path: 'knowledges/INDEX.md', reason: 'index' },
      { path: 'knowledges/instance/runtime.md', reason: 'outside-snapshot' },
    ]))

    write(root, 'nodes/a.md', '---\nname: a\n---\n\nv2 worktree\n')
    expect(scanAssets(root).assets.find((asset) => asset.path === 'nodes/a.md')?.content).toContain('v2 worktree')
    expect(walkAssetFiles(root).some((file) => file.relPath === 'skills/s/scripts/a.mjs')).toBe(true)
  })

  it('跳过 symlink，不读取链接目标，也不进入资产列表', () => {
    const root = tmpRoot()
    const outside = path.join(root, 'outside.md')
    fs.writeFileSync(outside, '---\nname: linked\n---\n', 'utf-8')
    const link = path.join(root, '.ocean', 'nodes', 'linked.md')
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(outside, link)

    const scan = scanAssets(root)
    expect(scan.assets).toEqual([])
    expect(scan.ignored).toContainEqual({ path: 'nodes/linked.md', reason: 'symlink' })
    expect(fs.readFileSync(outside, 'utf-8')).toBe('---\nname: linked\n---\n')
  })
})
