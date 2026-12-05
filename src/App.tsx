import type { FC } from 'react'
import { useEffect } from 'react'
import { Sidebar } from './components/layout/Sidebar'
import { MainContent } from './components/layout/MainContent'
import { Toast } from './components/ui'
import { ProjectSelectionPage } from './pages/ProjectSelectionPage'
import { useNodeStore } from './stores/nodeStore'
import { useWorkflowStore } from './stores/workflowStore'
import { useProjectStore } from './stores/projectStore'
import { useAppStore } from './stores/appStore'
import { useResourceStore } from './stores/resourceStore'
import { useAgentStore } from './stores/agentStore'
import { useKnowledgeStore } from './stores/knowledgeStore'
import { useCodebaseStore } from './stores/codebaseStore'
import { useSkillStore } from './stores/skillStore'
import { useSettingsStore } from './stores/settingsStore'
import { useReviewStore } from './stores/reviewStore'
import { motion } from 'framer-motion'

const App: FC = () => {
  const { loadNodeDefinitions } = useNodeStore()
  const { loadWorkflows } = useWorkflowStore()
  const { loadResourceFiles } = useResourceStore()
  const { loadAgentFiles } = useAgentStore()
  const { loadKnowledgeFiles } = useKnowledgeStore()
  const { loadSkillFiles } = useSkillStore()
  const { loadCodebases } = useCodebaseStore()
  const { isProjectLoaded, loadAppConfigOnStart, currentProject, setCurrentProject } = useProjectStore()
  const { isSwitchingProject, finishSwitchingProject, isSidebarCollapsed } = useAppStore()
  const { loadAssetRoot, assetRoot } = useSettingsStore()
  const loadReviewState = useReviewStore((state) => state.load)

  // 应用启动时加载应用配置
  useEffect(() => {
    loadAppConfigOnStart()
  }, [loadAppConfigOnStart])

  // 项目加载后初始化资产来源并结束项目切换状态
  useEffect(() => {
    if (isProjectLoaded && currentProject) {
      loadAssetRoot()
      finishSwitchingProject()
    }
  }, [isProjectLoaded, currentProject, loadAssetRoot, finishSwitchingProject])

  // 项目加载后以及资产来源切换时（重新）加载全部资产列表，
  // 保证资产页面与 @ / % 引用弹窗的数据来源跟随 assetRoot
  useEffect(() => {
    if (isProjectLoaded && currentProject) {
      loadNodeDefinitions()
      loadWorkflows()
      loadResourceFiles()
      loadAgentFiles()
      loadKnowledgeFiles()
      loadSkillFiles()
      loadCodebases()
      // 待审角标数据（审核队列 + 托管状态）
      loadReviewState()
    }
  }, [isProjectLoaded, currentProject, assetRoot, loadNodeDefinitions, loadWorkflows, loadResourceFiles, loadAgentFiles, loadKnowledgeFiles, loadSkillFiles, loadCodebases, loadReviewState])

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