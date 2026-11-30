import type { FC, ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'

interface SubPageFrameProps {
  /** 二级页面标识（通常是 subPage 状态值），变化时触发退出/进入过渡 */
  subPageKey: string
  children: ReactNode
}

/**
 * 二级页面内容框
 *
 * 多级页面（工作流 / 知识库 / 任务 / 代码库 / 设置）统一的二级内容容器：
 * 极淡描边的圆角框 + 二级页切换时的渐入渐出（0.2s，与一级导航 MainContent 同一时长与位移）。
 * 基准来自工作流 WorkflowLayout 与知识库 KnowledgeLayout，抽成共享组件避免各写一套。
 */
export const SubPageFrame: FC<SubPageFrameProps> = ({ subPageKey, children }) => (
  <div className="h-full rounded-xl border border-gray-100 flex flex-col overflow-hidden">
    <AnimatePresence mode="wait">
      <motion.div
        key={subPageKey}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -10 }}
        transition={{ duration: 0.2 }}
        className="flex-1 flex flex-col overflow-hidden"
      >
        {children}
      </motion.div>
    </AnimatePresence>
  </div>
)
