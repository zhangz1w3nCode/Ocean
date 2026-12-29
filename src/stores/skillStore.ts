import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
import { appendUniqueAssets, loadAssetsPageWithIndex, type AssetDataSource } from '../services/assetIndexData'
import type { SkillFile, CreateSkillInput, AssetSaveOutcome } from '../types'
import { notifyQueuedAsset, notifyUnchangedAsset } from '../utils/reviewFeedback'
import type { SkillDraftInput } from '../utils/skillDraft'
import {
  saveSkillDraftToLocal,
  loadSkillFilesFromLocal,
  deleteSkillFromLocal,
  createSkillDirectory,
} from '../utils/storage'

interface SkillState {
  skillFiles: SkillFile[]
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
  setSkillFiles: (skills: SkillFile[]) => void
  deleteSkillFile: (id: string) => Promise<boolean>
  loadSkillFiles: (options?: LoadOptions) => Promise<void>
  loadMore: () => Promise<void>
  /** 项目/资产来源切换：作废进行中的加载，旧结果不写回 */
  invalidate: () => void
  createSkill: (input: CreateSkillInput) => Promise<SkillFile | null>
  // 编辑器草稿一次提交：SKILL.md + 全部脚本/参考/示例进同一个 saveAsset 调用
  saveSkillDraft: (input: SkillDraftInput) => Promise<AssetSaveOutcome>
}

const loadSkillFilesSingleFlight = createSingleFlight<void>()

export const useSkillStore = create<SkillState>((set, get) => ({
  skillFiles: [],
  isLoaded: false,
  loadedAt: 0,
  dataSource: 'loader',
  total: 0,
  nextCursor: null,
  isLoadingMore: false,

  setSkillFiles: (skillFiles) => {
    set({ skillFiles, total: skillFiles.length, nextCursor: null })
  },

  deleteSkillFile: async (id) => {
    const skillToDelete = get().skillFiles.find((skill) => skill.id === id)
    if (!skillToDelete) return true
    const success = await deleteSkillFromLocal(skillToDelete.name)
    if (success) {
      set({ skillFiles: get().skillFiles.filter((skill) => skill.id !== id) })
    }
    return success
  },

  loadSkillFiles: (options) => loadSkillFilesSingleFlight(async ({ isCurrent }) => {
    // 开关开且索引可用时走索引；否则回落既有逐文件 loader
    const loaded = await loadAssetsPageWithIndex<SkillFile>('skills', loadSkillFilesFromLocal)
    if (!isCurrent()) return
    set({
      skillFiles: loaded.items,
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
      const page = await loadAssetsPageWithIndex<SkillFile>('skills', loadSkillFilesFromLocal, { cursor: nextCursor })
      if (get().nextCursor !== nextCursor) return
      if (page.source !== 'index') {
        set({ nextCursor: null })
        return
      }
      set((state) => ({
        skillFiles: appendUniqueAssets(state.skillFiles, page.items),
        nextCursor: page.nextCursor,
        total: page.total >= 0 ? page.total : state.total,
      }))
    } finally {
      set({ isLoadingMore: false })
    }
  },

  invalidate: () => {
    loadSkillFilesSingleFlight.invalidate()
    set({ skillFiles: [], isLoaded: false, loadedAt: 0, dataSource: 'loader', total: 0, nextCursor: null, isLoadingMore: false })
  },

  createSkill: async (input) => {
    try {
      const result = await createSkillDirectory(input)
      if (!result.success) return null
      // 重新加载技能列表（入队时列表保持已审状态，新技能不会出现）
      await get().loadSkillFiles()
      if (result.queued) notifyQueuedAsset('skills', input.name)
      return result.skill || null
    } catch (error) {
      console.error('创建技能失败:', error)
      return null
    }
  },

  saveSkillDraft: async (input) => {
    try {
      const outcome = await saveSkillDraftToLocal(input)
      // 托管态下与线上一致：什么都没入队，提示与 CLI 同一句，绝不能再报「已进入审核队列」
      if (outcome.unchanged) {
        notifyUnchangedAsset()
      } else if (outcome.queued) {
        notifyQueuedAsset('skills', input.name)
      }
      // 无论入队还是直写都以磁盘为准重载：托管=回到已通过版本，未托管=读回落盘结果
      if (outcome.success) await get().loadSkillFiles()
      return outcome
    } catch (error) {
      console.error('保存技能草稿失败:', error)
      return { success: false, error: String(error) }
    }
  },
}))
