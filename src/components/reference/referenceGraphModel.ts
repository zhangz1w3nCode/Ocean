import type { AssetKind, ReferenceEdge, ReferenceGraphData, ReferenceNode } from '../../types'
import { getReferenceType } from '../ui/MarkdownRenderer/WikiLink'

export const REFERENCE_KIND_ORDER: AssetKind[] = [
  'agents',
  'nodes',
  'resources',
  'knowledges',
  'skills',
  'workflows',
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
  return `本次变更影响 ${count} 处引用`
}
