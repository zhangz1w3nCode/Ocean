import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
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
  setResourceFiles: (resources: ResourceFile[]) => void
  addResourceFile: (resource: ResourceFile) => Promise<AssetSaveOutcome>
  updateResourceFile: (id: string, updates: Partial<ResourceFile>) => Promise<AssetSaveOutcome>
  deleteResourceFile: (id: string) => Promise<boolean>
  loadResourceFiles: (options?: LoadOptions) => Promise<void>
}

const loadResourceFilesSingleFlight = createSingleFlight<void>()

export const useResourceStore = create<ResourceState>((set, get) => ({
  resourceFiles: [],
  isLoaded: false,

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
    // 从本地加载
    const loadedResources = await loadResourceFilesFromLocal()
    if (!isCurrent()) return

    if (loadedResources && loadedResources.length > 0) {
      set({ resourceFiles: loadedResources, isLoaded: true })
    } else {
      // 没有本地数据，使用空数组
      set({ resourceFiles: [], isLoaded: true })
    }
  }, options),
}))
