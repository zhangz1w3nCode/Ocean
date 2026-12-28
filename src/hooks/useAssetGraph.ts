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
 * 资产图谱数据 Hook
 * @returns 图谱数据
 */
export function useAssetGraph() {
  const [referenceGraph, setReferenceGraph] = useState<ReferenceGraphData>({ nodes: [], edges: [] })

  // 每次挂载都重新读取全资产引用图（主进程不做内存缓存）
  useEffect(() => {
    let cancelled = false
    fetchReferenceGraph()
      .then((graph) => {
        if (!cancelled) setReferenceGraph(graph)
      })
      .catch((error) => {
        console.error('加载资产图谱失败:', error)
        if (!cancelled) setReferenceGraph({ nodes: [], edges: [] })
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 计算图谱数据
  const graphData = useMemo<GraphData>(() => {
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
        inDegree: 0,
        outDegree: 0,
      })
      nodeDegreeMap.set(id, { inDegree: 0, outDegree: 0 })
    })

    // 2. 创建链接，同时计算出入度
    referenceGraph.edges.forEach((edge) => {
      if (edge.from === edge.to) return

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
        const sourceDegree = nodeDegreeMap.get(edge.from)
        const targetDegree = nodeDegreeMap.get(edge.to)
        if (sourceDegree) {
          sourceDegree.outDegree += 1
        }
        if (targetDegree) {
          targetDegree.inDegree += 1
        }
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
  }, [referenceGraph])

  const hasGraph = graphData.nodes.length > 0

  return { graphData, hasGraph }
}
