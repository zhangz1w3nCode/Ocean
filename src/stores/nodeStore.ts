import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
import { appendUniqueAssets, loadAssetsPageWithIndex, type AssetDataSource } from '../services/assetIndexData'
import type { AssetSaveOutcome, NodeDefinition } from '../types'
import { notifyQueuedAsset, notifyUnchangedAsset } from '../utils/reviewFeedback'
import {
  saveNodeFilesToLocal,
  saveSingleNodeFileToLocal,
  loadSingleNodeFileFromLocal,
  loadNodeFilesFromLocal,
  deleteNodeFileFromLocal,
} from '../utils/storage'

interface NodeState {
  nodeDefinitions: NodeDefinition[]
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
  setNodeDefinitions: (nodes: NodeDefinition[]) => void
  addNodeDefinition: (node: NodeDefinition) => Promise<AssetSaveOutcome>
  updateNodeDefinition: (id: string, updates: Partial<NodeDefinition>) => Promise<AssetSaveOutcome>
  deleteNodeDefinition: (id: string) => Promise<boolean>
  loadNodeDefinitions: (options?: LoadOptions) => Promise<void>
  loadMore: () => Promise<void>
  /** 项目/资产来源切换：作废进行中的加载，旧结果不写回 */
  invalidate: () => void
}

const loadNodeDefinitionsSingleFlight = createSingleFlight<void>()

export const useNodeStore = create<NodeState>((set, get) => ({
  nodeDefinitions: [],
  isLoaded: false,
  loadedAt: 0,
  dataSource: 'loader',
  total: 0,
  nextCursor: null,
  isLoadingMore: false,

  setNodeDefinitions: (nodeDefinitions) => {
    set({ nodeDefinitions, total: nodeDefinitions.length, nextCursor: null })
    // 自动保存到本地（Markdown 格式）
    saveNodeFilesToLocal(nodeDefinitions)
  },

  addNodeDefinition: async (node) => {
    // 保存的真实 error 原样返回给调用方播报（不能吞成 boolean，P2）
    const res = await saveSingleNodeFileToLocal(node)
    if (!res.success) return res
    // 无内容变更（剥离审核字段后与线上一致）：什么都没入队，提示与 CLI 同一句，不再当新建/更新成功
    if (res.unchanged) {
      notifyUnchangedAsset()
      return res
    }
    // 入队：新资产要等审核通过才出现在列表（D1）
    if (res.queued) {
      notifyQueuedAsset('nodes', node.name)
      return res
    }
    const diskNode = await loadSingleNodeFileFromLocal(node.name)
    if (diskNode) {
      set({ nodeDefinitions: [{ ...diskNode, id: node.id }, ...get().nodeDefinitions] })
    } else {
      set({ nodeDefinitions: [node, ...get().nodeDefinitions] })
    }
    return res
  },

  updateNodeDefinition: async (id, updates) => {
    const node = get().nodeDefinitions.find(n => n.id === id)
    if (!node) return { success: false }
    const updatedNode = { ...node, ...updates }
    const res = await saveSingleNodeFileToLocal(updatedNode)
    if (res.unchanged) {
      notifyUnchangedAsset()
      return res
    }
    if (res.queued) {
      notifyQueuedAsset('nodes', updatedNode.name)
      return res
    }
    if (res.success) {
      const diskNode = await loadSingleNodeFileFromLocal(node.name)
      if (diskNode) {
        set({ nodeDefinitions: get().nodeDefinitions.map(n => n.id === id ? { ...diskNode, id: n.id, createdAt: n.createdAt } : n) })
      } else {
        set({ nodeDefinitions: get().nodeDefinitions.map(n => n.id === id ? updatedNode : n) })
      }
    }
    return res
  },

  deleteNodeDefinition: async (id) => {
    const nodeToDelete = get().nodeDefinitions.find((node) => node.id === id)
    if (!nodeToDelete) return true
    const success = await deleteNodeFileFromLocal(nodeToDelete.name)
    if (success) {
      set({ nodeDefinitions: get().nodeDefinitions.filter((node) => node.id !== id) })
    }
    return success
  },

  loadNodeDefinitions: (options) => loadNodeDefinitionsSingleFlight(async ({ isCurrent }) => {
    // 开关开且索引可用时走索引；否则回落既有逐文件 loader
    const loaded = await loadAssetsPageWithIndex<NodeDefinition>('nodes', loadNodeFilesFromLocal)
    if (!isCurrent()) return
    set({
      nodeDefinitions: loaded.items,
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
      const page = await loadAssetsPageWithIndex<NodeDefinition>('nodes', loadNodeFilesFromLocal, { cursor: nextCursor })
      if (get().nextCursor !== nextCursor) return
      if (page.source !== 'index') {
        set({ nextCursor: null })
        return
      }
      set((state) => ({
        nodeDefinitions: appendUniqueAssets(state.nodeDefinitions, page.items),
        nextCursor: page.nextCursor,
        total: page.total >= 0 ? page.total : state.total,
      }))
    } finally {
      set({ isLoadingMore: false })
    }
  },

  invalidate: () => {
    loadNodeDefinitionsSingleFlight.invalidate()
    set({ nodeDefinitions: [], isLoaded: false, loadedAt: 0, dataSource: 'loader', total: 0, nextCursor: null, isLoadingMore: false })
  },
}))
