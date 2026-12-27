import type { FC } from 'react'
import { ReferenceGraphView } from '../components/reference'

/**
 * 引用图页面。
 * 作为顶层页面时自带外边距与白卡；置于二级布局（资产 · 引用图）时传 nested，
 * 由资产布局的容器统一提供卡片与内边距，这里只渲染图本体，
 * 与知识图谱（KnowledgeGraphView 内嵌到 KnowledgeLayout）结构保持一致。
 */
export const ReferenceGraphPage: FC<{ nested?: boolean }> = ({ nested = false }) => {
  if (nested) return <ReferenceGraphView />
  return (
    <div className="h-full pl-4 pr-4 pt-4 pb-4">
      <div className="h-full bg-white rounded-2xl shadow-sm overflow-hidden">
        <ReferenceGraphView />
      </div>
    </div>
  )
}
