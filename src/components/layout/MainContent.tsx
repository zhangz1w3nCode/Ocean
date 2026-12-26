import type { FC } from 'react'
import { lazy, Suspense, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useAppStore, type PageType } from '../../stores/appStore'
import { pageComponents } from '../../pages/lazyPages'
// 默认首屏页面静态引入：不做路由懒加载（见 lazyPages.ts 注释）
import { AgentsPage } from '../../pages/AgentsPage'

// 空白页面组件（用于 project 类型，实际项目选择页面在 App.tsx 中处理）
const EmptyPage: FC = () => null

// 工作流编辑器也按需加载：它连同 @xyflow / 流程画布一起只应在真正进入编辑时下载，
// 否则「路由懒加载」会被这个常驻弹窗重新拉回启动路径。
const WorkflowEditorModal = lazy(() =>
  import('../workflow').then((m) => ({ default: m.WorkflowEditorModal })),
)

// Suspense 占位：保持与内容区一致的背景，避免切页时白闪。
// 路由 chunk 走本地 file://（打包后从 asar 读取），通常 1-2 帧内完成，占位基本不可见。
const PageFallback: FC = () => <div className="flex-1 h-full bg-macos-bg" aria-busy="true" />

const LazyPage: FC<{ page: PageType }> = ({ page }) => {
  if (page === 'project') return <EmptyPage />
  if (page === 'agents') return <AgentsPage />
  const CurrentPageComponent = pageComponents[page]
  return (
    <Suspense fallback={<PageFallback />}>
      <CurrentPageComponent />
    </Suspense>
  )
}

export const MainContent: FC = () => {
  const { currentPage, isEditing, editingWorkflowId, editingNewWorkflow, editorSessionKey, stopEditing, isSidebarCollapsed, toggleSidebar } = useAppStore()
  const dragStartXRef = useRef(0)

  const handleEdgeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    dragStartXRef.current = e.clientX

    const handleMouseUp = (e: MouseEvent) => {
      const delta = e.clientX - dragStartXRef.current
      if (Math.abs(delta) < 5) {
        toggleSidebar()
      } else if (delta < -50 && !isSidebarCollapsed) {
        toggleSidebar()
      } else if (delta > 50 && isSidebarCollapsed) {
        toggleSidebar()
      }
      document.removeEventListener('mouseup', handleMouseUp)
    }

    document.addEventListener('mouseup', handleMouseUp)
  }

  return (
    <main className="flex-1 h-full flex flex-col bg-macos-bg overflow-hidden relative">
      {/* 内容区左边缘交互热区 - 隐藏/展开侧边栏 */}
      <div
        onMouseDown={handleEdgeMouseDown}
        className="absolute top-0 left-4 h-full w-1.5 cursor-col-resize z-10"
      />
      <AnimatePresence mode="wait">
        <motion.div
          key={currentPage}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ duration: 0.2 }}
          className="flex-1 overflow-hidden"
        >
          <LazyPage page={currentPage} />
        </motion.div>
      </AnimatePresence>

      {/* 工作流编辑器弹窗只在编辑会话存在时挂载/加载：
          key = 编辑会话标识：请求编辑另一条工作流时整体重挂载，
          连带清掉 initialSnapshot/弹窗局部状态，不靠「只换 prop + effect 重初始化」 */}
      {isEditing && (
        <Suspense fallback={null}>
          <WorkflowEditorModal
            key={editorSessionKey}
            isOpen={isEditing}
            workflowId={editingWorkflowId}
            newWorkflow={editingNewWorkflow}
            onClose={stopEditing}
          />
        </Suspense>
      )}
    </main>
  )
}
