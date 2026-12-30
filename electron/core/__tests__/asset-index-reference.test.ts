import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { buildAssetIndex } from '../asset-index'
import {
  domains,
  graph as indexGraph,
  hasIndexNode,
  impact as indexImpact,
  neighbors as indexNeighbors,
  resolveIndexQueryTarget,
  runReferenceQuery,
} from '../asset-index-reference'
import { scanAssets } from '../asset-scan'
import {
  buildReferenceGraph,
  impact as scanImpact,
  referenceNeighbors,
  subgraphAround,
} from '../reference-graph'
import { formatDot, formatMermaid } from '../../source/cli/reference'
import { renderReferenceFrontmatter } from '../reference'
import { searchDomains } from '../knowledge'
import { resolveAssetIndexDbPath } from '../asset-index'

const dirs: string[] = []

const tmpDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const write = (root: string, rel: string, content: string): void => {
  const abs = path.join(root, '.ocean', ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

const withRefs = (name: string, refs: { type: string; name: string; relation?: string }[], body = ''): string =>
  renderReferenceFrontmatter(`---\nname: ${name}\n---\n\n${body || `# ${name}\n`}`, refs as any)

/** 跨类型引用 + 悬空边 + 两跳链 + 一个 2 环，覆盖六类与知识 domain。 */
const fixture = (): string => {
  const root = tmpDir('ocean-index-reference-')
  write(root, 'asset-root.json', JSON.stringify({ assetRoot: 'claude' }))
  write(root, 'skills/base/SKILL.md', withRefs('base', []))
  write(root, 'nodes/a.md', withRefs('a', [{ type: 'skills', name: 'base', relation: 'uses' }]))
  write(root, 'workflows/w/WORKFLOW.md', withRefs('w', [{ type: 'nodes', name: 'a' }]))
  write(root, 'workflows/w/meta-data/flow.json', '{"nodes":[]}')
  write(root, 'agents/x.md', withRefs('x', [{ type: 'workflows', name: 'w' }]))
  write(root, 'nodes/dangling.md', withRefs('dangling', [{ type: 'nodes', name: 'missing' }]))
  // 2 环：cycle1 <-> cycle2
  write(root, 'nodes/cycle1.md', withRefs('cycle1', [{ type: 'nodes', name: 'cycle2' }]))
  write(root, 'nodes/cycle2.md', withRefs('cycle2', [{ type: 'nodes', name: 'cycle1' }]))
  // 跨类型：知识引用 nodes/a，验证 domain 派生与跨类型边
  write(root, 'knowledges/backend/k1.md', withRefs('k1', [{ type: 'nodes', name: 'a' }], 'k1 body'))
  write(root, 'knowledges/backend/sub/k2.md', withRefs('k2', [], 'k2 body'))
  return root
}

const buildIndex = (root: string): { userData: string; dbPath: string } => {
  const userData = tmpDir('ocean-index-reference-ud-')
  const dbPath = resolveAssetIndexDbPath(userData, root)
  buildAssetIndex({ root, dbPath })
  return { userData, dbPath }
}

const sortedNodes = (nodes: Array<{ kind: string; name: string; path?: string; missing?: boolean; relation?: string; depth?: number }>) =>
  nodes
    .map((node) => ({ ...node }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))

const sortedEdges = (edges: Array<{ from: string; to: string; relation?: string }>) =>
  edges
    .map((edge) => ({ ...edge }))
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))

describe('asset-index-reference: 索引查询与旧 scan 对拍', () => {
  it('graph 的节点/边集合与 buildReferenceGraph 完全一致（含悬空节点）', () => {
    const root = fixture()
    const { dbPath } = buildIndex(root)
    const scan = buildReferenceGraph(scanAssets(root))
    const indexed = indexGraph(dbPath)
    expect(sortedNodes(indexed.nodes)).toEqual(sortedNodes(scan.nodes))
    expect(sortedEdges(indexed.edges)).toEqual(sortedEdges(scan.edges))
    // 悬空目标保留 missing + 规范路径
    expect(indexed.nodes).toContainEqual({ kind: 'nodes', name: 'missing', path: 'nodes/missing.md', missing: true })
  })

  it('neighbors in/out 与 referenceNeighbors 双向上完全一致（含 relation）', () => {
    const root = fixture()
    const { dbPath } = buildIndex(root)
    const scan = buildReferenceGraph(scanAssets(root))
    const cases: Array<[any, string, 'in' | 'out']> = [
      ['skills', 'base', 'in'],
      ['nodes', 'a', 'out'],
      ['agents', 'x', 'in'],
      ['workflows', 'w', 'out'],
      ['nodes', 'missing', 'in'],
      ['nodes', 'dangling', 'out'],
      ['knowledges', 'backend/k1', 'in'],
    ]
    for (const [kind, name, direction] of cases) {
      expect(sortedNodes(indexNeighbors(dbPath, kind, name, direction))).toEqual(
        sortedNodes(referenceNeighbors(scan, kind, name, direction)),
      )
    }
    // 明确锁定一处 relation
    expect(indexNeighbors(dbPath, 'skills', 'base', 'in')).toEqual([
      { kind: 'nodes', name: 'a', path: 'nodes/a.md', relation: 'uses' },
    ])
  })

  it('impact 反向 BFS 与旧 impact 一致，覆盖多跳与环', () => {
    const root = fixture()
    const { dbPath } = buildIndex(root)
    const scan = buildReferenceGraph(scanAssets(root))
    const one = indexImpact(dbPath, 'skills', 'base', 3) as any[]
    expect(one.map((node) => `${node.kind}/${node.name}@${node.depth}`)).toEqual([
      'nodes/a@1',
      'knowledges/backend/k1@2',
      'workflows/w@2',
      'agents/x@3',
    ])
    expect(sortedNodes(indexImpact(dbPath, 'skills', 'base', 3))).toEqual(
      sortedNodes(scanImpact(scan, 'skills', 'base', 3)),
    )
    // 环：起点所在环不把自己再算进来，且不死循环
    const ring = indexImpact(dbPath, 'nodes', 'cycle1', 5) as any[]
    expect(ring.map((node) => `${node.kind}/${node.name}@${node.depth}`)).toEqual(['nodes/cycle2@1'])
    // 悬空起点：仍能反查谁引用了它
    expect(indexImpact(dbPath, 'nodes', 'missing', 1) as any[]).toEqual([
      { kind: 'nodes', name: 'dangling', path: 'nodes/dangling.md', depth: 1 },
    ])
    // 完全不存在 → 空
    expect(indexImpact(dbPath, 'nodes', 'nope', 1)).toEqual([])
  })

  it('hasIndexNode 识别真实资产、悬空目标与不存在', () => {
    const root = fixture()
    const { dbPath } = buildIndex(root)
    expect(hasIndexNode(dbPath, 'nodes', 'a')).toBe(true)
    expect(hasIndexNode(dbPath, 'nodes', 'missing')).toBe(true)
    expect(hasIndexNode(dbPath, 'nodes', 'nope')).toBe(false)
  })

  it('graph 传 center/depth 得到与 subgraphAround 一致的无向子图', () => {
    const root = fixture()
    const { dbPath } = buildIndex(root)
    const scan = buildReferenceGraph(scanAssets(root))
    // 用 subgraphAround 的等价输入做对比
    const center = indexGraph(dbPath, { center: { kind: 'nodes', name: 'a' }, depth: 1 })
    const centerKeys = center.nodes.map((node) => `${node.kind}/${node.name}`).sort()
    expect(centerKeys).toEqual(['knowledges/backend/k1', 'nodes/a', 'skills/base', 'workflows/w'])
    expect(sortedEdges(center.edges)).toEqual(
      sortedEdges(scan.edges.filter((edge) => centerKeys.includes(edge.from) && centerKeys.includes(edge.to))),
    )
    // 中心不存在 → 空图
    expect(indexGraph(dbPath, { center: { kind: 'nodes', name: 'nope' }, depth: 1 })).toEqual({ nodes: [], edges: [] })
  })

  it('CLI graph 的 index/scan 数据在 JSON、dot、mermaid 三种格式上全等', () => {
    const root = fixture()
    const { dbPath } = buildIndex(root)
    const scan = buildReferenceGraph(scanAssets(root))
    const cases: Array<{
      options?: { center: { kind: 'nodes'; name: string }; depth: number }
      scanGraph: ReturnType<typeof buildReferenceGraph>
    }> = [
      { scanGraph: scan },
      {
        options: { center: { kind: 'nodes', name: 'a' }, depth: 1 },
        scanGraph: subgraphAround(scan, 'nodes', 'a', 1),
      },
      {
        options: { center: { kind: 'nodes', name: 'a' }, depth: 2 },
        scanGraph: subgraphAround(scan, 'nodes', 'a', 2),
      },
    ]
    for (const { options, scanGraph } of cases) {
      const indexed = indexGraph(dbPath, options)
      expect(sortedNodes(indexed.nodes)).toEqual(sortedNodes(scanGraph.nodes))
      expect(sortedEdges(indexed.edges)).toEqual(sortedEdges(scanGraph.edges))
      expect(formatDot(indexed)).toBe(formatDot(scanGraph))
      expect(formatMermaid(indexed)).toBe(formatMermaid(scanGraph))
    }
  })

  it('domains 与 searchDomains 同形（含祖先 domain 与 keyword 匹配）', () => {
    const root = fixture()
    const { dbPath } = buildIndex(root)
    expect(domains(dbPath, 'back')).toEqual(searchDomains(root, 'back'))
    expect(domains(dbPath, '')).toEqual([])
    expect(domains(dbPath, 'backend')).toEqual([
      { domain: 'backend', count: 1 },
      { domain: 'backend/sub', count: 1 },
    ])
  })
})

describe('asset-index-reference: 索引不可用回落 scan', () => {
  it('index.json 关闭 → scan', () => {
    const root = fixture()
    const { userData } = buildIndex(root)
    write(root, 'setting/index.json', JSON.stringify({ enabled: false }))
    const target = resolveIndexQueryTarget(root, userData)
    expect(target).toMatchObject({ available: false, reason: 'disabled' })
    const result = runReferenceQuery<number>({
      root,
      userDataDir: userData,
      index: () => 1,
      scan: () => 2,
    })
    expect(result).toMatchObject({ source: 'scan', data: 2, reason: 'disabled' })
  })

  it('index.json 开启但缺库 → idle 回落 scan', () => {
    const root = fixture()
    const userData = tmpDir('ocean-index-reference-empty-')
    write(root, 'setting/index.json', JSON.stringify({ enabled: true }))
    const target = resolveIndexQueryTarget(root, userData)
    expect(target).toMatchObject({ available: false, reason: 'idle' })
    const result = runReferenceQuery<number>({
      root,
      userDataDir: userData,
      index: () => 1,
      scan: () => 2,
    })
    expect(result).toMatchObject({ source: 'scan', data: 2, reason: 'idle' })
  })

  it('index.json 开启且库可用 → index', () => {
    const root = fixture()
    const { userData, dbPath } = buildIndex(root)
    write(root, 'setting/index.json', JSON.stringify({ enabled: true }))
    const target = resolveIndexQueryTarget(root, userData)
    expect(target).toMatchObject({ available: true, reason: 'ok', dbPath })
    const result = runReferenceQuery<number>({
      root,
      userDataDir: userData,
      index: () => 7,
      scan: () => 2,
    })
    expect(result).toMatchObject({ source: 'index', data: 7 })
  })

  it('索引读取抛错也回落 scan', () => {
    const root = fixture()
    const { userData } = buildIndex(root)
    write(root, 'setting/index.json', JSON.stringify({ enabled: true }))
    const result = runReferenceQuery<number>({
      root,
      userDataDir: userData,
      index: () => {
        throw new Error('boom')
      },
      scan: () => 2,
    })
    expect(result.source).toBe('scan')
    expect(result.data).toBe(2)
    expect(result.reason).toContain('index-error')
  })
})
