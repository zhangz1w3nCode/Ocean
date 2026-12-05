import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from './appStore'
import { useFlowEditorStore } from './flowEditorStore'
import { useWorkflowStore } from './workflowStore'
import type { Workflow } from '../types'
import type { ReactFlowEdge, ReactFlowNode } from '../types/flow'

const node = (id: string, label: string, type: ReactFlowNode['type'] = 'business'): ReactFlowNode => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data: { label },
})

const edge = (id: string, source: string, target: string): ReactFlowEdge => ({
  id,
  source,
  target,
  type: 'default',
})

const workflow = (id: string, name: string, nodes: ReactFlowNode[], edges: ReactFlowEdge[]): Workflow => ({
  id,
  name,
  description: `${name} 描述`,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  nodes,
  edges,
  hasMetadata: true,
})

// A 与 B 的节点集合必须完全不同，才能证明画布不是沿用上一条会话
const WORKFLOW_A = workflow(
  'wf-a',
  'alpha-flow',
  [node('start-1', '开始', 'start'), node('end-1', '结束', 'end'), node('business-alpha-a', 'Alpha统计'), node('business-alpha-b', 'Alpha知识')],
  [edge('e-a1', 'start-1', 'business-alpha-a'), edge('e-a2', 'business-alpha-a', 'business-alpha-b'), edge('e-a3', 'business-alpha-b', 'end-1')],
)

const WORKFLOW_B = workflow(
  'wf-b',
  'beta-flow',
  [node('start-1', '开始', 'start'), node('end-1', '结束', 'end'), node('business-beta-x', 'Beta专属节点')],
  [edge('e-b1', 'start-1', 'business-beta-x'), edge('e-b2', 'business-beta-x', 'end-1')],
)

const flow = () => useFlowEditorStore.getState()
const app = () => useAppStore.getState()
const sorted = (ids: string[]) => [...ids].sort()
const nodeIds = () => sorted(flow().nodes.map((n) => n.id))
const edgeIds = () => sorted(flow().edges.map((e) => e.id))
const A_NODE_IDS = sorted(WORKFLOW_A.nodes.map((n) => n.id))
const B_NODE_IDS = sorted(WORKFLOW_B.nodes.map((n) => n.id))
const A_EDGE_IDS = sorted(WORKFLOW_A.edges.map((e) => e.id))
const B_EDGE_IDS = sorted(WORKFLOW_B.edges.map((e) => e.id))

beforeEach(() => {
  useWorkflowStore.setState({ workflows: [WORKFLOW_A, WORKFLOW_B], isLoaded: true })
  flow().reset()
  useAppStore.setState({
    isEditing: false,
    editingWorkflowId: null,
    editingNewWorkflow: null,
    editorSessionKey: 0,
  })
})

describe('工作流编辑会话：按目标重建画布', () => {
  it('startEditing(A)：画布是 A 的节点/连线，标题是 A', () => {
    app().startEditing('wf-a')

    expect(app().isEditing).toBe(true)
    expect(app().editingWorkflowId).toBe('wf-a')
    expect(flow().workflowId).toBe('wf-a')
    expect(flow().workflowName).toBe('alpha-flow')
    expect(nodeIds()).toEqual(A_NODE_IDS)
    expect(edgeIds()).toEqual(A_EDGE_IDS)
  })

  it('startEditing(A) → startEditing(B)（不关闭）：必须按 B 重建，不残留 A', () => {
    app().startEditing('wf-a')
    app().startEditing('wf-b')

    expect(flow().workflowId).toBe('wf-b')
    expect(flow().workflowName).toBe('beta-flow')
    expect(nodeIds()).toEqual(B_NODE_IDS)
    expect(edgeIds()).toEqual(B_EDGE_IDS)
    // 历史只剩 B 这一条会话
    expect(flow().history).toHaveLength(1)
    expect(sorted(flow().history[0].nodes.map((n) => n.id))).toEqual(B_NODE_IDS)
  })

  it('startEditing(A) → stopEditing() → startEditing(B)：同样是 B', () => {
    app().startEditing('wf-a')
    app().stopEditing()
    app().startEditing('wf-b')

    expect(flow().workflowId).toBe('wf-b')
    expect(nodeIds()).toEqual(B_NODE_IDS)
    expect(edgeIds()).toEqual(B_EDGE_IDS)
  })

  it('新建会话后 startEditing(B)：是 B 的真实图，不残留新建会话的开始/结束', () => {
    app().startEditing(null, { name: '会话工作流', description: '' })
    // 新建会话：工作流 id 为空，画布只有开始/结束
    expect(flow().workflowId).toBeNull()
    expect(nodeIds()).toEqual(['end-1', 'start-1'])

    app().startEditing('wf-b')

    expect(flow().workflowId).toBe('wf-b')
    expect(flow().workflowName).toBe('beta-flow')
    expect(nodeIds()).toEqual(B_NODE_IDS)
    expect(edgeIds()).toEqual(B_EDGE_IDS)
  })

  it('切目标会丢弃上一条会话未保存的改动（画布以目标工作流为准）', () => {
    app().startEditing('wf-a')
    // 模拟用户在 A 的画布上加了未保存的节点
    flow().addNode(node('business-unsaved', '未保存节点'))
    flow().selectNode('business-alpha-a')
    expect(nodeIds()).toEqual(sorted([...A_NODE_IDS, 'business-unsaved']))

    app().startEditing('wf-b')

    expect(nodeIds()).toEqual(B_NODE_IDS)
    expect(nodeIds()).not.toContain('business-unsaved')
    expect(flow().selectedNodeId).toBeNull()
    expect(flow().selectedNodeIds).toEqual([])
    expect(flow().history).toHaveLength(1)
  })

  it('重复 startEditing 同一条工作流不重建会话（不能吞掉未保存的编辑）', () => {
    app().startEditing('wf-a')
    const keyAfterStart = app().editorSessionKey
    flow().addNode(node('business-unsaved', '未保存节点'))

    app().startEditing('wf-a')

    expect(nodeIds()).toContain('business-unsaved')
    expect(app().editorSessionKey).toBe(keyAfterStart)
  })

  it('切目标时 editorSessionKey 自增（编辑器据此整体重挂载）', () => {
    app().startEditing('wf-a')
    const afterA = app().editorSessionKey
    app().startEditing('wf-b')
    expect(app().editorSessionKey).toBe(afterA + 1)

    app().stopEditing()
    app().startEditing('wf-b')
    expect(app().editorSessionKey).toBe(afterA + 2)
  })
})