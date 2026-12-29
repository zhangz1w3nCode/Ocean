import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
import { loadAssetsWithIndex, type AssetDataSource } from '../services/assetIndexData'
import type { AgentFile, AssetSaveOutcome } from '../types'
import { notifyQueuedAsset, notifyUnchangedAsset } from '../utils/reviewFeedback'
import {
  saveAgentFilesToLocal,
  saveSingleAgentFileToLocal,
  loadSingleAgentFileFromLocal,
  loadAgentFilesFromLocal,
  deleteAgentFileFromLocal,
} from '../utils/storage'

interface AgentState {
  agentFiles: AgentFile[]
  isLoaded: boolean
  /** 最近一次成功加载完成时间（用于启动计划跳过刚加载过的当前页，避免重复读盘） */
  loadedAt: number
  /** 当前列表数据来源：index=索引；loader=旧逐文件 loader */
  dataSource: AssetDataSource
  setAgentFiles: (agents: AgentFile[]) => void
  addAgentFile: (agent: AgentFile) => Promise<AssetSaveOutcome>
  updateAgentFile: (id: string, updates: Partial<AgentFile>) => Promise<AssetSaveOutcome>
  deleteAgentFile: (id: string) => Promise<boolean>
  loadAgentFiles: (options?: LoadOptions) => Promise<void>
  /** 项目/资产来源切换：作废进行中的加载，旧结果不写回 */
  invalidate: () => void
}

const loadAgentFilesSingleFlight = createSingleFlight<void>()

export const useAgentStore = create<AgentState>((set, get) => ({
  agentFiles: [],
  isLoaded: false,
  loadedAt: 0,
  dataSource: 'loader',

  setAgentFiles: (agentFiles) => {
    set({ agentFiles })
    // 自动保存到本地
    saveAgentFilesToLocal(agentFiles)
  },

  addAgentFile: async (agent) => {
    // 保存的真实 error 原样返回给调用方播报（不能吞成 boolean，P2）
    const res = await saveSingleAgentFileToLocal(agent)
    // 无内容变更（剥离审核字段后与线上一致）：什么都没入队，提示与 CLI 同一句
    if (res.unchanged) {
      notifyUnchangedAsset()
      return res
    }
    if (res.queued) {
      notifyQueuedAsset('agents', agent.name)
      return res
    }
    if (res.success) {
      const diskAgent = await loadSingleAgentFileFromLocal(agent.name)
      if (diskAgent) {
        set({ agentFiles: [{ ...diskAgent, id: agent.id }, ...get().agentFiles] })
      } else {
        set({ agentFiles: [agent, ...get().agentFiles] })
      }
    }
    return res
  },

  updateAgentFile: async (id, updates) => {
    const agent = get().agentFiles.find(a => a.id === id)
    if (!agent) return { success: false }
    const updatedAgent = { ...agent, ...updates }
    const res = await saveSingleAgentFileToLocal(updatedAgent)
    if (res.unchanged) {
      notifyUnchangedAsset()
      return res
    }
    if (res.queued) {
      notifyQueuedAsset('agents', updatedAgent.name)
      return res
    }
    if (res.success) {
      const diskAgent = await loadSingleAgentFileFromLocal(agent.name)
      if (diskAgent) {
        set({ agentFiles: get().agentFiles.map(a => a.id === id ? { ...diskAgent, id: a.id, createdAt: a.createdAt } : a) })
      } else {
        set({ agentFiles: get().agentFiles.map(a => a.id === id ? updatedAgent : a) })
      }
    }
    return res
  },

  deleteAgentFile: async (id) => {
    const agentToDelete = get().agentFiles.find((agent) => agent.id === id)
    if (!agentToDelete) return true
    const success = await deleteAgentFileFromLocal(agentToDelete.name)
    if (success) {
      set({ agentFiles: get().agentFiles.filter((agent) => agent.id !== id) })
    }
    return success
  },

  loadAgentFiles: (options) => loadAgentFilesSingleFlight(async ({ isCurrent }) => {
    // 开关开且索引可用时走索引；否则回落既有逐文件 loader
    const loaded = await loadAssetsWithIndex<AgentFile>('agents', loadAgentFilesFromLocal)
    if (!isCurrent()) return
    set({ agentFiles: loaded.items, dataSource: loaded.source, isLoaded: true, loadedAt: Date.now() })
  }, options),

  invalidate: () => {
    loadAgentFilesSingleFlight.invalidate()
    // 项目/资产来源已经变化：旧数据不得在新项目页面继续可见；isLoaded=false
    // 让页面自己的 mount effect 重新发起加载。
    set({ agentFiles: [], isLoaded: false, loadedAt: 0, dataSource: 'loader' })
  },
}))
