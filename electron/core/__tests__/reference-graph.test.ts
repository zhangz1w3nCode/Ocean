import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { scanAssets } from '../asset-scan'
import { buildReferenceGraph, impact, readReferenceGraphDepth, whatRefs, whoRefs } from '../reference-graph'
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
  it('nodes/edges 形状固定，边端点使用相对 .ocean 的主文档 path', () => {
    const graph = buildReferenceGraph(scanAssets(fixture()))
    expect(graph.nodes).toEqual([
      { kind: 'agents', name: 'x', path: 'agents/x.md' },
      { kind: 'nodes', name: 'a', path: 'nodes/a.md' },
      { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
      { kind: 'workflows', name: 'w', path: 'workflows/w/WORKFLOW.md' },
    ])
    expect(graph.edges).toEqual([
      { from: 'agents/x.md', to: 'workflows/w/WORKFLOW.md' },
      { from: 'nodes/a.md', to: 'skills/base/SKILL.md', relation: 'uses' },
      { from: 'workflows/w/WORKFLOW.md', to: 'nodes/a.md' },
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
})
