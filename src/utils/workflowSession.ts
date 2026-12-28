// 工作流编辑会话（编辑器是唯一写入口：提交前不产生任何文件）
import type { Workflow } from '../types'
import type { ReactFlowEdge, ReactFlowNode } from '../types/flow'
import i18n from '../i18n'

export const isNewWorkflowSession = (workflowId?: string | null, newWorkflow?: unknown): boolean =>
  !workflowId && !!newWorkflow

/**
 * 「应用」只跑已通过版本：没有已落盘（无 meta-data）的工作流不可应用；
 * 新建会话（尚未提交审核）由 isNewWorkflowSession 单独判断。
 */
export const canApplyWorkflow = (workflow?: { hasMetadata?: boolean } | null): boolean =>
  workflow?.hasMetadata === true

// 一次编辑会话的目标：磁盘上的工作流，或尚未提交的新建会话（二选一）
export interface WorkflowEditorTarget {
  workflowId: string | null
  newWorkflow: { name: string; description?: string } | null
}

// 画布会话写入口（flowEditorStore 的最小子集，便于纯逻辑测试）
export interface FlowEditorSessionWriter {
  reset: () => void
  initNewWorkflow: (name: string, id: string | null) => void
  loadWorkflow: (nodes: ReactFlowNode[], edges: ReactFlowEdge[], name: string, id: string | null) => void
}

export interface WorkflowLookup {
  getWorkflowById: (id: string) => Workflow | undefined
}

/**
 * 两个编辑目标是否是同一个会话。
 * 目标不同 = 用户请求编辑另一条工作流，必须重建画布会话，不能只换 id。
 */
export const isSameWorkflowEditorTarget = (a: WorkflowEditorTarget, b: WorkflowEditorTarget): boolean => {
  const aId = a.workflowId || null
  const bId = b.workflowId || null
  if (aId !== bId) return false
  const aNew = a.newWorkflow
  const bNew = b.newWorkflow
  if (!aNew || !bNew) return aNew === bNew
  return aNew.name === bNew.name && (aNew.description || '') === (bNew.description || '')
}

/**
 * 按「目标」工作流重建画布会话：先 reset 清掉上一条会话的 nodes/edges/history/selection/
 * 连线源/悬停状态，再从 workflowStore 取目标工作流的图加载。
 *
 * 只能在会话开始或切换目标时调用；不要在无关重渲染里调用，否则会吞掉未保存的编辑。
 * 目标工作流没有节点数据时退化为「开始/结束」初始图（与既有行为一致）。
 */
export const applyWorkflowEditorTarget = (
  editor: FlowEditorSessionWriter,
  lookup: WorkflowLookup,
  target: WorkflowEditorTarget,
): void => {
  editor.reset()
  const workflowId = target.workflowId || null
  if (!workflowId) {
    if (target.newWorkflow) editor.initNewWorkflow(target.newWorkflow.name, null)
    return
  }
  const workflow = lookup.getWorkflowById(workflowId)
  if (workflow && workflow.nodes && workflow.nodes.length > 0) {
    editor.loadWorkflow(workflow.nodes, workflow.edges, workflow.name, workflowId)
  } else {
    editor.initNewWorkflow(workflow?.name || i18n.t('flow:editor.unnamedWorkflow'), workflowId)
  }
}
