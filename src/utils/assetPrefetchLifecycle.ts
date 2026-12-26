import type { PageType } from '../stores/appStore'

export interface AssetPrefetchLifecycle {
  /**
   * 项目已加载且 assetRoot 已就绪：首次冷启动直接排计划，之后 project|assetRoot
   * key 变化时先 reset，再排新一代计划。
   */
  activate: (projectPath: string, assetRoot: string, page: PageType) => boolean
  /** 项目被置空：立即作废旧项目的调度、in-flight 请求与可见旧数据。 */
  deactivate: () => boolean
}

export interface AssetPrefetchLifecycleDeps {
  reset: () => void
  schedule: (page: PageType) => void
}

/**
 * App 级资产生命周期，只负责决定何时 reset / schedule。
 *
 * activeKey=null 表示当前没有已激活项目。冷启动与 A→null→B 都会经过 null：
 * - 首次 null→A 不清空页面刚完成的加载（保留 P1-2 的冷启动单次加载）；
 * - A→null 在离开 A 的瞬间 reset 一次；
 * - null→B 已由上一次 deactivate 清空，因此不重复 reset；
 * - A→B（未经过 null）和同项目切换 assetRoot 都由 activate 检测 key 变化并 reset。
 */
export function createAssetPrefetchLifecycle(deps: AssetPrefetchLifecycleDeps): AssetPrefetchLifecycle {
  let activeKey: string | null = null
  let hasPlannedOnce = false

  return {
    activate: (projectPath, assetRoot, page) => {
      const key = `${projectPath}|${assetRoot}`
      if (key === activeKey) return false

      const shouldReset = hasPlannedOnce && activeKey !== null
      activeKey = key
      hasPlannedOnce = true
      if (shouldReset) deps.reset()
      deps.schedule(page)
      return true
    },

    deactivate: () => {
      if (activeKey === null) return false
      activeKey = null
      if (!hasPlannedOnce) return false
      deps.reset()
      return true
    },
  }
}
