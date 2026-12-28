import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal, MarkdownRenderer, Button } from '../ui'
import type { TaskContextFile } from '../../types'
import { taskContextDisplayPath } from '../../utils/taskContextName'

interface TaskContextModalProps {
  context: TaskContextFile | null
  onClose: () => void
  /** 编辑回调：进入更新上下文弹窗（同名覆盖） */
  onEdit?: (context: TaskContextFile) => void
}

// 上下文查看弹窗（Markdown 渲染），footer 提供编辑入口
// 标题展示「文件夹/主题」路径（平铺上下文无文件夹前缀）
export const TaskContextModal: FC<TaskContextModalProps> = ({ context, onClose, onEdit }) => {
  const { t } = useTranslation('tasks')
  if (!context) return null

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title={taskContextDisplayPath(context.folder, context.name, t)}
      size="lg"
      layoutKey="task-context"
      persistLayout
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('context.close')}
          </Button>
          {onEdit && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onEdit(context)}
              className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
            >
              {t('context.edit')}
            </Button>
          )}
        </div>
      }
    >
      <div className="flex-1 min-h-0 overflow-y-auto">
        {context.content ? (
          <MarkdownRenderer content={context.content} className="text-sm" />
        ) : (
          <p className="text-sm text-macos-text-tertiary text-center py-8">{t('context.empty')}</p>
        )}
      </div>
    </Modal>
  )
}
