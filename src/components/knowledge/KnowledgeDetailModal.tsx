import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, MessageSquare, FileText, Tag, FolderOpen } from 'lucide-react'
import { Modal, Button, MarkdownRenderer } from '../ui'
import type { KnowledgeFile } from '../../types'
import { getDateLocale } from '../../utils/format'
import { AssetReferencesPanel } from '../reference/AssetReferencesPanel'

interface KnowledgeDetailModalProps {
  isOpen: boolean
  onClose: () => void
  onEdit: () => void
  knowledge: KnowledgeFile | null
}

// 知识库详情页使用蓝色主题，区别于能力的黄色
const colorConfig = {
  color: '#3B82F6',     // 蓝色图标
  bgColor: '#DBEAFE',   // 浅蓝色背景
}

export const KnowledgeDetailModal: FC<KnowledgeDetailModalProps> = ({
  isOpen,
  onClose,
  onEdit,
  knowledge,
}) => {
  const { t } = useTranslation('knowledge')
  if (!knowledge) return null

  // 格式化日期
  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr)
    return date.toLocaleDateString(getDateLocale(), {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }

  return (
    <Modal
      layoutKey="knowledge"
      isOpen={isOpen}
      onClose={onClose}
      title=""
      size="xl"
      footer={
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('detail.close')}
          </Button>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={onEdit}
              className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
            >
              {t('detail.edit')}
            </Button>
          </div>
        </div>
      }
    >
      {/* 头部信息 - 固定在顶部 */}
      <div className="flex items-center gap-4 pb-4 mb-4 border-b border-gray-100">
        {/* 知识库图标 */}
        <div
          className="w-14 h-14 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{ backgroundColor: colorConfig.bgColor }}
        >
          <BookOpen size={28} style={{ color: colorConfig.color }} />
        </div>

        {/* 知识库信息 */}
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-semibold text-macos-text mb-1">{knowledge.name}</h2>
          <div className="flex items-center gap-3">
            <span
              className="inline-flex items-center px-2.5 py-1 rounded-lg text-sm font-medium"
              style={{ backgroundColor: colorConfig.bgColor, color: colorConfig.color }}
            >
              knowledge
            </span>
            <span className="text-sm text-macos-text-tertiary">
              {t('detail.updatedAt', { date: formatDate(knowledge.updatedAt) })}
            </span>
            {knowledge.category && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-gray-100 text-gray-500 rounded-full text-xs">
                <FolderOpen size={10} />
                {knowledge.category}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 内容区域 - 固定高度，超出滚动 */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-2 space-y-4">
        {/* 知识摘要 */}
        {knowledge.summary && (
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <MessageSquare size={16} />
              {t('detail.summary')}
            </label>
            <div className="bg-gray-50 rounded-lg p-4">
              <p className="text-sm text-macos-text-secondary">{knowledge.summary}</p>
            </div>
          </div>
        )}

        {/* 知识标签 */}
        {knowledge.tags && knowledge.tags.length > 0 && (
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <Tag size={16} />
              {t('detail.tags')}
            </label>
            <div className="flex flex-wrap gap-2">
              {knowledge.tags.map((tag, index) => (
                <span
                  key={index}
                  className="inline-flex items-center px-2.5 py-1 bg-blue-50 text-blue-600 rounded-full text-sm"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* 知识内容 */}
        <div>
          <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
            <FileText size={16} />
            {t('detail.content')}
          </label>
          <div className="bg-gray-50 rounded-lg p-4">
            {knowledge.content ? (
              <MarkdownRenderer content={knowledge.content} />
            ) : (
              <p className="text-sm text-macos-text-tertiary text-center py-4">
                {t('detail.emptyContent')}
              </p>
            )}
          </div>
        </div>

        <AssetReferencesPanel kind="knowledges" name={knowledge.filepath || knowledge.name} />
      </div>
    </Modal>
  )
}
