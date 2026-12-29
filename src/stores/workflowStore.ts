import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
import { appendUniqueAssets, loadAssetsPageWithIndex, type AssetDataSource } from '../services/assetIndexData'
import type { AssetSaveOutcome, Workflow } from '../types'
import type { ReactFlowNode, ReactFlowEdge } from '../types/flow'
import { notifyQueuedAsset, notifyUnchangedAsset } from '../utils/reviewFeedback'
import { newWorkflowId } from '../utils/workflow-generator'
import {
  saveWorkflowToFolder,
  loadAllWorkflowFolders,
  deleteWorkflowFolder,
  renameWorkflowFolder,
} from '../utils/storage'
import i18n from '../i18n'

interface WorkflowState {
  workflows: Workflow[]
  isLoaded: boolean
  /** 最近一次成功加载完成时间（用于启动计划跳过刚加载过的当前页，避免重复读盘） */
  loadedAt: number
  /** 当前列表数据来源：index=索引；loader=旧逐文件 loader */
  dataSource: AssetDataSource
  /** 整类总数（索引 COUNT(*)）；loader 模式等于已加载条数 */
  total: number
  /** 下一页 keyset cursor；null 表示没有更多 */
  nextCursor: string | null
  /** 是否正在追加下一页 */
  isLoadingMore: boolean
  useFolderStructure: boolean // 是否使用新的文件夹结构
  setWorkflows: (workflows: Workflow[]) => void
  addWorkflow: (workflow: Workflow) => void
  updateWorkflow: (id: string, updates: Partial<Workflow>) => void
  deleteWorkflow: (id: string) => Promise<boolean>
  getWorkflowById: (id: string) => Workflow | undefined
  getWorkflowByName: (name: string) => Workflow | undefined
  saveWorkflowData: (
    id: string | null,
    nodes: ReactFlowNode[],
    edges: ReactFlowEdge[],
    newWorkflow?: { name: string; description?: string },
  ) => Promise<AssetSaveOutcome>
  loadWorkflows: (options?: LoadOptions) => Promise<void>
  loadMore: () => Promise<void>
  /** 项目/资产来源切换：作废进行中的加载，旧结果不写回 */
  invalidate: () => void
  // 新增文件夹操作方法
  setUseFolderStructure: (use: boolean) => void
  renameWorkflow: (id: string, newName: string) => Promise<boolean>
}

const loadWorkflowsSingleFlight = createSingleFlight<void>()

export const useWorkflowStore = create<WorkflowState>((set, get) => ({
  workflows: [],
  isLoaded: false,
  loadedAt: 0,
  dataSource: 'loader',
  total: 0,
  nextCursor: null,
  isLoadingMore: false,
  useFolderStructure: true, // 默认使用新的文件夹结构

  setWorkflows: (workflows) => {
    set({ workflows, total: workflows.length, nextCursor: null })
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

  saveWorkflowData: async (id, nodes, edges, newWorkflow) => {
    try {
      // 新建会话没有磁盘文件：用会话里的名称/描述构造一次性的工作流对象，提交时才写盘/入队
      const workflow = id
        ? get().getWorkflowById(id)
        : (newWorkflow
          ? {
              // 稳定 id：落盘 WORKFLOW.md 的 id: 用它，重载后不会变成 name
              id: newWorkflowId(),
              name: newWorkflow.name,
              description: newWorkflow.description || '',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              nodes: [],
              edges: [],
              hasMetadata: true,
            }
          : undefined)
      if (!workflow) return { success: false, error: i18n.t('app:store.errors.workflowNotFound') }

      const updatedWorkflow = {
        ...workflow,
        nodes: [...nodes],
        edges: [...edges],
        nodeCount: nodes.length,
        updatedAt: new Date().toISOString(),
        hasMetadata: true, // 标记为使用新的文件夹结构
      }

      // 不做乐观写入：提交前不修改列表里的图（详情/画布只能看到已通过版本）。
      // 工作流统一按文件夹结构保存（单文件 .md 旧路径已下线）
      const res = await saveWorkflowToFolder(updatedWorkflow, nodes, edges)

      if (res.success) {
        // 无论入队还是直写，都以磁盘为准重载：托管=回到已通过版本，未托管=读回落盘结果
        await get().loadWorkflows()
      }

      // 无内容变更（剥离审核字段后与线上一致）：没入队、线上也不动，提示与 CLI 同一句
      if (res.unchanged) notifyUnchangedAsset()
      // 入队：内容只进审核队列，线上保持已审版本（D1）
      else if (res.queued) notifyQueuedAsset('workflows', updatedWorkflow.name)
      return res
    } catch (error) {
      console.error('保存工作流失败:', error)
      return { success: false, error: String(error) }
    }
  },

  loadWorkflows: (options) => loadWorkflowsSingleFlight(async ({ isCurrent }) => {
    // 工作流统一按文件夹结构加载（.ocean/workflows/<name>/，单文件 .md 旧路径已下线）
    // 开关开且索引可用时走索引；否则回落既有逐文件夹 loader
    const loaded = await loadAssetsPageWithIndex<Workflow>('workflows', loadAllWorkflowFolders)
    if (!isCurrent()) return
    set({
      workflows: loaded.items,
      dataSource: loaded.source,
      total: loaded.source === 'index' ? loaded.total : loaded.items.length,
      nextCursor: loaded.nextCursor,
      isLoaded: true,
      loadedAt: Date.now(),
    })
  }, options),

  loadMore: async () => {
    const { dataSource, nextCursor, isLoadingMore } = get()
    if (dataSource !== 'index' || !nextCursor || isLoadingMore) return
    set({ isLoadingMore: true })
    try {
      const page = await loadAssetsPageWithIndex<Workflow>('workflows', loadAllWorkflowFolders, { cursor: nextCursor })
      if (get().nextCursor !== nextCursor) return
      if (page.source !== 'index') {
        set({ nextCursor: null })
        return
      }
      set((state) => ({
        workflows: appendUniqueAssets(state.workflows, page.items),
        nextCursor: page.nextCursor,
        total: page.total >= 0 ? page.total : state.total,
      }))
    } finally {
      set({ isLoadingMore: false })
    }
  },

  invalidate: () => {
    loadWorkflowsSingleFlight.invalidate()
    // WorkflowsPage 以 isLoaded 作为加载门禁；必须一起复位，否则项目切换后
    // 页面不会重新 load，scheduler 的旧 done 又已清空时也只能看到旧数据。
    set({ workflows: [], isLoaded: false, loadedAt: 0, dataSource: 'loader', total: 0, nextCursor: null, isLoadingMore: false })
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
