import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useEffect, useRef } from 'react'
import { Type, Bot, Cpu, Palette, Eye, Edit3, MessageSquare } from 'lucide-react'
import { Modal, Input, Textarea, Button, ConfirmModal, MarkdownEditor, MarkdownRenderer } from '../ui'
import { useToastStore } from '../../stores/toastStore'
import { shouldShowAssetWriteSuccessToast } from '../../utils/reviewFeedback'
import { assetSaveReferenceNotices } from '../../utils/assetSaveReferenceNotice'
import { useReviewStore } from '../../stores/reviewStore'
import { useSettingsStore } from '../../stores/settingsStore'
import type { AgentFile, AssetSaveOutcome } from '../../types'
import { assetRootToSide, isPiLikeSide } from '../../utils/subAgentView'

interface AgentModalProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: (agent: Omit<AgentFile, 'id' | 'createdAt' | 'updatedAt' | 'type'>) => Promise<AssetSaveOutcome>
  mode: 'create' | 'edit'
  initialData?: AgentFile
  existingNames?: string[]
}

// model 选项
const modelOptions: { id: string; label: string; color: string; bgColor: string }[] = [
  { id: 'haiku', label: 'Haiku', color: '#34C759', bgColor: '#E8F5E9' },
  { id: 'sonnet', label: 'Sonnet', color: '#FF9500', bgColor: '#FFF3E0' },
  { id: 'opus', label: 'Opus', color: '#FF3B30', bgColor: '#FFEBEE' },
]

// 颜色选项
const colorOptions: { id: string; label: string; color: string; bgColor: string }[] = [
  { id: 'blue', label: 'colors.blue', color: '#007AFF', bgColor: '#E3F2FD' },
  { id: 'green', label: 'colors.green', color: '#34C759', bgColor: '#E8F5E9' },
  { id: 'purple', label: 'colors.purple', color: '#5856D6', bgColor: '#EDE7F6' },
  { id: 'yellow', label: 'colors.yellow', color: '#FF9500', bgColor: '#FFF3E0' },
  { id: 'red', label: 'colors.red', color: '#FF3B30', bgColor: '#FFEBEE' },
  { id: 'orange', label: 'colors.orange', color: '#FF9500', bgColor: '#FFF3E0' },
]

export const AgentModal: FC<AgentModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  mode,
  initialData,
  existingNames = [],
}) => {
  const { t } = useTranslation('agents')
  const { addToast } = useToastStore()
  const side = assetRootToSide(useSettingsStore((state) => state.assetRoot))
  const piLike = isPiLikeSide(side)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  // pi/codex 侧模型是自由输入框，没有「默认模型」这种东西：不填就是空串，提交时不写 model 字段。
  // claude 侧仍是三选一单选（默认 haiku），由 modelOptions 决定，不在这里兜底。
  const [model, setModel] = useState<string>('')
  const [color, setColor] = useState<string>('blue')
  const [content, setContent] = useState('')

  // 编辑/预览模式
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit')

  // 确认弹窗状态
  const [showConfirm, setShowConfirm] = useState(false)

  // 验证失败的字段
  const [invalidFields, setInvalidFields] = useState<Set<string>>(new Set())

  // 初始数据快照（用于检测是否有修改）
  const initialSnapshot = useRef<string>('')

  // 生成当前数据快照
  const getSnapshot = () => {
    return JSON.stringify({
      name,
      description,
      model,
      color,
      content,
    })
  }

  // 检测是否有修改
  const hasChanges = () => {
    return getSnapshot() !== initialSnapshot.current
  }

  // 当弹窗打开或 initialData 变化时，重置表单
  useEffect(() => {
    if (isOpen) {
      if (mode === 'edit' && initialData) {
        setName(initialData.name)
        setDescription(initialData.description || '')
        setModel(piLike ? (initialData.model ?? '') : (initialData.model || 'haiku'))
        setColor(initialData.color || 'blue')
        setContent(initialData.content || '')
      } else {
        // 创建模式：重置为默认值（pi/codex 侧模型留空，claude 侧预选 haiku）
        setName('')
        setDescription('')
        setModel(piLike ? '' : 'haiku')
        setColor('blue')
        setContent('')
      }
      setInvalidFields(new Set())
      setViewMode('edit')
      // 延迟设置快照，确保状态已更新
      setTimeout(() => {
        initialSnapshot.current = getSnapshot()
      }, 0)
    }
  }, [isOpen, mode, initialData, piLike])

  const handleSubmit = async () => {
    // 验证智能体名称
    if (!name.trim()) {
      setInvalidFields(new Set(['name']))
      addToast(t('modal.toast.nameRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    // 创建模式下检查名称唯一性
    if (mode === 'create' && existingNames.includes(name.trim())) {
      addToast(t('modal.toast.nameExists'), 'warning')
      return
    }

    // 验证内容
    if (!content.trim()) {
      setInvalidFields(new Set(['content']))
      addToast(t('modal.toast.contentRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    // 清除验证失败状态
    setInvalidFields(new Set())

    // 提交：pi 侧模型留空/纯空白时不写 model 字段（写入侧再兜一层，见 subAgentView）
    const outcome = await onConfirm({
      name: name.trim(),
      description: description.trim(),
      model: model.trim(),
      color: color,
      content: content.trim(),
    })

    if (outcome.success) {
      // 托管开启时只进审核队列（store 已弹入队提示），不再谎报创建成功；
      // 无内容变更时什么都没落盘（store 已弹「与线上无差异，未入队」），同样不能报成功
      if (!outcome.unchanged && shouldShowAssetWriteSuccessToast(useReviewStore.getState().status.managed)) {
        addToast(mode === 'create' ? t('modal.toast.createSuccess') : t('modal.toast.updateSuccess'), 'success')
      }
      // 未进入引用图的链接与 skippedBinaryFiles 一样属于非阻断 warning：保存仍成功，但必须让用户看见
      for (const notice of assetSaveReferenceNotices(outcome)) addToast(notice, 'warning')
      handleClose(true)
    } else {
      // 后端原文优先（例如主进程返回的具体失败原因），异常时才用兜底文案
      addToast(outcome.error || (mode === 'create' ? t('modal.toast.createFailed') : t('modal.toast.updateFailed')), 'error')
    }
  }

  const handleClose = (skipConfirm = false) => {
    // 如果不是跳过确认，且有修改，则显示确认弹窗
    if (!skipConfirm && hasChanges()) {
      setShowConfirm(true)
      return
    }

    setName('')
    setDescription('')
    setModel(piLike ? '' : 'haiku')
    setColor('blue')
    setContent('')
    setInvalidFields(new Set())
    onClose()
  }

  // 确认关闭
  const handleConfirmClose = () => {
    setShowConfirm(false)
    handleClose(true)
  }

  // 取消关闭
  const handleCancelClose = () => {
    setShowConfirm(false)
  }

  return (
    <>
      <Modal
        layoutKey="agent"
        isOpen={isOpen}
        onClose={() => handleClose()}
        title={mode === 'create' ? t('modal.titleCreate') : t('modal.titleEdit')}
        size="xl"
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="ghost" size="sm" onClick={() => handleClose()}>
              {t('modal.cancel')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleSubmit}
              className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
            >
              {mode === 'create' ? t('modal.create') : t('modal.save')}
            </Button>
          </div>
        }
      >
        <div className="flex-1 min-h-0 overflow-y-auto pr-2 space-y-5">
          {/* 智能体名称 */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <Type size={16} className="text-macos-text-secondary" />
              {t('modal.name')}
            </label>
            <Input
              placeholder={t('modal.namePlaceholder')}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (invalidFields.has('name')) setInvalidFields(new Set())
              }}
              autoFocus
              disabled={mode === 'edit'}
              invalid={invalidFields.has('name')}
            />
            {mode === 'edit' && (
              <p className="mt-1 text-xs text-macos-text-tertiary">{t('modal.nameImmutable')}</p>
            )}
          </div>

          {/* 智能体描述 */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <MessageSquare size={16} className="text-macos-text-secondary" />
              {t('modal.description')}
            </label>
            <Textarea
              placeholder={t('modal.descriptionPlaceholder')}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
            />
          </div>

          {/* 模型选择 */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-2">
              <Cpu size={16} className="text-macos-text-secondary" />
              {t('modal.model')}
            </label>
            {piLike ? (
              <Input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={side === 'codex' ? t('modal.modelCodexPlaceholder') : t('modal.modelDefaultPlaceholder')}
              />
            ) : (
            <div className="flex items-center gap-2">
              {modelOptions.map((opt) => {
                const isSelected = model === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setModel(opt.id)}
                    className={[
                      'flex items-center gap-1.5 px-3 py-2 rounded-lg border text-sm transition-all',
                      isSelected
                        ? 'border-gray-400 bg-gray-100 text-gray-800'
                        : 'border-macos-border hover:border-gray-300 hover:bg-gray-50 text-macos-text-secondary'
                    ].join(' ')}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: opt.color }}
                    />
                    {opt.label}
                  </button>
                )
              })}
            </div>
            )}
          </div>
          {/* 颜色选择（仅 Claude 模式） */}
          {side === 'claude' && (
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-2">
              <Palette size={16} className="text-macos-text-secondary" />
              {t('modal.iconColor')}
            </label>
            <div className="flex items-center gap-2">
              {colorOptions.map((opt) => {
                const isSelected = color === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setColor(opt.id)}
                    className={`
                      flex items-center gap-1.5 px-3 py-2 rounded-lg border text-sm transition-all
                      ${
                        isSelected
                          ? 'border-gray-400 bg-gray-100 text-gray-800'
                          : 'border-macos-border hover:border-gray-300 hover:bg-gray-50 text-macos-text-secondary'
                      }
                    `}
                  >
                    <span
                      className="w-3 h-3 rounded-full"
                      style={{ backgroundColor: opt.color }}
                    />
                    {t(opt.label)}
                  </button>
                )
              })}
            </div>
          </div>
          )}

          {/* 智能体内容 */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="flex items-center gap-2 text-sm font-medium text-macos-text">
                <Bot size={16} className="text-macos-text-secondary" />
                {t('modal.content')}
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
                  {t('common:actions.edit')}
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
                  {t('common:actions.preview')}
                </button>
              </div>
            </div>

            {/* 编辑模式 */}
            {viewMode === 'edit' && (
              <MarkdownEditor
                placeholder={t('modal.contentPlaceholder')}
                value={content}
                onChange={(e) => {
                  setContent(e.target.value)
                  if (invalidFields.has('content')) setInvalidFields(new Set())
                }}
                rows={12}
                invalid={invalidFields.has('content')}
                className="font-mono text-sm"
                excludePath={mode === 'edit' && initialData ? `agents/${initialData.name}.md` : undefined}
              />
            )}

            {/* 预览模式 */}
            {viewMode === 'preview' && (
              <div
                className={`bg-gray-50 rounded-lg p-4 min-h-[280px] max-h-[400px] overflow-y-auto ${
                  invalidFields.has('content') ? 'ring-2 ring-gray-400' : ''
                }`}
              >
                {content.trim() ? (
                  <MarkdownRenderer content={content} />
                ) : (
                  <p className="text-sm text-macos-text-tertiary text-center py-8">
                    {t('modal.emptyContent')}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* 确认关闭弹窗 */}
      <ConfirmModal
        isOpen={showConfirm}
        title={t('exitConfirm.title')}
        message={t('exitConfirm.message')}
        confirmText={t('exitConfirm.confirm')}
        cancelText={t('exitConfirm.cancel')}
        onConfirm={handleConfirmClose}
        onCancel={handleCancelClose}
      />
    </>
  )
}
