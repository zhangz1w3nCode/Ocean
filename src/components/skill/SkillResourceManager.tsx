import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { Plus, Trash2, X, FileCode, FileText, FolderOpen, Edit3 } from 'lucide-react'
import { Modal, Button, Textarea, Input, ConfirmModal } from '../ui'
import { useToastStore } from '../../stores/toastStore'
import { type SkillDraftFile, type SkillResourceType } from '../../utils/skillDraft'

// 受控的资源文件管理：文件列表与改动都来自父层的内存草稿（onChange 只改草稿，不写盘、不入队）
interface SkillResourceManagerProps {
  isOpen: boolean
  onClose: () => void
  resourceType: SkillResourceType
  files: SkillDraftFile[]
  onChange: (files: SkillDraftFile[]) => void
}

const resourceTypeConfig = {
  scripts: {
    label: 'resourceTypes.scripts.label',
    icon: FileCode,
    color: 'text-violet-600',
    bgColor: 'bg-violet-50',
    description: 'resourceTypes.scripts.description',
  },
  references: {
    label: 'resourceTypes.references.label',
    icon: FileText,
    color: 'text-blue-600',
    bgColor: 'bg-blue-50',
    description: 'resourceTypes.references.description',
  },
  examples: {
    label: 'resourceTypes.examples.label',
    icon: FolderOpen,
    color: 'text-green-600',
    bgColor: 'bg-green-50',
    description: 'resourceTypes.examples.description',
  },
}

export const SkillResourceManager: FC<SkillResourceManagerProps> = ({
  isOpen,
  onClose,
  resourceType,
  files,
  onChange,
}) => {
  const { addToast } = useToastStore()

  // 新建/编辑状态
  const [isEditing, setIsEditing] = useState(false)
  const [editingFileName, setEditingFileName] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [fileContent, setFileContent] = useState('')

  // 删除确认
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deletingFileName, setDeletingFileName] = useState<string | null>(null)

  const { t } = useTranslation('skills')
  const config = resourceTypeConfig[resourceType]
  const IconComponent = config.icon

  // 重置编辑状态
  const resetEditState = () => {
    setIsEditing(false)
    setEditingFileName(null)
    setFileName('')
    setFileContent('')
  }

  // 关闭弹窗
  const handleClose = () => {
    resetEditState()
    onClose()
  }

  // 打开新建
  const handleCreate = () => {
    resetEditState()
    setIsEditing(true)
  }

  // 打开编辑
  const handleEdit = (file: SkillDraftFile) => {
    setEditingFileName(file.name)
    setFileName(file.name)
    setFileContent(file.content || '')
    setIsEditing(true)
  }

  // 保存到草稿
  const handleSave = () => {
    if (!fileName.trim()) {
      addToast(t('resourceManager.toast.nameRequired'), 'warning')
      return
    }

    if (!fileContent.trim()) {
      addToast(t('resourceManager.toast.contentRequired'), 'warning')
      return
    }

    const name = fileName.trim()
    const exists = files.some((f) => f.name === name)
    onChange(
      exists
        ? files.map((f) => (f.name === name ? { name, content: fileContent } : f))
        : [...files, { name, content: fileContent }],
    )
    addToast(t('resourceManager.toast.added'), 'info')
    resetEditState()
  }

  // 点击删除
  const handleDeleteClick = (name: string) => {
    setDeletingFileName(name)
    setDeleteConfirmOpen(true)
  }

  // 确认删除（只从草稿移除）
  const handleConfirmDelete = () => {
    if (!deletingFileName) return
    onChange(files.filter((f) => f.name !== deletingFileName))
    addToast(t('resourceManager.toast.removed'), 'info')
    setDeleteConfirmOpen(false)
    setDeletingFileName(null)
  }

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={handleClose}
        title={t('resourceManager.manage', { label: t(config.label) })}
        size="xl"
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="ghost" size="sm" onClick={handleClose}>
              {t('resourceManager.close')}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {/* 目录说明 */}
          <div className={`${config.bgColor} rounded-lg p-3`}>
            <div className="flex items-center gap-2 mb-1">
              <IconComponent size={16} className={config.color} />
              <span className={`text-sm font-medium ${config.color}`}>
                {resourceType}/
              </span>
            </div>
            <p className="text-xs text-gray-500">{t(config.description)}</p>
          </div>

          {/* 编辑区域 */}
          {isEditing ? (
            <div className="space-y-3 border border-gray-200 rounded-lg p-4">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-medium text-gray-700">
                  {editingFileName ? t('resourceManager.editFile') : t('resourceManager.newFile')}
                </h4>
                <button
                  onClick={resetEditState}
                  className="p-1 hover:bg-gray-100 rounded"
                >
                  <X size={16} className="text-gray-400" />
                </button>
              </div>

              <div>
                <label className="block text-xs text-gray-500 mb-1">{t('resourceManager.fileName')}</label>
                <Input
                  placeholder={resourceType === 'scripts' ? 'main.py' : 'api-docs.md'}
                  value={fileName}
                  onChange={(e) => setFileName(e.target.value)}
                  disabled={!!editingFileName}
                />
              </div>

              <div>
                <label className="block text-xs text-gray-500 mb-1">{t('resourceManager.fileContent')}</label>
                <Textarea
                  placeholder={resourceType === 'scripts' ? t('resourceManager.scriptPlaceholder') : t('resourceManager.docPlaceholder')}
                  value={fileContent}
                  onChange={(e) => setFileContent(e.target.value)}
                  rows={10}
                  className="font-mono text-sm"
                />
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={resetEditState}>
                  {t('resourceManager.cancel')}
                </Button>
                <Button variant="outline" size="sm" onClick={handleSave}>
                  {t('resourceManager.save')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {/* 文件列表 */}
              <div className="border border-gray-200 rounded-lg divide-y divide-gray-100">
                {files.length > 0 ? (
                  files.map((file) => (
                    <div
                      key={file.name}
                      className="flex items-center justify-between p-3 hover:bg-gray-50"
                    >
                      <div className="flex items-center gap-2">
                        <IconComponent size={16} className={config.color} />
                        <span className="text-sm text-gray-700">{file.name}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleEdit(file)}
                          className="p-1.5 hover:bg-gray-100 rounded text-gray-400 hover:text-gray-600"
                        >
                          <Edit3 size={14} />
                        </button>
                        <button
                          onClick={() => handleDeleteClick(file.name)}
                          className="p-1.5 hover:bg-red-50 rounded text-gray-400 hover:text-red-500"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="p-8 text-center">
                    <p className="text-sm text-gray-400 mb-2">{t('resourceManager.emptyTitle')}</p>
                    <p className="text-xs text-gray-300">{t('resourceManager.emptyHint')}</p>
                  </div>
                )}
              </div>

              {/* 新建按钮 */}
              <Button
                variant="outline"
                size="sm"
                onClick={handleCreate}
                className="w-full border-dashed"
              >
                <Plus size={16} />
                {t('resourceManager.addFile')}
              </Button>
            </>
          )}
        </div>
      </Modal>

      {/* 删除确认弹窗 */}
      <ConfirmModal
        isOpen={deleteConfirmOpen}
        title={t('resourceManager.deleteTitle')}
        message={t('resourceManager.deleteMessage', { name: deletingFileName })}
        confirmText={t('resourceManager.remove')}
        cancelText={t('resourceManager.cancel')}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          setDeleteConfirmOpen(false)
          setDeletingFileName(null)
        }}
      />
    </>
  )
}