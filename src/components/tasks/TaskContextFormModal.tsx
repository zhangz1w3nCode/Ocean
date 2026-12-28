import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useEffect, useRef } from 'react'
import { Type, FileText, Edit3, Eye, FolderOpen } from 'lucide-react'
import { Modal, Input, Button, ConfirmModal, MarkdownEditor, MarkdownRenderer } from '../ui'
import { useToastStore } from '../../stores/toastStore'
import type { TaskContextFile } from '../../types'
import { taskContextDisplayName } from '../../utils/taskContextName'

interface TaskContextFormModalProps {
  isOpen: boolean
  onClose: () => void
  /** create=添加上下文；edit=更新上下文（名称锁定，内容回填） */
  mode?: 'create' | 'edit'
  /** 编辑模式的初始上下文 */
  initialContext?: TaskContextFile | null
  /** 同名上下文已存在列表（覆盖更新提示），元素为「文件夹/主题」路径 */
  existingContextNames?: string[]
  onConfirm: (contextName: string, content: string, folder: string) => Promise<boolean>
}

export const TaskContextFormModal: FC<TaskContextFormModalProps> = ({
  isOpen,
  onClose,
  mode = 'create',
  initialContext = null,
  existingContextNames = [],
  onConfirm,
}) => {
  const { t } = useTranslation('tasks')
  const { addToast } = useToastStore()
  const isEdit = mode === 'edit'
  const [folder, setFolder] = useState('')
  const [contextName, setContextName] = useState('')
  const [content, setContent] = useState('')
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit')
  const [invalidFields, setInvalidFields] = useState<Set<string>>(new Set())
  const [showConfirm, setShowConfirm] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const initialSnapshot = useRef<string>('')

  // 表单实时镜像（ref）：脏检测快照必须读到重置后的值，
  // 直接闭包捕获 state 会在「上一次会话值 → 重置」间拿到旧值造成误判
  const formStateRef = useRef({ folder, contextName, content })
  formStateRef.current = { folder, contextName, content }

  const getSnapshot = () => JSON.stringify(formStateRef.current)
  const hasChanges = () => getSnapshot() !== initialSnapshot.current

  useEffect(() => {
    if (isOpen) {
      setFolder(isEdit ? (initialContext?.folder ?? '') : '')
      setContextName(isEdit ? (initialContext?.name || '') : '')
      setContent(isEdit ? (initialContext?.content || '') : '')
      setViewMode('edit')
      setInvalidFields(new Set())
      setTimeout(() => {
        initialSnapshot.current = getSnapshot()
      }, 0)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, mode, initialContext])

  const handleSubmit = async () => {
    if (isSubmitting) return

    if (!isEdit && !folder.trim()) {
      setInvalidFields(new Set(['folder']))
      addToast(t('contextForm.toast.folderRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    if (folder.trim() && (folder.includes('/') || folder.includes('\\') || folder.includes('..') || folder.trim() === '.' || folder.trim().startsWith('.'))) {
      setInvalidFields(new Set(['folder']))
      addToast(t('contextForm.toast.folderInvalid'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    if (!contextName.trim()) {
      setInvalidFields(new Set(['contextName']))
      addToast(t('contextForm.toast.topicRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    if (contextName.includes('/') || contextName.includes('\\') || contextName.includes('..')) {
      setInvalidFields(new Set(['contextName']))
      addToast(t('contextForm.toast.topicInvalid'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    if (!content.trim()) {
      setInvalidFields(new Set(['content']))
      addToast(t('contextForm.toast.contentRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    setInvalidFields(new Set())
    setIsSubmitting(true)
    // 同名覆盖即更新（后端按文件存在性判定 isUpdate）；文件路径 = 文件夹/主题
    const folderValue = folder.trim()
    const pathLabel = `${folderValue}/${contextName.trim()}`
    const isOverwrite = existingContextNames.includes(pathLabel)
    const success = await onConfirm(contextName.trim(), content, folderValue)
    setIsSubmitting(false)
    if (success) {
      addToast(isOverwrite || isEdit ? t('contextForm.toast.updated') : t('contextForm.toast.added'), 'success')
      handleClose(true)
    }
  }

  const handleClose = (skipConfirm = false) => {
    if (!skipConfirm && hasChanges()) {
      setShowConfirm(true)
      return
    }
    setInvalidFields(new Set())
    setShowConfirm(false)
    onClose()
  }

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={() => handleClose()}
        title={isEdit ? t('contextForm.titleEdit') : t('contextForm.titleAdd')}
        size="lg"
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="ghost" size="sm" onClick={() => handleClose()}>
              {t('contextForm.cancel')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
            >
              {t('contextForm.save')}
            </Button>
          </div>
        }
      >
        <div className="flex-1 min-h-0 flex flex-col gap-4">
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <FolderOpen size={16} className="text-macos-text-secondary" />
              {t('contextForm.folder')}
            </label>
            <Input
              placeholder={t('contextForm.folderPlaceholder')}
              value={folder}
              onChange={(e) => {
                setFolder(e.target.value)
                if (invalidFields.has('folder')) setInvalidFields(new Set())
              }}
              disabled={isEdit}
              invalid={invalidFields.has('folder')}
            />
            {isEdit && (
              <p className="text-xs text-macos-text-tertiary mt-1">{t('contextForm.folderImmutable')}</p>
            )}
          </div>

          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <Type size={16} className="text-macos-text-secondary" />
              {t('contextForm.topic')}
            </label>
            <Input
              placeholder={t('contextForm.topicPlaceholder')}
              value={isEdit ? taskContextDisplayName(contextName, t) : contextName}
              onChange={(e) => {
                setContextName(e.target.value)
                if (invalidFields.has('contextName')) setInvalidFields(new Set())
              }}
              autoFocus={!isEdit}
              disabled={isEdit}
              invalid={invalidFields.has('contextName')}
            />
            {isEdit && (
              <p className="text-xs text-macos-text-tertiary mt-1">{t('contextForm.topicImmutable')}</p>
            )}
          </div>

          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between mb-1.5">
              <label className="flex items-center gap-2 text-sm font-medium text-macos-text">
                <FileText size={16} className="text-macos-text-secondary" />
                {t('contextForm.content')}
              </label>
              {/* 编辑/预览切换 */}
              <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('edit')}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                    viewMode === 'edit'
                      ? 'bg-white text-gray-800 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <Edit3 size={14} />
                  {t('contextForm.edit')}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('preview')}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                    viewMode === 'preview'
                      ? 'bg-white text-gray-800 shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <Eye size={14} />
                  {t('contextForm.preview')}
                </button>
              </div>
            </div>

            {viewMode === 'edit' ? (
              <div className="flex-1 min-h-0">
                <MarkdownEditor
                  placeholder={t('contextForm.contentPlaceholder')}
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value)
                    if (invalidFields.has('content')) setInvalidFields(new Set())
                  }}
                  invalid={invalidFields.has('content')}
                  rows={8}
                  fill
                />
              </div>
            ) : (
              <div className="bg-gray-50 rounded-lg p-4 flex-1 min-h-0 overflow-y-auto">
                {content.trim() ? (
                  <MarkdownRenderer content={content} className="text-sm" />
                ) : (
                  <p className="text-sm text-macos-text-tertiary text-center py-8">{t('contextForm.empty')}</p>
                )}
              </div>
            )}
          </div>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={showConfirm}
        title={t('contextForm.exitTitle')}
        message={t('contextForm.exitMessage')}
        confirmText={t('contextForm.exitConfirm')}
        cancelText={t('contextForm.keepEditing')}
        onConfirm={() => { setShowConfirm(false); handleClose(true) }}
        onCancel={() => setShowConfirm(false)}
      />
    </>
  )
}
