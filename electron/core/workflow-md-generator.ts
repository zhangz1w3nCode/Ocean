/**
 * 工作流 WORKFLOW.md 生成器（从 src/utils/workflow-generator.ts 移植）
 * 纯字符串操作，无 React 依赖
 * 输入：workflow 对象 + nodes 数组 + edges 数组
 * 输出：WORKFLOW.md 全文字符串
 */

// 工作流稳定 id：wf-<毫秒时间戳>。落盘进 WORKFLOW.md 的 id: 字段
// （旧文件没有 id: 时读侧退化为 name，下一次保存自然补齐）。
export function newWorkflowId(): string {
  return `wf-${Date.now()}`
}

// 有 id 就沿用；没有就现场生成并回写到对象上，
// 保证同一次保存里写进 md 的 id 与内存对象一致。
export function ensureWorkflowId(workflow: any): string {
  const existing = typeof workflow?.id === 'string' ? workflow.id.trim() : ''
  if (existing) {
    if (workflow.id !== existing) workflow.id = existing
    return existing
  }
  const generated = newWorkflowId()
  if (workflow) workflow.id = generated
  return generated
}

export type WorkflowMdLanguage = 'zh-CN' | 'en-US'

interface WorkflowMdLabels {
  start: string
  end: string
  process: string
  decision: string
  conditionPrefix: string
  defaultBranch: string
  otherBranch: string
  mermaidNodes: string
  mermaidConnections: string
  description: string
  inputs: string
  outputs: string
  flow: string
  nodes: string
  nodeTableHeader: string
  nodeTableDivider: string
  mandatoryTitle: string
  mandatory: string[]
  prohibitedTitle: string
  prohibited: string[]
  bestPracticesTitle: string
  executionFlowTitle: string
  executionFlow: string[]
}

const WORKFLOW_MD_LABELS: Record<WorkflowMdLanguage, WorkflowMdLabels> = {
  'zh-CN': {
    start: '开始',
    end: '结束',
    process: '处理',
    decision: '判断',
    conditionPrefix: '判断内容: ',
    defaultBranch: '默认',
    otherBranch: '其他',
    mermaidNodes: '节点定义',
    mermaidConnections: '流程连接',
    description: '描述',
    inputs: '输入物料',
    outputs: '输出产物',
    flow: '流程',
    nodes: '节点',
    nodeTableHeader: '| 节点名称 | 执行内容 |',
    nodeTableDivider: '|----------|----------|',
    mandatoryTitle: '强制事项',
    mandatory: [
      '- 强制创建一个`TodoList`列表来跟踪整个`流程`',
      '- 强制严格按照`流程`执行 禁止跳过任何`流程`中的阶段',
      '- `执行内容`中如果有文件路径代表这是该节点需要执行的任务 必须强制读取和完成',
      '- 强制遵循`渐进式加载节点文件详情原则` 先查看并且理解`流程`整体内容 等你执行到某个节点之后才去查看`节点`中对应的具体内容`执行内容`',
      '- 强制节点重试：如果执行某个节点没有达到预期那么尝试重试2次再进行下一个节点',
    ],
    prohibitedTitle: '禁止事项',
    prohibited: [
      '- 禁止直接读取`执行内容`的文件',
      '- 禁止编造/假设/伪造/杜撰/猜测/说谎一切信息',
    ],
    bestPracticesTitle: '最佳实践',
    executionFlowTitle: '执行流程',
    executionFlow: [
      '- 1.查看WORKFLOW.md文件',
      '- 2.理解`流程`整体内容 不查看节点具体文件',
      '- 3.创建`TodoList`',
      '- 4.按照`流程`中的节点执行',
      '- 5.查看到`xxx`节点名称',
      '- 6.通过`节点`中的节点名称映射到具体执行内容文件或者任务描述',
      '- 7.读取并且节点的执行内容',
      '- 8.如果执行成功更新`TodoList`任务状态 执行下一个节点 如果执行不成功执行重试',
      '- 9.执行下一个节点 循环`读取节点`->`查看节点任务详情`->`执行节点`-`更新任务状态`执行到结束节点结束流程',
    ],
  },
  'en-US': {
    start: 'Start',
    end: 'End',
    process: 'Process',
    decision: 'Decision',
    conditionPrefix: 'Condition: ',
    defaultBranch: 'Default',
    otherBranch: 'Other',
    mermaidNodes: 'node definitions',
    mermaidConnections: 'flow connections',
    description: 'Description',
    inputs: 'Inputs',
    outputs: 'Outputs',
    flow: 'Flow',
    nodes: 'Nodes',
    nodeTableHeader: '| Node | Execution content |',
    nodeTableDivider: '|------|-------------------|',
    mandatoryTitle: 'Mandatory',
    mandatory: [
      '- Create a `TodoList` to track the entire `flow`',
      '- Strictly follow the `flow`; never skip any stage in the `flow`',
      '- If `execution content` contains a file path, it is the task this node must execute; read and complete it',
      '- Follow the `progressive node-file loading principle`: first read and understand the whole `flow`; only after reaching a node, look at that node\'s `execution content`',
      '- Node retry: if a node does not meet expectations, retry up to 2 times before moving to the next node',
    ],
    prohibitedTitle: 'Prohibited',
    prohibited: [
      '- Do not read the file referenced by `execution content` directly',
      '- Do not fabricate, assume, forge, invent, guess, or lie about any information',
    ],
    bestPracticesTitle: 'Best practices',
    executionFlowTitle: 'Execution flow',
    executionFlow: [
      '- 1. Read the WORKFLOW.md file',
      '- 2. Understand the whole `flow`; do not open individual node files yet',
      '- 3. Create a `TodoList`',
      '- 4. Execute the nodes in the `flow`',
      '- 5. When you reach a node named `xxx`',
      '- 6. Map the node name via `nodes` to the concrete execution-content file or task description',
      '- 7. Read the node\'s execution content',
      '- 8. On success, update the `TodoList` task status and move to the next node; on failure, retry',
      '- 9. Move to the next node and loop `read node` -> `view node task details` -> `execute node` -> `update task status` until the end node finishes the flow',
    ],
  },
}

export function generateWorkflowMd(workflow: any, nodes: any[], edges: any[], language: WorkflowMdLanguage = 'zh-CN'): string {
  const L = WORKFLOW_MD_LABELS[language === 'en-US' ? 'en-US' : 'zh-CN']
  const workflowId = ensureWorkflowId(workflow)
  const nodeMap = new Map<string, any>()
  const outgoingEdges = new Map<string, any[]>()

  nodes.forEach(node => {
    nodeMap.set(node.id, node)
    outgoingEdges.set(node.id, [])
  })

  edges.forEach(edge => {
    const outList = outgoingEdges.get(edge.source) || []
    outList.push(edge)
    outgoingEdges.set(edge.source, outList)
  })

  const getMermaidNodeId = (node: any): string => {
    if (!node) return ''
    if (node.type === 'start') return 'start_node'
    if (node.type === 'end') return 'end_node'
    if (node.type === 'business') {
      return node.data?.nodeDefName || node.data?.label || node.id
    }
    if (node.type === 'local') {
      return node.data?.localNodeName || node.data?.label || node.id
    }
    if (node.type === 'process') {
      return `process_${node.id.replace(/[^a-zA-Z0-9]/g, '_')}`
    }
    if (node.type === 'decision') {
      const label = node.data?.label || 'decision'
      return `decision_${label.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_').substring(0, 20)}`
    }
    return node.id.replace(/[^a-zA-Z0-9]/g, '_')
  }

  const getNodeDisplayText = (node: any): string => {
    if (!node) return ''
    if (node.type === 'start') return L.start
    if (node.type === 'end') return L.end
    if (node.type === 'business') {
      return node.data?.label || node.data?.nodeDefName || node.id
    }
    if (node.type === 'local') {
      return node.data?.label || node.data?.localNodeName || node.id
    }
    if (node.type === 'process') {
      return node.data?.label || node.data?.content?.slice(0, 20) || L.process
    }
    if (node.type === 'decision') {
      const label = node.data?.label || L.decision
      const condition = node.data?.condition
      if (condition) {
        const truncatedCondition = condition.length > 30 ? condition.slice(0, 30) + '...' : condition
        return `${label}<br/>${L.conditionPrefix}${truncatedCondition}`
      }
      return label
    }
    return node.id
  }

  const getNodeShape = (node: any): { prefix: string, suffix: string } => {
    if (!node) return { prefix: '', suffix: '' }
    if (node.type === 'start' || node.type === 'end') {
      return { prefix: '([', suffix: '])' }
    }
    if (node.type === 'decision') {
      return { prefix: '{', suffix: '}' }
    }
    return { prefix: '[', suffix: ']' }
  }

  const generateMermaidFlowchart = (): string => {
    const mermaidLines: string[] = []
    mermaidLines.push('```mermaid')
    mermaidLines.push('flowchart TD')
    mermaidLines.push('')

    const definedNodes = new Set<string>()
    const nodeDefinitions: string[] = []
    const connectionLines: string[] = []

    nodes.forEach(node => {
      const nodeId = getMermaidNodeId(node)
      if (definedNodes.has(nodeId)) return
      definedNodes.add(nodeId)

      const displayText = getNodeDisplayText(node)
      const shape = getNodeShape(node)
      nodeDefinitions.push(`    ${nodeId}${shape.prefix}"${displayText}"${shape.suffix}`)
    })

    const decisionBranches = new Map<string, Map<string, string>>()
    nodes.forEach(node => {
      if (node.type === 'decision' && node.data?.branches) {
        const branchMap = new Map<string, string>()
        node.data.branches.forEach((branch: any) => {
          // 兜底分支在数据里固定用中文哨兵 '其他'（与 GUI/CLI 的 branch.name 一致）；
          // 生成文档时按当前语言渲染，内部值不变，避免靠显示名做身份判断。
          const name = typeof branch.name === 'string' ? branch.name : ''
          branchMap.set(branch.id, name === '其他' ? L.otherBranch : (name || L.defaultBranch))
        })
        decisionBranches.set(node.id, branchMap)
      }
    })

    edges.forEach(edge => {
      const sourceNode = nodeMap.get(edge.source)
      const targetNode = nodeMap.get(edge.target)
      if (!sourceNode || !targetNode) return

      const sourceId = getMermaidNodeId(sourceNode)
      const targetId = getMermaidNodeId(targetNode)

      let label = ''
      if (edge.branchId && sourceNode.type === 'decision') {
        const branchMap = decisionBranches.get(sourceNode.id)
        if (branchMap && branchMap.has(edge.branchId)) {
          label = `|${branchMap.get(edge.branchId)}|`
        } else if (edge.branchDescription) {
          label = `|${edge.branchDescription.substring(0, 10)}|`
        }
      }

      if (label) {
        connectionLines.push(`    ${sourceId} -->${label} ${targetId}`)
      } else {
        connectionLines.push(`    ${sourceId} --> ${targetId}`)
      }
    })

    mermaidLines.push(`    %% ${L.mermaidNodes}`)
    nodeDefinitions.forEach(line => mermaidLines.push(line))
    mermaidLines.push('')
    mermaidLines.push(`    %% ${L.mermaidConnections}`)
    connectionLines.forEach(line => mermaidLines.push(line))
    mermaidLines.push('```')

    return mermaidLines.join('\n')
  }

  const getNodeFilePath = (node: any): string => {
    if (!node) return ''
    if (node.type === 'business') {
      const nodeName = node.data?.nodeDefName || node.data?.label || node.id
      return `nodes/${nodeName}.md`
    } else if (node.type === 'local') {
      const nodeName = node.data?.localNodeName || node.data?.label || node.id
      return `workflows/${workflow.name}/nodes/${nodeName}.md`
    } else if (node.type === 'process') {
      return node.data?.content || ''
    }
    return ''
  }

  const getNodeName = (node: any): string => {
    if (!node) return ''
    return node.data?.label || node.data?.nodeDefName || node.data?.localNodeName || node.id
  }

  const lines: string[] = []

  lines.push('---')
  lines.push(`type: workflow`)
  lines.push(`id: ${workflowId}`)
  lines.push(`name: ${workflow.name}`)
  if (workflow.description) {
    lines.push(`description: ${workflow.description}`)
  }
  lines.push('---')
  lines.push('')

  lines.push(`# ${workflow.name}`)
  lines.push('')

  if (workflow.description) {
    lines.push(`## ${L.description}`)
    lines.push(`- ${workflow.description}`)
    lines.push('')
  }

  if (workflow.inputs && workflow.inputs.length > 0) {
    lines.push(`## ${L.inputs}`)
    workflow.inputs.forEach((input: string) => {
      lines.push(`- ${input}`)
    })
    lines.push('')
  }

  if (workflow.outputs && workflow.outputs.length > 0) {
    lines.push(`## ${L.outputs}`)
    workflow.outputs.forEach((output: string) => {
      lines.push(`- ${output}`)
    })
    lines.push('')
  }

  lines.push(`## ${L.flow}`)
  lines.push('')
  lines.push(generateMermaidFlowchart())
  lines.push('')

  const executableNodes = nodes.filter((n: any) =>
    n.type === 'business' || n.type === 'local' || n.type === 'process'
  )

  if (executableNodes.length > 0) {
    lines.push(`## ${L.nodes}`)
    lines.push('')
    lines.push(L.nodeTableHeader)
    lines.push(L.nodeTableDivider)

    executableNodes.forEach((node: any) => {
      const name = getNodeName(node)
      const path = getNodeFilePath(node)
      lines.push(`| ${name} | \`${path}\` |`)
    })
    lines.push('')
  }

  lines.push(`## ${L.mandatoryTitle}`)
  L.mandatory.forEach((line) => lines.push(line))

  lines.push(`## ${L.prohibitedTitle}`)
  L.prohibited.forEach((line) => lines.push(line))

  lines.push(`## ${L.bestPracticesTitle}`)
  lines.push(`### ${L.executionFlowTitle}`)
  L.executionFlow.forEach((line) => lines.push(line))

  if (workflow.customFields && workflow.customFields.length > 0) {
    workflow.customFields.forEach((field: any) => {
      lines.push(`## ${field.name}`)
      lines.push(field.value)
      lines.push('')
    })
  }

  return lines.join('\n')
}
