import { create } from 'zustand'
import type { AssetSaveOutcome, Workflow } from '../types'
import type { ReactFlowNode, ReactFlowEdge } from '../types/flow'
import { notifyQueuedAsset } from '../utils/reviewFeedback'
import {
  saveWorkflowToFolder,
  loadAllWorkflowFolders,
  deleteWorkflowFolder,
  renameWorkflowFolder,
} from '../utils/storage'

interface WorkflowState {
  workflows: Workflow[]
  isLoaded: boolean
  useFolderStructure: boolean // 是否使用新的文件夹结构
  setWorkflows: (workflows: Workflow[]) => void
  addWorkflow: (workflow: Workflow) => void
  updateWorkflow: (id: string, updates: Partial<Workflow>) => void
  deleteWorkflow: (id: string) => Promise<boolean>
  getWorkflowById: (id: string) => Workflow | undefined
  getWorkflowByName: (name: string) => Workflow | undefined
  saveWorkflowData: (id: string, nodes: ReactFlowNode[], edges: ReactFlowEdge[]) => Promise<AssetSaveOutcome>
  loadWorkflows: () => Promise<void>
  // 新增文件夹操作方法
  setUseFolderStructure: (use: boolean) => void
  renameWorkflow: (id: string, newName: string) => Promise<boolean>
}

export const useWorkflowStore = create<WorkflowState>((set, get) => ({
  workflows: [],
  isLoaded: false,
  useFolderStructure: true, // 默认使用新的文件夹结构

  setWorkflows: (workflows) => {
    set({ workflows })
  },

  setUseFolderStructure: (use) => {
    set({ useFolderStructure: use })
  },

  addWorkflow: (workflow) =>
    set((state) => {
      const newWorkflows = [workflow, ...state.workflows]
      return { workflows: newWorkflows }
    }),

  updateWorkflow: (id, updates) =>
    set((state) => {
      const newWorkflows = state.workflows.map((wf) =>
        wf.id === id ? { ...wf, ...updates, updatedAt: new Date().toISOString() } : wf
      )
      return { workflows: newWorkflows }
    }),

  deleteWorkflow: async (id) => {
    const workflow = get().workflows.find((wf) => wf.id === id)
    if (!workflow) return false
    const success = await deleteWorkflowFolder(workflow.name)
    if (success) {
      set({ workflows: get().workflows.filter((wf) => wf.id !== id) })
    }
    return success
  },

  getWorkflowById: (id) => get().workflows.find((wf) => wf.id === id),

  getWorkflowByName: (name) => get().workflows.find((wf) => wf.name === name),

  saveWorkflowData: async (id, nodes, edges) => {
    try {
      const workflow = get().getWorkflowById(id)
      if (!workflow) return { success: false, error: '工作流不存在' }

      const updatedWorkflow = {
        ...workflow,
        nodes: [...nodes],
        edges: [...edges],
        nodeCount: nodes.length,
        updatedAt: new Date().toISOString(),
        hasMetadata: true, // 标记为使用新的文件夹结构
      }

      // 更新 store
      set((state) => ({
        workflows: state.workflows.map((wf) =>
          wf.id === id ? updatedWorkflow : wf
        ),
      }))

      // 工作流统一按文件夹结构保存（单文件 .md 旧路径已下线）
      const res = await saveWorkflowToFolder(updatedWorkflow, nodes, edges)

      // 入队：内容只进审核队列，线上保持已审版本（D1）
      if (res.queued) notifyQueuedAsset('workflows', updatedWorkflow.name)
      return res
    } catch (error) {
      console.error('保存工作流失败:', error)
      return { success: false, error: String(error) }
    }
  },

  loadWorkflows: async () => {
    // 工作流统一按文件夹结构加载（.ocean/workflows/<name>/，单文件 .md 旧路径已下线）
    const folderWorkflows = await loadAllWorkflowFolders()
    set({ workflows: folderWorkflows || [], isLoaded: true })
  },

  renameWorkflow: async (id, newName) => {
    try {
      const workflow = get().getWorkflowById(id)
      if (!workflow) return false

      const oldName = workflow.name

      // 更新 store
      set((state) => ({
        workflows: state.workflows.map((wf) =>
          wf.id === id ? { ...wf, name: newName, updatedAt: new Date().toISOString() } : wf
        ),
      }))

      // 重命名文件或文件夹
      if (workflow.hasMetadata) {
        await renameWorkflowFolder(oldName, newName)
      }

      return true
    } catch (error) {
      console.error('重命名工作流失败:', error)
      return false
    }
  },
}))