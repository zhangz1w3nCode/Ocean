import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
import { appendUniqueAssets, loadAssetsPageWithIndex, type AssetDataSource } from '../services/assetIndexData'
import type { AssetSaveOutcome, KnowledgeFile } from '../types'
import { notifyQueuedAsset, notifyUnchangedAsset } from '../utils/reviewFeedback'
import {
  saveKnowledgeFilesToLocal,
  saveSingleKnowledgeFileToLocal,
  loadKnowledgeFilesFromLocal,
  deleteKnowledgeFileFromLocal,
} from '../utils/storage'

interface KnowledgeState {
  knowledgeFiles: KnowledgeFile[]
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
  setKnowledgeFiles: (knowledges: KnowledgeFile[]) => void
  addKnowledgeFile: (knowledge: KnowledgeFile) => Promise<AssetSaveOutcome>
  updateKnowledgeFile: (id: string, updates: Partial<KnowledgeFile>) => Promise<AssetSaveOutcome>
  deleteKnowledgeFile: (id: string) => Promise<boolean>
  loadKnowledgeFiles: (options?: LoadOptions) => Promise<void>
  loadMore: () => Promise<void>
  /** 项目/资产来源切换：作废进行中的加载，旧结果不写回 */
  invalidate: () => void
}

const loadKnowledgeFilesSingleFlight = createSingleFlight<void>()

export const useKnowledgeStore = create<KnowledgeState>((set, get) => ({
  knowledgeFiles: [],
  isLoaded: false,
  loadedAt: 0,
  dataSource: 'loader',
  total: 0,
  nextCursor: null,
  isLoadingMore: false,

  setKnowledgeFiles: (knowledgeFiles) => {
    set({ knowledgeFiles, total: knowledgeFiles.length, nextCursor: null })
    // 自动保存到本地
    saveKnowledgeFilesToLocal(knowledgeFiles)
  },

  addKnowledgeFile: async (knowledge) => {
    // 保存的真实 error 原样返回给调用方播报（不能吞成 boolean，P2）
    const res = await saveSingleKnowledgeFileToLocal(knowledge)
    // 无内容变更（剥离审核字段后与线上一致）：什么都没入队，提示与 CLI 同一句
    if (res.unchanged) {
      notifyUnchangedAsset()
      return res
    }
    if (res.queued) {
      notifyQueuedAsset('knowledges', knowledge.filepath || knowledge.name)
      return res
    }
    if (res.success) {
      set({ knowledgeFiles: [knowledge, ...get().knowledgeFiles] })
    }
    return res
  },

  updateKnowledgeFile: async (id, updates) => {
    const newKnowledges = get().knowledgeFiles.map((knowledge) =>
      knowledge.id === id ? { ...knowledge, ...updates } : knowledge
    )
    const updated = newKnowledges.find((k) => k.id === id)
    let res: AssetSaveOutcome = { success: true }
    if (updated) {
      res = await saveSingleKnowledgeFileToLocal(updated)
    }
    if (res.unchanged) {
      notifyUnchangedAsset()
      return res
    }
    if (res.queued && updated) {
      notifyQueuedAsset('knowledges', updated.filepath || updated.name)
      return res
    }
    if (res.success) {
      set({ knowledgeFiles: newKnowledges })
    }
    return res
  },

  deleteKnowledgeFile: async (id) => {
    const knowledgeToDelete = get().knowledgeFiles.find((knowledge) => knowledge.id === id)
    if (!knowledgeToDelete) return true
    const deletePath = knowledgeToDelete.filepath ||
      (knowledgeToDelete.category
        ? `${knowledgeToDelete.category}/${knowledgeToDelete.name}`
        : knowledgeToDelete.name)
    const success = await deleteKnowledgeFileFromLocal(deletePath)
    if (success) {
      set({ knowledgeFiles: get().knowledgeFiles.filter((knowledge) => knowledge.id !== id) })
    }
    return success
  },

  loadKnowledgeFiles: (options) => loadKnowledgeFilesSingleFlight(async ({ isCurrent }) => {
    // 开关开且索引可用时走索引；否则回落既有逐文件 loader
    const loaded = await loadAssetsPageWithIndex<KnowledgeFile>('knowledges', loadKnowledgeFilesFromLocal)
    if (!isCurrent()) return
    set({
      knowledgeFiles: loaded.items,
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
      const page = await loadAssetsPageWithIndex<KnowledgeFile>('knowledges', loadKnowledgeFilesFromLocal, { cursor: nextCursor })
      if (get().nextCursor !== nextCursor) return
      if (page.source !== 'index') {
        set({ nextCursor: null })
        return
      }
      set((state) => ({
        knowledgeFiles: appendUniqueAssets(state.knowledgeFiles, page.items),
        nextCursor: page.nextCursor,
        total: page.total >= 0 ? page.total : state.total,
      }))
    } finally {
      set({ isLoadingMore: false })
    }
  },

  invalidate: () => {
    loadKnowledgeFilesSingleFlight.invalidate()
    set({ knowledgeFiles: [], isLoaded: false, loadedAt: 0, dataSource: 'loader', total: 0, nextCursor: null, isLoadingMore: false })
  },
}))
