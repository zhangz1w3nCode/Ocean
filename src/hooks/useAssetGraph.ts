/**
 * 资产图谱数据计算 Hook
 * 从全资产引用图中提取节点与关系，构建 Force Graph 数据格式
 */

import { useEffect, useMemo, useState } from 'react'
import { fetchReferenceGraph } from '../utils/referenceApi'
import type { ReferenceGraphData } from '../types'

/**
 * 图谱节点数据
 */
export interface GraphNode {
  id: string
  name: string
  description?: string
  tags?: string[]
  /** 目标资产不存在（悬空引用）时由 referenceGraph 标记，UI 仍需保留该节点。 */
  missing?: boolean
  inDegree: number    // 入度（被引用次数）
  outDegree: number   // 出度（引用其他节点次数）
  // Force Graph 运行时添加的属性
  x?: number
  y?: number
  vx?: number
  vy?: number
  fx?: number
  fy?: number
}

/**
 * 图谱链接数据
 */
export interface GraphLink {
  source: string | GraphNode
  target: string | GraphNode
  label: string
}

/**
 * 图谱数据
 */
export interface GraphData {
  nodes: GraphNode[]
  links: GraphLink[]
}

/**
 * 把 referenceGraph IPC 的结构转换成 Force Graph 数据。
 *
 * 约定（与 electron/core/reference-graph.ts 保持一致）：
 * - 节点 id 固定为 `<kind>/<name>`；missing 目标由主进程放在 nodes 里，这里保留并标记。
 * - 自环不生成链接，也不计入出入度。
 * - 同一对 from/to 的重复边只保留第一条，出入度也只计一次。
 * - 只有边没有节点（或边的端点不在 nodes 里）时不制造悬空链接，返回空图。
 */
export function buildAssetGraphData(referenceGraph: ReferenceGraphData): GraphData {
  const nodes: GraphNode[] = []
  const links: GraphLink[] = []
  const linkSet = new Set<string>() // 用于去重
  const nodeDegreeMap = new Map<string, { inDegree: number; outDegree: number }>()

  // 1. 初始化所有资产节点和出入度
  referenceGraph.nodes.forEach((asset) => {
    const id = `${asset.kind}/${asset.name}`
    nodes.push({
      id,
      name: asset.name,
      ...(asset.missing ? { missing: true } : {}),
      inDegree: 0,
      outDegree: 0,
    })
    nodeDegreeMap.set(id, { inDegree: 0, outDegree: 0 })
  })

  // 只有边没有节点时视为空图：Force Graph 不接受指向不存在节点的链接。
  if (nodes.length === 0) return { nodes: [], links: [] }

  // 2. 创建链接，同时计算出入度
  referenceGraph.edges.forEach((edge) => {
    if (edge.from === edge.to) return

    const sourceDegree = nodeDegreeMap.get(edge.from)
    const targetDegree = nodeDegreeMap.get(edge.to)
    if (!sourceDegree || !targetDegree) return

    // 创建链接的唯一标识（避免重复）
    const linkKey = `${edge.from}-${edge.to}`

    if (!linkSet.has(linkKey)) {
      linkSet.add(linkKey)

      links.push({
        source: edge.from,
        target: edge.to,
        label: edge.relation || '',
      })

      // 更新出入度
      sourceDegree.outDegree += 1
      targetDegree.inDegree += 1
    }
  })

  // 3. 将计算好的出入度更新到节点数据
  nodes.forEach((node) => {
    const degree = nodeDegreeMap.get(node.id)
    if (degree) {
      node.inDegree = degree.inDegree
      node.outDegree = degree.outDegree
    }
  })

  return { nodes, links }
}

/**
 * 读取资产引用图；IPC 失败时返回空图并记录错误，避免未处理的 Promise rejection。
 * 抽成独立函数便于单测覆盖失败路径（Hook 本体依赖挂载后的 effect）。
 */
export async function fetchAssetGraphSafely(
  fetcher: () => Promise<ReferenceGraphData> = fetchReferenceGraph,
): Promise<ReferenceGraphData> {
  try {
    return await fetcher()
  } catch (error) {
    console.error('加载资产图谱失败:', error)
    return { nodes: [], edges: [] }
  }
}

/**
 * 资产图谱数据 Hook
 * @returns 图谱数据
 */
export function useAssetGraph() {
  const [referenceGraph, setReferenceGraph] = useState<ReferenceGraphData>({ nodes: [], edges: [] })

  // 每次挂载都重新读取全资产引用图（主进程不做内存缓存）
  useEffect(() => {
    let cancelled = false
    fetchAssetGraphSafely()
      .then((graph) => {
        if (!cancelled) setReferenceGraph(graph)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 计算图谱数据
  const graphData = useMemo<GraphData>(() => buildAssetGraphData(referenceGraph), [referenceGraph])

  const hasGraph = graphData.nodes.length > 0

  return { graphData, hasGraph }
}
