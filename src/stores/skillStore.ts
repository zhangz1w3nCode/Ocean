import { create } from 'zustand'
import type { SkillFile, CreateSkillInput, SkillResource, AssetSaveOutcome } from '../types'
import { notifyQueuedAsset } from '../utils/reviewFeedback'
import {
  saveSkillFilesToLocal,
  saveSingleSkillFileToLocal,
  loadSingleSkillFileFromLocal,
  loadSkillFilesFromLocal,
  deleteSkillFromLocal,
  createSkillDirectory,
  loadSkillResources,
  saveSkillResource,
  deleteSkillResource,
} from '../utils/storage'

interface SkillState {
  skillFiles: SkillFile[]
  isLoaded: boolean
  setSkillFiles: (skills: SkillFile[]) => void
  addSkillFile: (skill: SkillFile) => Promise<boolean>
  updateSkillFile: (id: string, updates: Partial<SkillFile>) => Promise<boolean>
  deleteSkillFile: (id: string) => Promise<boolean>
  loadSkillFiles: () => Promise<void>
  createSkill: (input: CreateSkillInput) => Promise<SkillFile | null>
  // 资源文件管理
  loadResources: (skillName: string, resourceType: 'scripts' | 'references' | 'examples') => Promise<SkillResource[]>
  saveResource: (skillName: string, resourceType: 'scripts' | 'references' | 'examples', fileName: string, content: string) => Promise<AssetSaveOutcome>
  deleteResource: (skillName: string, resourceType: 'scripts' | 'references' | 'examples', fileName: string) => Promise<boolean>
}

export const useSkillStore = create<SkillState>((set, get) => ({
  skillFiles: [],
  isLoaded: false,

  setSkillFiles: (skillFiles) => {
    set({ skillFiles })
    // 自动保存到本地
    saveSkillFilesToLocal(skillFiles)
  },

  addSkillFile: async (skill) => {
    const res = await saveSingleSkillFileToLocal(skill)
    if (res.queued) {
      notifyQueuedAsset('skills', skill.name)
      return true
    }
    if (res.success) {
      const diskSkill = await loadSingleSkillFileFromLocal(skill.name)
      if (diskSkill) {
        set({ skillFiles: [{ ...diskSkill, id: skill.id }, ...get().skillFiles] })
      } else {
        set({ skillFiles: [skill, ...get().skillFiles] })
      }
    }
    return res.success
  },

  updateSkillFile: async (id, updates) => {
    const skill = get().skillFiles.find(s => s.id === id)
    if (!skill) return false
    const updatedSkill = { ...skill, ...updates }
    const res = await saveSingleSkillFileToLocal(updatedSkill)
    if (res.queued) {
      notifyQueuedAsset('skills', updatedSkill.name)
      return true
    }
    if (res.success) {
      const diskSkill = await loadSingleSkillFileFromLocal(skill.name)
      if (diskSkill) {
        set({ skillFiles: get().skillFiles.map(s => s.id === id ? { ...diskSkill, id: s.id, createdAt: s.createdAt } : s) })
      } else {
        set({ skillFiles: get().skillFiles.map(s => s.id === id ? updatedSkill : s) })
      }
    }
    return res.success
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

  loadSkillFiles: async () => {
    // 从本地加载
    const loadedSkills = await loadSkillFilesFromLocal()

    if (loadedSkills && loadedSkills.length > 0) {
      set({ skillFiles: loadedSkills, isLoaded: true })
    } else {
      // 没有本地数据，使用空数组
      set({ skillFiles: [], isLoaded: true })
    }
  },

  createSkill: async (input: CreateSkillInput) => {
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

  loadResources: async (skillName, resourceType) => {
    try {
      const resources = await loadSkillResources(skillName, resourceType)
      return resources
    } catch (error) {
      console.error('加载资源文件失败:', error)
      return []
    }
  },

  saveResource: async (skillName, resourceType, fileName, content) => {
    try {
      const outcome = await saveSkillResource(skillName, resourceType, fileName, content)
      const success = outcome.success
      // 托管开启时文件只进审核队列：弹入队提示，且不要把未落盘的文件名塞进本地列表
      if (outcome.queued) {
        notifyQueuedAsset('skills', skillName)
        return { success: true, queued: true }
      }
      if (success) {
        // 更新技能文件中的资源列表
        const skills = get().skillFiles
        const skillIndex = skills.findIndex(s => s.name === skillName)
        if (skillIndex !== -1) {
          const skill = skills[skillIndex]
          const resourceList = skill[resourceType] || []
          if (!resourceList.includes(fileName)) {
            const updatedSkill = {
              ...skill,
              [resourceType]: [...resourceList, fileName]
            }
            set((state) => ({
              skillFiles: state.skillFiles.map(s =>
                s.id === skill.id ? updatedSkill : s
              )
            }))
          }
        }
      }
      return { success, error: outcome.error }
    } catch (error) {
      console.error('保存资源文件失败:', error)
      return { success: false, error: String(error) }
    }
  },

  deleteResource: async (skillName, resourceType, fileName) => {
    try {
      const success = await deleteSkillResource(skillName, resourceType, fileName)
      if (success) {
        // 更新技能文件中的资源列表
        set((state) => ({
          skillFiles: state.skillFiles.map(s => {
            if (s.name === skillName) {
              return {
                ...s,
                [resourceType]: (s[resourceType] || []).filter(f => f !== fileName)
              }
            }
            return s
          })
        }))
      }
      return success
    } catch (error) {
      console.error('删除资源文件失败:', error)
      return false
    }
  },
}))