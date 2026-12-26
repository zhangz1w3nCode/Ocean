import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { AssetKind } from './review-paths'
import type { AssetScan, ScannedAsset } from './asset-scan'
import { readDeclaredReferences } from './reference'

export interface ReferenceGraphNode {
  kind: AssetKind
  name: string
  // 主文档相对 .ocean/ 的 POSIX 路径；边端点使用同一个值。
  path: string
}

export interface ReferenceGraphEdge {
  from: string
  to: string
  relation?: string
}

export interface ReferenceGraph {
  nodes: ReferenceGraphNode[]
  edges: ReferenceGraphEdge[]
}

export interface ReferenceGraphNodeWithDepth extends ReferenceGraphNode {
  depth: number
}

export const DEFAULT_REFERENCE_GRAPH_DEPTH = 1

const graphRoots = new WeakMap<ReferenceGraph, string>()

function graphNode(asset: ScannedAsset): ReferenceGraphNode {
  return { kind: asset.kind, name: asset.name, path: asset.path }
}

function nodeKey(node: Pick<ReferenceGraphNode, 'kind' | 'name'>): string {
  return `${node.kind}/${node.name}`
}

/**
 * 从一次全量资产扫描构建引用图。
 *
 * 读取主文档 YAML 中已生成的 reference 声明（不重新解析正文）：
 * - nodes 只包含当前线上真实存在的主文档；
 * - 目标不存在时保留声明但不制造悬挂边；
 * - relation 是自由文本，只原样带到边上，不用于分类或推导。
 */
export function buildReferenceGraph(scan: AssetScan): ReferenceGraph {
  const nodes = scan.assets.map(graphNode)
  const pathByKey = new Map(nodes.map((node) => [nodeKey(node), node.path]))
  const edges: ReferenceGraphEdge[] = []
  const seen = new Set<string>()

  for (const asset of scan.assets) {
    const from = asset.path
    const declared = readDeclaredReferences(asset.content)
    if (declared.error) continue
    for (const reference of declared.references) {
      const to = pathByKey.get(`${reference.type}/${reference.name}`)
      if (!to) continue
      const edgeKey = `${from}\0${to}`
      if (seen.has(edgeKey)) continue
      seen.add(edgeKey)
      edges.push({
        from,
        to,
        ...(reference.relation ? { relation: reference.relation } : {}),
      })
    }
  }

  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  const graph: ReferenceGraph = { nodes, edges }
  graphRoots.set(graph, scan.root)
  return graph
}

function findNode(graph: ReferenceGraph, kind: AssetKind, name: string): ReferenceGraphNode | undefined {
  return graph.nodes.find((node) => node.kind === kind && node.name === name)
}

function nodesForPaths(graph: ReferenceGraph, paths: readonly string[]): ReferenceGraphNode[] {
  const wanted = new Set(paths)
  return graph.nodes
    .filter((node) => wanted.has(node.path))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

/** 谁引用了该资产：反向边（A -> target 时返回 A）。 */
export function whoRefs(graph: ReferenceGraph, kind: AssetKind, name: string): ReferenceGraphNode[] {
  const target = findNode(graph, kind, name)
  if (!target) return []
  return nodesForPaths(graph, graph.edges.filter((edge) => edge.to === target.path).map((edge) => edge.from))
}

/** 该资产引用了谁：正向边。 */
export function whatRefs(graph: ReferenceGraph, kind: AssetKind, name: string): ReferenceGraphNode[] {
  const source = findNode(graph, kind, name)
  if (!source) return []
  return nodesForPaths(graph, graph.edges.filter((edge) => edge.from === source.path).map((edge) => edge.to))
}

export function readReferenceGraphDepth(root: string): number {
  const configPath = path.join(root, '.ocean', 'setting', 'general.json')
  if (!fs.existsSync(configPath)) return DEFAULT_REFERENCE_GRAPH_DEPTH
  try {
    const settings = parseYaml(fs.readFileSync(configPath, 'utf-8')) as any
    const value = settings?.reference?.graphDepth
    return Number.isInteger(value) && Number(value) >= 0
      ? Number(value)
      : DEFAULT_REFERENCE_GRAPH_DEPTH
  } catch {
    return DEFAULT_REFERENCE_GRAPH_DEPTH
  }
}

function normalizeDepth(value: number): number {
  return Number.isInteger(value) && value >= 0 ? value : DEFAULT_REFERENCE_GRAPH_DEPTH
}

/**
 * 影响面：沿反向边做传递闭包，默认深度为 1。
 *
 * 不包含起点自身；0 层返回空数组。visited 同时用于防止循环引用造成死循环。
 * 未显式传 depth 时读取 <项目>/.ocean/setting/general.json 的 reference.graphDepth。
 */
export function impact(
  graph: ReferenceGraph,
  kind: AssetKind,
  name: string,
  depth?: number,
): ReferenceGraphNodeWithDepth[] {
  const start = findNode(graph, kind, name)
  if (!start) return []
  const maxDepth = depth === undefined
    ? (graphRoots.has(graph) ? readReferenceGraphDepth(graphRoots.get(graph)!) : DEFAULT_REFERENCE_GRAPH_DEPTH)
    : normalizeDepth(depth)
  if (maxDepth === 0) return []

  const incoming = new Map<string, string[]>()
  for (const edge of graph.edges) {
    const list = incoming.get(edge.to) || []
    list.push(edge.from)
    incoming.set(edge.to, list)
  }

  const nodeByPath = new Map(graph.nodes.map((node) => [node.path, node]))
  const visited = new Set<string>([start.path])
  const out: ReferenceGraphNodeWithDepth[] = []
  let frontier = [start.path]
  for (let currentDepth = 1; currentDepth <= maxDepth && frontier.length > 0; currentDepth += 1) {
    const next: string[] = []
    for (const targetPath of frontier) {
      for (const sourcePath of incoming.get(targetPath) || []) {
        if (visited.has(sourcePath)) continue
        visited.add(sourcePath)
        const node = nodeByPath.get(sourcePath)
        if (!node) continue
        out.push({ ...node, depth: currentDepth })
        next.push(sourcePath)
      }
    }
    frontier = next
  }
  return out.sort((a, b) => a.depth - b.depth || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}
