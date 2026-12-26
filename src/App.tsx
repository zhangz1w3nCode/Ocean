import type { FC } from 'react'
import { useEffect, useRef, useState } from 'react'
import { Sidebar } from './components/layout/Sidebar'
import { MainContent } from './components/layout/MainContent'
import { Toast } from './components/ui/Toast'
import { ProjectSelectionPage } from './pages/ProjectSelectionPage'
import { useProjectStore } from './stores/projectStore'
import { useAppStore } from './stores/appStore'
import { useSettingsStore } from './stores/settingsStore'
import { ensurePageAssets, resetAssetPrefetch, scheduleStartupAssets } from './utils/assetPrefetch'
import { createAssetPrefetchLifecycle } from './utils/assetPrefetchLifecycle'
import { motion } from 'framer-motion'

const App: FC = () => {
  const { isProjectLoaded, loadAppConfigOnStart, currentProject, setCurrentProject } = useProjectStore()
  const { isSwitchingProject, finishSwitchingProject, isSidebarCollapsed, currentPage } = useAppStore()
  const loadAssetRoot = useSettingsStore((state) => state.loadAssetRoot)
  const assetRoot = useSettingsStore((state) => state.assetRoot)

  // 资产来源读盘完成前不排启动加载计划：否则会先用默认 'claude' 加载一遍，
  // 真正的 assetRoot 到达后又整批重载一次。
  const assetRootReadyRef = useRef(false)
  const [assetRootVersion, setAssetRootVersion] = useState(0)
  const [assetLifecycle] = useState(() => createAssetPrefetchLifecycle({
    reset: resetAssetPrefetch,
    schedule: scheduleStartupAssets,
  }))

  // 应用启动时加载应用配置
  useEffect(() => {
    loadAppConfigOnStart()
  }, [loadAppConfigOnStart])

  // 项目加载后初始化资产来源并结束项目切换状态
  useEffect(() => {
    if (!isProjectLoaded || !currentProject) {
      assetRootReadyRef.current = false
      // 项目切换先经过 null：在离开上一项目的瞬间作废旧调度、旧 in-flight
      // 请求并清空旧数据；冷启动的首次 null 不会误清当前页刚完成的加载。
      assetLifecycle.deactivate()
      return
    }
    let cancelled = false
    assetRootReadyRef.current = false
    // force：项目切换时作废上一个项目 in-flight 的 assetRoot 读取，避免旧响应写回
    void loadAssetRoot({ force: true }).then(() => {
      if (cancelled) return
      assetRootReadyRef.current = true
      setAssetRootVersion((version) => version + 1)
    })
    finishSwitchingProject()
    return () => {
      cancelled = true
    }
  }, [isProjectLoaded, currentProject, loadAssetRoot, finishSwitchingProject, assetLifecycle])

  // 启动 / 切换项目 / 切换资产来源时的资产加载计划：
  // - 当前页面的数据立即加载
  // - 审核托管状态紧跟其后（保存提示语义）
  // - 其余资产在空闲时逐项预热（@/% 引用弹窗的数据来源仍保持完整）
  useEffect(() => {
    if (!isProjectLoaded || !currentProject || !assetRootReadyRef.current) return
    // 首次计划不清空已完成结果（P1-2：8 个 agent 实测 loadAllAgentFiles=3）；
    // 项目或 assetRoot 变化时由生命周期先 reset，再排新一代计划。
    assetLifecycle.activate(
      currentProject.path,
      assetRoot,
      useAppStore.getState().currentPage,
    )
  }, [isProjectLoaded, currentProject, assetRoot, assetRootVersion, assetLifecycle])

  // 切换页面：只补当前页面需要的数据（页面自身 effect 也会加载，single-flight 保证不重复请求）。
  // 必须等 assetRoot 就绪：否则会先用默认值加载一遍，assetRoot 到位后又被 reset 重排（P1-2）。
  useEffect(() => {
    if (!isProjectLoaded || !currentProject || !assetRootReadyRef.current) return
    ensurePageAssets(currentPage)
  }, [isProjectLoaded, currentProject, currentPage, assetRootVersion])

  // 切换项目时的处理
  useEffect(() => {
    if (isSwitchingProject) {
      setCurrentProject(null)
    }
  }, [isSwitchingProject, setCurrentProject])

  // 显示项目选择页面
  if (!isProjectLoaded) {
    return (
      <>
        <ProjectSelectionPage />
        <Toast />
      </>
    )
  }

  return (
    <>
      {/* 窗口拖动区域 - 用于 macOS hiddenInset 标题栏 */}
      <div className="fixed top-0 left-0 right-0 h-8 drag-region z-50" />

      <div className="h-screen w-full flex bg-macos-bg overflow-hidden pt-8">
        <motion.div
          animate={{ width: isSidebarCollapsed ? 0 : 208 }}
          transition={{ duration: 0.2, ease: 'easeInOut' }}
          className="h-full flex-shrink-0 overflow-hidden"
        >
          <Sidebar />
        </motion.div>
        <MainContent />
      </div>
      <Toast />
    </>
  )
}

export default App
