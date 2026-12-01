/**
 * 工作流图校验（与桌面端工作流编辑器的 validateWorkflow 同一套规则）。
 *
 * 纯函数、无文件/electron 依赖：桌面端编辑器与 CLI 的 `workflow save` / `workflow import`
 * 共用这一份实现，避免规则分叉。返回 null 表示通过，否则返回面向用户的中文错误。
 */

export interface FlowGraphLike {
  nodes?: ReadonlyArray<any> | null
  edges?: ReadonlyArray<any> | null
}

const asArray = (value: unknown): any[] => (Array.isArray(value) ? value as any[] : [])

export function validateFlow(flow: FlowGraphLike | null | undefined): string | null {
  const nodes = asArray(flow?.nodes)
  const edges = asArray(flow?.edges)

  if (nodes.length === 0) {
    return '工作流不能为空，请添加节点'
  }

  const startNodes = nodes.filter((n) => n?.type === 'start')
  const endNodes = nodes.filter((n) => n?.type === 'end')

  if (startNodes.length === 0) {
    return '缺少起始节点，请添加一个起始节点'
  }
  if (endNodes.length === 0) {
    return '缺少结束节点，请添加一个结束节点'
  }

  for (const startNode of startNodes) {
    if (!edges.some((e) => e?.source === startNode.id)) {
      return '起始节点没有连接到其他节点'
    }
  }

  for (const endNode of endNodes) {
    if (!edges.some((e) => e?.target === endNode.id)) {
      return '结束节点没有连接到其他节点'
    }
  }

  for (const node of nodes) {
    if (node?.type === 'start' || node?.type === 'end') continue
    const hasOut = edges.some((e) => e?.source === node.id)
    const hasIn = edges.some((e) => e?.target === node.id)
    if (!hasOut && !hasIn) {
      return '存在没有连接到任何其他节点的孤立节点'
    }
  }

  // decision 节点的每个分支都必须连出（sourceHandle = branch.id）
  for (const node of nodes) {
    if (node?.type !== 'decision') continue
    const branches = asArray(node.data?.branches)
    if (branches.length === 0) continue
    for (const branch of branches) {
      if (!edges.some((e) => e?.source === node.id && e?.sourceHandle === branch?.id)) {
        return '存在分支节点的分支未连接，请检查分支连线'
      }
    }
  }

  // 所有非 start 节点都必须能从 start 到达（visited 集合允许环）
  const adjacency = new Map<string, string[]>()
  for (const node of nodes) adjacency.set(node.id, [])
  for (const edge of edges) {
    if (adjacency.has(edge?.source)) adjacency.get(edge.source)!.push(edge?.target)
  }

  const visited = new Set<string>()
  const queue = [...startNodes.map((n) => n.id)]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    for (const neighbor of adjacency.get(current) || []) {
      if (!visited.has(neighbor)) queue.push(neighbor)
    }
  }

  for (const node of nodes) {
    if (node?.type === 'start') continue
    if (!visited.has(node.id)) {
      return '存在无法从起始节点到达的节点，请检查节点连线'
    }
  }

  return null
}