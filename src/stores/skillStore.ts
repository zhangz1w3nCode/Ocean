import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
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
  setSkillFiles: (skills: SkillFile[]) => void
  deleteSkillFile: (id: string) => Promise<boolean>
  loadSkillFiles: (options?: LoadOptions) => Promise<void>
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

  setSkillFiles: (skillFiles) => {
    set({ skillFiles })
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
    // 从本地加载
    const loadedSkills = await loadSkillFilesFromLocal()
    if (!isCurrent()) return

    if (loadedSkills && loadedSkills.length > 0) {
      set({ skillFiles: loadedSkills, isLoaded: true, loadedAt: Date.now() })
    } else {
      // 没有本地数据，使用空数组
      set({ skillFiles: [], isLoaded: true, loadedAt: Date.now() })
    }
  }, options),

  invalidate: () => {
    loadSkillFilesSingleFlight.invalidate()
    set({ skillFiles: [], isLoaded: false, loadedAt: 0 })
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
