import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseDocument } from 'yaml'
import type { AssetKind } from './review-paths'
import { assetNameIndex, type AssetScan, type AssetScanIgnored, type ScannedAsset } from './asset-scan'
import {
  type AssetReference,
  type IgnoredReferenceLink,
  type UnresolvedReferenceLink,
  parseAssetReferencesDetailed,
  readDeclaredReferences,
  referenceAssetPath,
  referenceKey,
} from './reference'

export interface ReferenceGraphNode {
  kind: AssetKind
  name: string
  // 主文档相对 .ocean/ 的 POSIX 路径；悬空节点使用该资产应有的规范路径。
  path: string
  // 目标不存在时为 true。
  missing?: true
}

export interface ReferenceGraphEdge {
  // 稳定标识 "<kind>/<name>"。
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

export interface ReferenceGraphNeighbor extends ReferenceGraphNode {
  // 从当前资产看邻居时，对应直接边的 relation。
  relation?: string
}

export type ReferenceGraphDirection = 'in' | 'out'

export interface ReferenceGraphConfigStatus {
  graphDepth: number
  warning?: string
}

export interface ReferenceSource {
  kind: AssetKind
  name: string
  path: string
}

export interface ReferenceIssueLocation {
  from: ReferenceSource
}

export interface ReferenceGraphReport {
  graph: ReferenceGraph
  ignored: (IgnoredReferenceLink & ReferenceIssueLocation)[]
  unresolved: (UnresolvedReferenceLink & ReferenceIssueLocation)[]
  missing: ReferenceGraphNode[]
  scanIgnored: AssetScanIgnored[]
  warnings: string[]
}

export const DEFAULT_REFERENCE_GRAPH_DEPTH = 1

const graphRoots = new WeakMap<ReferenceGraph, string>()

function graphNode(asset: ScannedAsset): ReferenceGraphNode {
  return { kind: asset.kind, name: asset.name, path: asset.path }
}

function nodeKey(node: Pick<ReferenceGraphNode, 'kind' | 'name'>): string {
  return referenceKey({ type: node.kind, name: node.name })
}

function referenceNode(reference: AssetReference): ReferenceGraphNode {
  return {
    kind: reference.type,
    name: reference.name,
    path: referenceAssetPath(reference),
    missing: true,
  }
}

/**
 * 从一次全量资产扫描构建引用图。
 *
 * 读取主文档 YAML 中已生成的 reference 声明（不重新解析正文）：
 * - 实际节点来自当前线上主文档；
 * - 悬空目标仍生成节点并标 missing: true，边照常保留；
 * - 节点/边端点统一使用 "<kind>/<name>" 稳定标识。
 */
export function buildReferenceGraph(scan: AssetScan): ReferenceGraph {
  const nodesByKey = new Map<string, ReferenceGraphNode>()
  for (const asset of scan.assets) {
    const node = graphNode(asset)
    nodesByKey.set(nodeKey(node), node)
  }
  const edges: ReferenceGraphEdge[] = []
  const seen = new Set<string>()

  for (const asset of scan.assets) {
    const from = referenceKey({ type: asset.kind, name: asset.name })
    const declared = readDeclaredReferences(asset.content)
    if (declared.error) continue
    for (const reference of declared.references) {
      const to = referenceKey(reference)
      if (!nodesByKey.has(to)) nodesByKey.set(to, referenceNode(reference))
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

  const nodes = [...nodesByKey.values()].sort((a, b) =>
    a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  const graph: ReferenceGraph = { nodes, edges }
  graphRoots.set(graph, scan.root)
  return graph
}

function findNode(graph: ReferenceGraph, kind: AssetKind, name: string): ReferenceGraphNode | undefined {
  const key = referenceKey({ type: kind, name })
  return graph.nodes.find((node) => nodeKey(node) === key)
}

function nodesForKeys(graph: ReferenceGraph, keys: readonly string[]): ReferenceGraphNode[] {
  const wanted = new Set(keys)
  return graph.nodes
    .filter((node) => wanted.has(nodeKey(node)))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

/** 谁引用了该资产：反向边（A -> target 时返回 A）。 */
export function whoRefs(graph: ReferenceGraph, kind: AssetKind, name: string): ReferenceGraphNode[] {
  const target = findNode(graph, kind, name)
  if (!target) return []
  const key = nodeKey(target)
  return nodesForKeys(graph, graph.edges.filter((edge) => edge.to === key).map((edge) => edge.from))
}

/** 该资产引用了谁：正向边。 */
export function whatRefs(graph: ReferenceGraph, kind: AssetKind, name: string): ReferenceGraphNode[] {
  const source = findNode(graph, kind, name)
  if (!source) return []
  const key = nodeKey(source)
  return nodesForKeys(graph, graph.edges.filter((edge) => edge.from === key).map((edge) => edge.to))
}

/**
 * 查询直接邻居并保留边上的 relation。
 *
 * - in：谁直接指向当前资产（edge.to === 当前资产）；
 * - out：当前资产直接指向谁（edge.from === 当前资产）。
 * 同一邻居只返回一次；返回值按 kind/name 稳定排序。
 */
export function referenceNeighbors(
  graph: ReferenceGraph,
  kind: AssetKind,
  name: string,
  direction: ReferenceGraphDirection,
): ReferenceGraphNeighbor[] {
  const anchor = findNode(graph, kind, name)
  if (!anchor) return []
  const anchorKey = nodeKey(anchor)
  const nodeByKey = new Map(graph.nodes.map((node) => [nodeKey(node), node]))
  const neighbors = new Map<string, ReferenceGraphNeighbor>()

  for (const edge of graph.edges) {
    const neighborKey = direction === 'in'
      ? (edge.to === anchorKey ? edge.from : null)
      : (edge.from === anchorKey ? edge.to : null)
    if (!neighborKey || neighbors.has(neighborKey)) continue
    const node = nodeByKey.get(neighborKey)
    if (!node) continue
    neighbors.set(neighborKey, {
      ...node,
      ...(edge.relation ? { relation: edge.relation } : {}),
    })
  }

  return [...neighbors.values()].sort((a, b) =>
    a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

export function readReferenceGraphConfig(root: string): ReferenceGraphConfigStatus {
  const configPath = path.join(root, '.ocean', 'setting', 'general.json')
  if (!fs.existsSync(configPath)) return { graphDepth: DEFAULT_REFERENCE_GRAPH_DEPTH }
  try {
    const document = parseDocument(fs.readFileSync(configPath, 'utf-8'))
    if (document.errors.length > 0) {
      return {
        graphDepth: DEFAULT_REFERENCE_GRAPH_DEPTH,
        warning: `reference.graphDepth 配置解析失败，已回落为 ${DEFAULT_REFERENCE_GRAPH_DEPTH}`,
      }
    }
    const settings = document.toJS() as any
    const value = settings?.reference?.graphDepth
    if (value === undefined) return { graphDepth: DEFAULT_REFERENCE_GRAPH_DEPTH }
    if (!Number.isInteger(value) || Number(value) <= 0) {
      return {
        graphDepth: DEFAULT_REFERENCE_GRAPH_DEPTH,
        warning: `reference.graphDepth 必须为正整数，已回落为 ${DEFAULT_REFERENCE_GRAPH_DEPTH}`,
      }
    }
    return { graphDepth: Number(value) }
  } catch (e: any) {
    return {
      graphDepth: DEFAULT_REFERENCE_GRAPH_DEPTH,
      warning: `reference.graphDepth 读取失败，已回落为 ${DEFAULT_REFERENCE_GRAPH_DEPTH}: ${e?.message ?? String(e)}`,
    }
  }
}

export function readReferenceGraphDepth(root: string): number {
  return readReferenceGraphConfig(root).graphDepth
}

/** 写入项目通用配置；保留 general.json 中其它字段。 */
export function writeReferenceGraphDepth(root: string, graphDepth: number): { success: boolean; error?: string } {
  if (!Number.isInteger(graphDepth) || graphDepth <= 0) {
    return { success: false, error: 'reference.graphDepth 必须为正整数' }
  }
  const configPath = path.join(root, '.ocean', 'setting', 'general.json')
  try {
    let settings: any = {}
    if (fs.existsSync(configPath)) {
      const document = parseDocument(fs.readFileSync(configPath, 'utf-8'))
      if (document.errors.length > 0) return { success: false, error: String(document.errors[0]) }
      settings = document.toJS() ?? {}
    }
    const reference = settings.reference && typeof settings.reference === 'object' && !Array.isArray(settings.reference)
      ? settings.reference
      : {}
    settings.reference = { ...reference, graphDepth }
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, JSON.stringify(settings, null, 2) + '\n', 'utf-8')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: `写入 reference.graphDepth 失败: ${e?.message ?? String(e)}` }
  }
}

function normalizeDepth(value: number): number {
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_REFERENCE_GRAPH_DEPTH
}

/**
 * 影响面：沿反向边做传递闭包，默认深度为 1。
 *
 * 不包含起点自身；visited 同时用于防止循环引用造成死循环。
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

  const incoming = new Map<string, string[]>()
  for (const edge of graph.edges) {
    const list = incoming.get(edge.to) || []
    list.push(edge.from)
    incoming.set(edge.to, list)
  }

  const nodeByKey = new Map(graph.nodes.map((node) => [nodeKey(node), node]))
  const startKey = nodeKey(start)
  const visited = new Set<string>([startKey])
  const out: ReferenceGraphNodeWithDepth[] = []
  let frontier = [startKey]
  for (let currentDepth = 1; currentDepth <= maxDepth && frontier.length > 0; currentDepth += 1) {
    const next: string[] = []
    for (const targetKey of frontier) {
      for (const sourceKey of incoming.get(targetKey) || []) {
        if (visited.has(sourceKey)) continue
        visited.add(sourceKey)
        const node = nodeByKey.get(sourceKey)
        if (!node) continue
        out.push({ ...node, depth: currentDepth })
        next.push(sourceKey)
      }
    }
    frontier = next
  }
  return out.sort((a, b) => a.depth - b.depth || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

/**
 * 以 `<kind>/<name>` 为中心取 depth 层内的无向子图（入边 + 出边）。
 * 只保留两端都在子图内的边；深度非法时按 1 处理；中心不存在时返回空图。
 */
export function subgraphAround(
  graph: ReferenceGraph,
  kind: AssetKind,
  name: string,
  depth: number,
): ReferenceGraph {
  const centerKey = referenceKey({ type: kind, name })
  if (!graph.nodes.some((node) => nodeKey(node) === centerKey)) return { nodes: [], edges: [] }

  const adjacency = new Map<string, Set<string>>()
  const link = (from: string, to: string): void => {
    if (!adjacency.has(from)) adjacency.set(from, new Set())
    adjacency.get(from)!.add(to)
  }
  for (const edge of graph.edges) {
    link(edge.from, edge.to)
    link(edge.to, edge.from)
  }

  const maxDepth = Number.isInteger(depth) && depth > 0 ? depth : 1
  const visited = new Set<string>([centerKey])
  let frontier = [centerKey]
  for (let step = 0; step < maxDepth && frontier.length > 0; step += 1) {
    const next: string[] = []
    for (const key of frontier) {
      for (const neighbor of adjacency.get(key) || []) {
        if (visited.has(neighbor)) continue
        visited.add(neighbor)
        next.push(neighbor)
      }
    }
    frontier = next
  }
  return {
    nodes: graph.nodes.filter((node) => visited.has(nodeKey(node))),
    edges: graph.edges.filter((edge) => visited.has(edge.from) && visited.has(edge.to)),
  }
}

/** doctor 用的汇总：忽略链接、无法解析链接、悬空节点、扫描忽略项和配置 warning。 */
export function buildReferenceGraphReport(scan: AssetScan): ReferenceGraphReport {
  const graph = buildReferenceGraph(scan)
  const names = assetNameIndex(scan)
  const ignored: (IgnoredReferenceLink & ReferenceIssueLocation)[] = []
  const unresolved: (UnresolvedReferenceLink & ReferenceIssueLocation)[] = []
  for (const asset of scan.assets) {
    const report = parseAssetReferencesDetailed(asset.kind, asset.content, {
      name: asset.name,
      flowJson: asset.flowJson,
      skills: names.skills,
      workflows: names.workflows,
    })
    const from: ReferenceSource = { kind: asset.kind, name: asset.name, path: asset.path }
    ignored.push(...report.ignored.map((link) => ({ ...link, from })))
    unresolved.push(...report.unresolved.map((link) => ({ ...link, from })))
  }
  const config = readReferenceGraphConfig(scan.root)
  return {
    graph,
    ignored,
    unresolved,
    missing: graph.nodes.filter((node) => node.missing === true),
    scanIgnored: scan.ignored,
    warnings: config.warning ? [config.warning] : [],
  }
}
