import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { scanAssets } from '../asset-scan'
import {
  buildReferenceGraph,
  buildReferenceGraphReport,
  impact,
  readReferenceGraphConfig,
  readReferenceGraphDepth,
  referenceNeighbors,
  subgraphAround,
  whatRefs,
  whoRefs,
  writeReferenceGraphDepth,
} from '../reference-graph'
import { renderReferenceFrontmatter } from '../reference'

const roots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-reference-graph-'))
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

const withRefs = (name: string, refs: { type: any; name: string; relation?: string }[]): string =>
  renderReferenceFrontmatter(`---\nname: ${name}\n---\n\n# ${name}\n`, refs)

const fixture = (): string => {
  const root = tmpRoot()
  write(root, 'skills/base/SKILL.md', withRefs('base', []))
  write(root, 'nodes/a.md', withRefs('a', [{ type: 'skills', name: 'base', relation: 'uses' }]))
  write(root, 'workflows/w/WORKFLOW.md', withRefs('w', [{ type: 'nodes', name: 'a' }]))
  write(root, 'workflows/w/meta-data/flow.json', '{"nodes":[]}')
  write(root, 'agents/x.md', withRefs('x', [{ type: 'workflows', name: 'w' }]))
  return root
}

describe('buildReferenceGraph', () => {
  it('nodes/edges 形状固定，边端点使用 <kind>/<name> 稳定标识', () => {
    const graph = buildReferenceGraph(scanAssets(fixture()))
    expect(graph.nodes).toEqual([
      { kind: 'agents', name: 'x', path: 'agents/x.md' },
      { kind: 'nodes', name: 'a', path: 'nodes/a.md' },
      { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
      { kind: 'workflows', name: 'w', path: 'workflows/w/WORKFLOW.md' },
    ])
    expect(graph.edges).toEqual([
      { from: 'agents/x', to: 'workflows/w' },
      { from: 'nodes/a', to: 'skills/base', relation: 'uses' },
      { from: 'workflows/w', to: 'nodes/a' },
    ])
  })

  it('悬空目标写入图节点并标 missing: true，边仍存在', () => {
    const root = fixture()
    write(root, 'nodes/dangling.md', withRefs('dangling', [{ type: 'nodes', name: 'missing' }]))
    const graph = buildReferenceGraph(scanAssets(root))
    expect(graph.nodes).toContainEqual({
      kind: 'nodes',
      name: 'missing',
      path: 'nodes/missing.md',
      missing: true,
    })
    expect(graph.edges).toContainEqual({ from: 'nodes/dangling', to: 'nodes/missing' })
    expect(whoRefs(graph, 'nodes', 'missing')).toEqual([
      { kind: 'nodes', name: 'dangling', path: 'nodes/dangling.md' },
    ])
  })

  it('whoRefs 查反向边，whatRefs 查正向边', () => {
    const graph = buildReferenceGraph(scanAssets(fixture()))
    expect(whoRefs(graph, 'skills', 'base')).toEqual([
      { kind: 'nodes', name: 'a', path: 'nodes/a.md' },
    ])
    expect(whatRefs(graph, 'workflows', 'w')).toEqual([
      { kind: 'nodes', name: 'a', path: 'nodes/a.md' },
    ])
    expect(whatRefs(graph, 'nodes', 'a')).toEqual([
      { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
    ])
  })

  it('referenceNeighbors 保留 direct edge 的 relation，并按 kind/name 稳定排序', () => {
    const graph = buildReferenceGraph(scanAssets(fixture()))
    expect(referenceNeighbors(graph, 'skills', 'base', 'in')).toEqual([
      { kind: 'nodes', name: 'a', path: 'nodes/a.md', relation: 'uses' },
    ])
    expect(referenceNeighbors(graph, 'agents', 'x', 'out')).toEqual([
      { kind: 'workflows', name: 'w', path: 'workflows/w/WORKFLOW.md' },
    ])
    expect(referenceNeighbors(graph, 'nodes', 'missing', 'in')).toEqual([])
  })

  it('subgraphAround 沿无向邻接扩展，中心不存在时返回空图', () => {
    const graph = buildReferenceGraph(scanAssets(fixture()))
    const depth1 = subgraphAround(graph, 'nodes', 'a', 1)
    expect(depth1.nodes.map((node) => `${node.kind}/${node.name}`)).toEqual([
      'nodes/a',
      'skills/base',
      'workflows/w',
    ])
    expect(depth1.edges).toEqual([
      { from: 'nodes/a', to: 'skills/base', relation: 'uses' },
      { from: 'workflows/w', to: 'nodes/a' },
    ])
    expect(subgraphAround(graph, 'nodes', 'missing', 1)).toEqual({ nodes: [], edges: [] })
  })

  it('impact 深度 1/2 可配，循环引用不会死循环', () => {
    const root = fixture()
    const graph = buildReferenceGraph(scanAssets(root))
    expect(impact(graph, 'skills', 'base', 1)).toEqual([
      { kind: 'nodes', name: 'a', path: 'nodes/a.md', depth: 1 },
    ])
    expect(impact(graph, 'skills', 'base', 2).map((node) => `${node.kind}/${node.name}@${node.depth}`)).toEqual([
      'nodes/a@1',
      'workflows/w@2',
    ])

    // 加一条 a -> x 的边构成 a -> x -> w -> a 循环；闭包仍按 visited 终止。
    write(root, 'nodes/a.md', withRefs('a', [
      { type: 'skills', name: 'base', relation: 'uses' },
      { type: 'agents', name: 'x' },
    ]))
    const cyclic = buildReferenceGraph(scanAssets(root))
    expect(impact(cyclic, 'nodes', 'a', 20)).toEqual([
      { kind: 'workflows', name: 'w', path: 'workflows/w/WORKFLOW.md', depth: 1 },
      { kind: 'agents', name: 'x', path: 'agents/x.md', depth: 2 },
    ])
  })

  it('未显式传 depth 时读取 .ocean/setting/general.json 的 reference.graphDepth', () => {
    const root = fixture()
    write(root, 'setting/general.json', JSON.stringify({ reference: { graphDepth: 2 } }))
    expect(readReferenceGraphDepth(root)).toBe(2)
    const graph = buildReferenceGraph(scanAssets(root))
    expect(impact(graph, 'skills', 'base').map((node) => `${node.kind}/${node.name}`)).toEqual([
      'nodes/a',
      'workflows/w',
    ])
  })

  it('depth 非整数、<=0、NaN 或配置损坏时回落 1 并给 warning', () => {
    const cases = ['{"reference":{"graphDepth":0}}', '{"reference":{"graphDepth":-1}}', '{"reference":{"graphDepth":1.5}}', '{broken']
    for (const raw of cases) {
      const root = fixture()
      write(root, 'setting/general.json', raw)
      expect(readReferenceGraphConfig(root)).toMatchObject({ graphDepth: 1 })
      expect(readReferenceGraphConfig(root).warning).toContain('回落')
      const graph = buildReferenceGraph(scanAssets(root))
      expect(impact(graph, 'skills', 'base').map((node) => `${node.kind}/${node.name}@${node.depth}`)).toEqual([
        'nodes/a@1',
      ])
    }
    const root = fixture()
    write(root, 'setting/general.json', 'reference:\n  graphDepth: .nan\n')
    expect(readReferenceGraphConfig(root)).toMatchObject({ graphDepth: 1 })
    expect(readReferenceGraphConfig(root).warning).toContain('回落')
  })

  it('general.json 读写保留其它字段，写入值可被 impact 使用', () => {
    const root = fixture()
    write(root, 'setting/general.json', JSON.stringify({ webServerEnabled: true, reference: { other: 'keep' } }))
    expect(readReferenceGraphConfig(root)).toEqual({ graphDepth: 1 })
    expect(writeReferenceGraphDepth(root, 3)).toEqual({ success: true })
    expect(JSON.parse(fs.readFileSync(path.join(root, '.ocean/setting/general.json'), 'utf-8'))).toEqual({
      webServerEnabled: true,
      reference: { other: 'keep', graphDepth: 3 },
    })
    expect(readReferenceGraphDepth(root)).toBe(3)
    expect(writeReferenceGraphDepth(root, 0).success).toBe(false)
  })

  it('doctor 汇总忽略链接、无法解析引用、悬空节点、扫描忽略项和配置 warning', () => {
    const root = tmpRoot()
    write(root, 'skills/same/SKILL.md', withRefs('same', []))
    write(root, 'workflows/same/WORKFLOW.md', withRefs('same', []))
    write(root, 'knowledges/INDEX.md', '---\nname: index\n---\n')
    write(root, 'nodes/source.md', [
      '---',
      'name: source',
      'reference: [{ type: nodes, name: missing }]',
      '---',
      '',
      '[[`skills/`]] [[`codebases/repo/`]] [[`knowledges/INDEX.md`]] [[same]]',
    ].join('\n'))
    write(root, 'setting/general.json', '{"reference":{"graphDepth":0}}')

    const report = buildReferenceGraphReport(scanAssets(root))
    expect(report.ignored.map((link) => link.reason)).toEqual(['library', 'codebase', 'index'])
    expect(report.unresolved[0]).toMatchObject({ raw: 'same', reason: 'ambiguous-bare-name' })
    expect(report.missing).toContainEqual({ kind: 'nodes', name: 'missing', path: 'nodes/missing.md', missing: true })
    expect(report.scanIgnored).toContainEqual({ path: 'knowledges/INDEX.md', reason: 'index' })
    expect(report.warnings[0]).toContain('回落')
  })
})
