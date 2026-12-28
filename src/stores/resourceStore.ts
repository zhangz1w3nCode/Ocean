import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
import { loadAssetsWithIndex, type AssetDataSource } from '../services/assetIndexData'
import type { AssetSaveOutcome, ResourceFile } from '../types'
import { notifyQueuedAsset, notifyUnchangedAsset } from '../utils/reviewFeedback'
import {
  saveResourceFilesToLocal,
  saveSingleResourceFileToLocal,
  loadSingleResourceFileFromLocal,
  loadResourceFilesFromLocal,
  deleteResourceFileFromLocal,
} from '../utils/storage'

interface ResourceState {
  resourceFiles: ResourceFile[]
  isLoaded: boolean
  /** 最近一次成功加载完成时间（用于启动计划跳过刚加载过的当前页，避免重复读盘） */
  loadedAt: number
  /** 当前列表数据来源：index=索引；loader=旧逐文件 loader */
  dataSource: AssetDataSource
  setResourceFiles: (resources: ResourceFile[]) => void
  addResourceFile: (resource: ResourceFile) => Promise<AssetSaveOutcome>
  updateResourceFile: (id: string, updates: Partial<ResourceFile>) => Promise<AssetSaveOutcome>
  deleteResourceFile: (id: string) => Promise<boolean>
  loadResourceFiles: (options?: LoadOptions) => Promise<void>
  /** 项目/资产来源切换：作废进行中的加载，旧结果不写回 */
  invalidate: () => void
}

const loadResourceFilesSingleFlight = createSingleFlight<void>()

export const useResourceStore = create<ResourceState>((set, get) => ({
  resourceFiles: [],
  isLoaded: false,
  loadedAt: 0,
  dataSource: 'loader',

  setResourceFiles: (resourceFiles) => {
    set({ resourceFiles })
    // 自动保存到本地
    saveResourceFilesToLocal(resourceFiles)
  },

  addResourceFile: async (resource) => {
    // 保存的真实 error 原样返回给调用方播报（不能吞成 boolean，P2）
    const res = await saveSingleResourceFileToLocal(resource)
    // 无内容变更（剥离审核字段后与线上一致）：什么都没入队，提示与 CLI 同一句
    if (res.unchanged) {
      notifyUnchangedAsset()
      return res
    }
    if (res.queued) {
      notifyQueuedAsset('resources', resource.name)
      return res
    }
    if (res.success) {
      const diskResource = await loadSingleResourceFileFromLocal(resource.name)
      if (diskResource) {
        set({ resourceFiles: [{ ...diskResource, id: resource.id }, ...get().resourceFiles] })
      } else {
        set({ resourceFiles: [resource, ...get().resourceFiles] })
      }
    }
    return res
  },

  updateResourceFile: async (id, updates) => {
    const resource = get().resourceFiles.find(r => r.id === id)
    if (!resource) return { success: false }
    const updatedResource = { ...resource, ...updates }
    const res = await saveSingleResourceFileToLocal(updatedResource)
    if (res.unchanged) {
      notifyUnchangedAsset()
      return res
    }
    if (res.queued) {
      notifyQueuedAsset('resources', updatedResource.name)
      return res
    }
    if (res.success) {
      const diskResource = await loadSingleResourceFileFromLocal(resource.name)
      if (diskResource) {
        set({ resourceFiles: get().resourceFiles.map(r => r.id === id ? { ...diskResource, id: r.id, createdAt: r.createdAt } : r) })
      } else {
        set({ resourceFiles: get().resourceFiles.map(r => r.id === id ? updatedResource : r) })
      }
    }
    return res
  },

  deleteResourceFile: async (id) => {
    const resourceToDelete = get().resourceFiles.find(r => r.id === id)
    if (!resourceToDelete) return true
    const success = await deleteResourceFileFromLocal(resourceToDelete.name)
    if (success) {
      set({ resourceFiles: get().resourceFiles.filter(r => r.id !== id) })
    }
    return success
  },

  loadResourceFiles: (options) => loadResourceFilesSingleFlight(async ({ isCurrent }) => {
    // 开关开且索引可用时走索引；否则回落既有逐文件 loader
    const loaded = await loadAssetsWithIndex<ResourceFile>('resources', loadResourceFilesFromLocal)
    if (!isCurrent()) return
    set({ resourceFiles: loaded.items, dataSource: loaded.source, isLoaded: true, loadedAt: Date.now() })
  }, options),

  invalidate: () => {
    loadResourceFilesSingleFlight.invalidate()
    set({ resourceFiles: [], isLoaded: false, loadedAt: 0, dataSource: 'loader' })
  },
}))
