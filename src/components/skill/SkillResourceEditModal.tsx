import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useEffect, useRef } from 'react'
import { Modal, Input, Button, ConfirmModal, MarkdownEditor, MarkdownRenderer } from '../ui'
import { Edit3, Eye } from 'lucide-react'
import { useToastStore } from '../../stores/toastStore'
import type { SkillResource } from '../../types'

interface SkillResourceEditModalProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: (fileName: string, fileContent: string) => Promise<boolean>
  mode: 'create' | 'edit'
  initialData?: SkillResource | null
  existingNames?: string[]
  filePlaceholder?: string
  contentPlaceholder?: string
}

export const SkillResourceEditModal: FC<SkillResourceEditModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  mode,
  initialData = null,
  existingNames = [],
  filePlaceholder = 'filename',
  contentPlaceholder,
}) => {
  const { t } = useTranslation('skills')
  const { addToast } = useToastStore()
  const [fileName, setFileName] = useState('')
  const [fileContent, setFileContent] = useState('')
  const [showConfirm, setShowConfirm] = useState(false)
  const initialSnapshot = useRef<string>('')
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit')

  const getSnapshot = () => JSON.stringify({ fileName, fileContent })
  const hasChanges = () => getSnapshot() !== initialSnapshot.current

  useEffect(() => {
    if (isOpen) {
      const initName = mode === 'edit' && initialData ? initialData.name : ''
      const initContent = mode === 'edit' && initialData ? (initialData.content || '') : ''
      setFileName(initName)
      setFileContent(initContent)
      setShowConfirm(false)
      setViewMode('edit')
      setTimeout(() => {
        initialSnapshot.current = JSON.stringify({ fileName: initName, fileContent: initContent })
      }, 0)
    }
  }, [isOpen, mode, initialData])

  const handleClose = () => {
    if (hasChanges()) {
      setShowConfirm(true)
      return
    }
    onClose()
  }

  const handleSubmit = async () => {
    if (!fileName.trim()) {
      addToast(t('resourceEdit.toast.nameRequired'), 'warning')
      return
    }
    if (!fileContent.trim()) {
      addToast(t('resourceEdit.toast.contentRequired'), 'warning')
      return
    }
    if (mode === 'create' && existingNames.includes(fileName.trim())) {
      addToast(t('resourceEdit.toast.nameExists'), 'warning')
      return
    }

    const success = await onConfirm(fileName.trim(), fileContent.trim())
    if (success) {
      // onConfirm 现在只改父弹窗的内存草稿（保存技能时才写盘/入队），父层负责提示
      initialSnapshot.current = getSnapshot()
      onClose()
    } else {
      addToast(t('resourceEdit.toast.saveFailed'), 'error')
    }
  }

  return (
    <>
      <Modal
        layoutKey="skill-resource"
        isOpen={isOpen}
        onClose={() => handleClose()}
        title={mode === 'create' ? t('resourceEdit.titleCreate') : t('resourceEdit.titleEdit')}
        size="lg"
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="ghost" size="sm" onClick={() => handleClose()}>{t('resourceEdit.cancel')}</Button>
            <Button variant="outline" size="sm" onClick={handleSubmit} className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg">
              {mode === 'create' ? t('resourceEdit.create') : t('resourceEdit.save')}
            </Button>
          </div>
        }
      >
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden pr-2 space-y-4">
          <div>
            <label className="block text-xs text-gray-500 mb-1">{t('resourceEdit.fileName')}</label>
            <Input
              placeholder={filePlaceholder}
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              disabled={mode === 'edit'}
              autoFocus
            />
            {mode === 'edit' && (
              <p className="mt-1 text-xs text-macos-text-tertiary">{t('resourceEdit.fileNameImmutable')}</p>
            )}
          </div>
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs text-gray-500">{t('resourceEdit.fileContent')}</label>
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
                  {t('resourceEdit.edit')}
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
                  {t('resourceEdit.preview')}
                </button>
              </div>
            </div>
            {viewMode === 'edit' ? (
              <div className="flex-1 min-h-0">
                <MarkdownEditor
                  placeholder={contentPlaceholder ?? t('resourceEdit.contentPlaceholder')}
                  value={fileContent}
                  onChange={(e) => setFileContent(e.target.value)}
                  className="font-mono text-sm h-full"
                />
              </div>
            ) : (
              <div className="bg-gray-50 rounded-lg p-4 flex-1 min-h-0 overflow-y-auto">
                {fileContent.trim() ? (
                  <MarkdownRenderer content={fileContent} />
                ) : (
                  <p className="text-sm text-macos-text-tertiary text-center py-8">
                    {t('resourceEdit.emptyContent')}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={showConfirm}
        title={t('resourceEdit.exitTitle')}
        message={t('resourceEdit.exitMessage')}
        confirmText={t('resourceEdit.exitConfirm')}
        cancelText={t('resourceEdit.keepEditing')}
        onConfirm={() => {
          setShowConfirm(false)
          onClose()
        }}
        onCancel={() => setShowConfirm(false)}
      />
    </>
  )
}
