import type { AssetKind, ReferenceEdge, ReferenceGraphData, ReferenceNode } from '../../types'
import i18n from '../../i18n'
import { getReferenceType } from '../ui/MarkdownRenderer/WikiLink'

export const REFERENCE_KIND_ORDER: AssetKind[] = [
  'agents',
  'nodes',
  'resources',
  'knowledges',
  'skills',
  'workflows',
]

/** 过滤面板展示顺序（PRD：节点 / 资源 / 智能体 / 技能 / 工作流 / 知识）。 */
export const REFERENCE_FILTER_KIND_ORDER: AssetKind[] = [
  'nodes',
  'resources',
  'agents',
  'skills',
  'workflows',
  'knowledges',
]

export interface ReferenceKindBadge {
  label: string
  color: string
  bgColor: string
}

export interface ReferenceForceNode extends ReferenceNode {
  id: string
}

export interface ReferenceForceEdge extends ReferenceEdge {
  source: string
  target: string
}

export interface ReferenceForceGraphData {
  nodes: ReferenceForceNode[]
  links: ReferenceForceEdge[]
}

export const referenceNodeId = (kind: AssetKind, name: string): string => `${kind}/${name}`

/**
 * 渲染层过滤：先剔除不在 visibleKinds 内的节点，再剔除所有触达被隐藏节点的边；
 * showMissing 为 false 时把「缺失目标」节点一并视为隐藏。纯函数，保留原节点/边对象引用，
 * 全选 + 显示缺失目标时与原始图等价。
 */
export function filterReferenceGraph(
  graph: ReferenceGraphData,
  visibleKinds: Iterable<AssetKind>,
  showMissing: boolean,
): ReferenceGraphData {
  const kinds = new Set(visibleKinds)
  const visibleIds = new Set<string>()
  const nodes = graph.nodes.filter((node) => {
    if (!kinds.has(node.kind)) return false
    if (!showMissing && node.missing) return false
    visibleIds.add(referenceNodeId(node.kind, node.name))
    return true
  })
  const edges = graph.edges.filter((edge) => visibleIds.has(edge.from) && visibleIds.has(edge.to))
  return { nodes, edges }
}

export interface QueryTextSegment {
  text: string
  match: boolean
}

/**
 * 按查询词切分文本，供搜索结果做关键词高亮（大小写不敏感，保留原文大小写）。
 * 无查询词或无命中时返回单个未命中片段，保证调用方总能按片段渲染。
 */
export function splitByQuery(text: string, query: string): QueryTextSegment[] {
  const keyword = query.trim()
  if (!keyword) return [{ text, match: false }]
  const lowerText = text.toLowerCase()
  const lowerKeyword = keyword.toLowerCase()
  const segments: QueryTextSegment[] = []
  let cursor = 0
  while (cursor < text.length) {
    const index = lowerText.indexOf(lowerKeyword, cursor)
    if (index === -1) {
      segments.push({ text: text.slice(cursor), match: false })
      break
    }
    if (index > cursor) segments.push({ text: text.slice(cursor, index), match: false })
    segments.push({ text: text.slice(index, index + keyword.length), match: true })
    cursor = index + keyword.length
  }
  return segments.length > 0 ? segments : [{ text, match: false }]
}

/**
 * 中心资产搜索：按资产名与类型名（如「知识」「智能体」）匹配，大小写不敏感。
 * 空查询（含纯空白）不返回任何候选：浮层只在用户输入后才展示结果。
 */
export function filterCentersByName<T extends { kind: AssetKind; name: string }>(
  centers: readonly T[],
  query: string,
): T[] {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return []
  return centers.filter((center) => {
    const kindLabel = getReferenceKindBadge(center.kind).label.toLowerCase()
    return center.name.toLowerCase().includes(keyword) || kindLabel.includes(keyword)
  })
}

/** 用 WikiLink 同一套路径判定获取六类资产的 chip 文案与配色。 */
export function getReferenceKindBadge(kind: AssetKind): ReferenceKindBadge {
  const path = kind === 'skills'
    ? 'skills/__reference__/SKILL.md'
    : kind === 'workflows'
      ? 'workflows/__reference__/WORKFLOW.md'
      : `${kind}/__reference__.md`
  const style = getReferenceType(path)
  return { label: style.icon, color: style.color, bgColor: style.bgColor }
}

/** 把主进程的 { nodes, edges } 映射为 ForceGraph2D 需要的 { nodes, links }，不改引用语义。 */
export function toReferenceForceGraphData(graph: ReferenceGraphData): ReferenceForceGraphData {
  return {
    nodes: graph.nodes.map((node) => ({ ...node, id: referenceNodeId(node.kind, node.name) })),
    links: graph.edges.map((edge) => ({ ...edge, source: edge.from, target: edge.to })),
  }
}

/** 审核详情固定文案；N 为直接入向资产数（去重，由主进程保证）。 */
export function referenceImpactText(count: number): string {
  return i18n.t('reference:model.impact', { count })
}
