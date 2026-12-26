import { afterEach, describe, expect, it } from 'vitest'
import { loadSkillFilesFromLocal } from './storage'

const originalWindow = (globalThis as unknown as { window?: unknown }).window

afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as unknown as { window?: unknown }).window
  else (globalThis as unknown as { window: unknown }).window = originalWindow
})

describe('资产读全局并发上限', () => {
  it('技能文件读与内层 listSkillResources 共用严格 16 槽，不越界也不死锁', async () => {
    let active = 0
    let peak = 0
    const enter = () => {
      active += 1
      peak = Math.max(peak, active)
    }
    const leave = () => { active -= 1 }
    const yieldOnce = () => Promise.resolve()
    const directories = Array.from({ length: 24 }, (_, index) => `skill-${index}`)

    ;(globalThis as unknown as { window: unknown }).window = {
      electronAPI: {
        loadAllSkillDirectories: async () => ({ success: true, directories }),
        loadSkillFile: async (name: string) => {
          enter()
          try {
            await yieldOnce()
            return {
              success: true,
              content: `---\nname: ${name}\ndescription: test\n---\nbody`,
              mtime: null,
            }
          } finally {
            leave()
          }
        },
        listSkillResources: async () => {
          enter()
          try {
            await yieldOnce()
            return { success: true, files: [] }
          } finally {
            leave()
          }
        },
      },
    }

    // 反复 20 次，专门覆盖 release→下一条 acquire 的微任务窗口。
    for (let round = 0; round < 20; round += 1) {
      active = 0
      peak = 0
      const skills = await loadSkillFilesFromLocal()
      expect(skills).toHaveLength(24)
      expect(active).toBe(0)
      expect(peak).toBe(16)
    }
  })
})
