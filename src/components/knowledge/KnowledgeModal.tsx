import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useEffect, useRef } from 'react'
import { Type, BookOpen, Eye, Edit3, MessageSquare, Tag, Plus, X, Check, PenLine, Bot, Loader2, Wand2, FolderOpen, ChevronRight } from 'lucide-react'
import { Modal, Input, Textarea, Button, ConfirmModal, MarkdownEditor, MarkdownRenderer } from '../ui'
import { CategorySelectModal } from './CategorySelectModal'
import { useToastStore } from '../../stores/toastStore'
import { shouldShowAssetWriteSuccessToast } from '../../utils/reviewFeedback'
import { assetSaveReferenceNotices } from '../../utils/assetSaveReferenceNotice'
import { useReviewStore } from '../../stores/reviewStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useProjectStore } from '../../stores/projectStore'
import { isElectron, loadKnowledgeTemplateFile } from '../../utils/storage'
import { useAgentLoop } from '../../hooks/useAgentLoop'
import { AgentLoopLogger } from '../agent/AgentLoopLogger'
import type { AssetSaveOutcome, KnowledgeFile } from '../../types'

// 创建模式类型
type CreateMode = 'select' | 'manual' | 'agentic'

interface KnowledgeModalProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: (knowledge: Omit<KnowledgeFile, 'id' | 'createdAt' | 'updatedAt' | 'type'>) => Promise<AssetSaveOutcome>
  mode: 'create' | 'edit'
  initialData?: KnowledgeFile
  existingNames?: string[]
  isNameLocked?: boolean  // 是否锁定名称字段（用于全局索引）
}

export const KnowledgeModal: FC<KnowledgeModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  mode,
  initialData,
  existingNames = [],
  isNameLocked = false,
}) => {
  const { t } = useTranslation('knowledge')
  const { addToast } = useToastStore()
  const { agenticConfig, loadAgenticConfig } = useSettingsStore()
  const { currentProject } = useProjectStore()

  // 创建模式
  const [createMode, setCreateMode] = useState<CreateMode>('select')

  const [name, setName] = useState('')
  const [summary, setSummary] = useState('')
  const [content, setContent] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [category, setCategory] = useState('')

  // 分类选择弹窗状态
  const [isCategorySelectOpen, setIsCategorySelectOpen] = useState(false)

  // Agentic 创建的用户描述
  const [userDescription, setUserDescription] = useState('')

  // 标签输入状态
  const [isAddingTag, setIsAddingTag] = useState(false)
  const [newTagInput, setNewTagInput] = useState('')
  const tagInputRef = useRef<HTMLInputElement>(null)

  // 计算排除路径（编辑模式下排除当前知识库）
  const excludePath = mode === 'edit' && initialData ? `knowledges/${initialData.filepath || initialData.name}.md` : undefined

  // 编辑/预览模式
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit')

  // 确认弹窗状态
  const [showConfirm, setShowConfirm] = useState(false)

  // 返回选择确认弹窗状态
  const [showBackConfirm, setShowBackConfirm] = useState(false)

  // 验证失败的字段
  const [invalidFields, setInvalidFields] = useState<Set<string>>(new Set())

  // 使用 useAgentLoop hook
  const {
    steps: agenticSteps,
    isRunning: isAgenticRunning,
    expandedSteps,
    toggleStepExpand,
    clearSteps: clearAgenticSteps,
    execute: executeAgenticLoop,
    abort: abortAgenticLoop,
  } = useAgentLoop({
    onComplete: (result) => {
      if (result.success && result.result) {
        // 执行成功后直接填充内容
        setContent(result.result)
        setCreateMode('manual')
        addToast(t('modal.toast.created'), 'success')
      } else {
        addToast(result.error || t('modal.toast.agenticFailed'), 'error')
      }
    },
    onError: (error) => {
      addToast(error.message || t('modal.toast.agenticFailed'), 'error')
    }
  })

  // 初始数据快照（用于检测是否有修改）
  const initialSnapshot = useRef<string>('')

  // 生成当前数据快照
  const getSnapshot = () => {
    return JSON.stringify({
      name,
      summary,
      content,
      tags,
      category,
      createMode,
      userDescription,
    })
  }

  // 检测是否有修改
  const hasChanges = () => {
    return getSnapshot() !== initialSnapshot.current
  }

  // 当弹窗打开或 initialData 变化时，重置表单
  useEffect(() => {
    if (isOpen) {
      // 加载 Agentic 配置（从本地文件）
      loadAgenticConfig()

      if (mode === 'edit' && initialData) {
        setName(initialData.name)
        setSummary(initialData.summary || '')
        setContent(initialData.content || '')
        setTags(initialData.tags || [])
        setCategory(initialData.category || '')
        setCreateMode('manual') // 编辑模式直接进入手动模式
      } else {
        // 创建模式：重置为默认值
        setName('')
        setSummary('')
        setContent('')
        setTags([])
        setCategory('')
        setUserDescription('')
        setCreateMode('select')
      }
      setIsAddingTag(false)
      setNewTagInput('')
      setInvalidFields(new Set())
      setViewMode('edit')
      clearAgenticSteps()
      // 延迟设置快照，确保状态已更新
      setTimeout(() => {
        initialSnapshot.current = getSnapshot()
      }, 0)
    }
  }, [isOpen, mode, initialData, loadAgenticConfig, clearAgenticSteps])

  // 标签输入框自动聚焦
  useEffect(() => {
    if (isAddingTag && tagInputRef.current) {
      tagInputRef.current.focus()
    }
  }, [isAddingTag])

  // 添加标签
  const handleAddTag = () => {
    const trimmedTag = newTagInput.trim()
    if (!trimmedTag) {
      setIsAddingTag(false)
      setNewTagInput('')
      return
    }

    // 检查标签是否已存在
    if (tags.includes(trimmedTag)) {
      addToast(t('modal.toast.tagExists'), 'warning')
      return
    }

    // 限制标签长度
    if (trimmedTag.length > 20) {
      addToast(t('modal.toast.tagTooLong'), 'warning')
      return
    }

    setTags([...tags, trimmedTag])
    setNewTagInput('')
    setIsAddingTag(false)
  }

  // 删除标签
  const handleRemoveTag = (index: number) => {
    setTags(tags.filter((_, i) => i !== index))
  }

  // 取消添加标签
  const handleCancelAddTag = () => {
    setIsAddingTag(false)
    setNewTagInput('')
  }

  // 标签输入键盘事件
  const handleTagKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleAddTag()
    } else if (e.key === 'Escape') {
      handleCancelAddTag()
    }
  }

  // Agentic 智能生成知识 - 使用 useAgentLoop hook
  const handleAgenticGenerate = async () => {
    // 验证用户描述
    if (!userDescription.trim()) {
      setInvalidFields(new Set(['userDescription']))
      addToast(t('modal.toast.descRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    // 检查是否在 Electron 环境
    if (!isElectron()) {
      addToast(t('modal.toast.agenticUnavailable'), 'warning')
      return
    }

    // 检查 Agentic 是否启用
    if (!agenticConfig.enabled) {
      addToast(t('modal.toast.agenticDisabled'), 'warning')
      return
    }

    // 检查项目是否已选择
    if (!currentProject?.path) {
      addToast(t('modal.toast.projectRequired'), 'warning')
      return
    }

    // 从本地文件加载 Agentic 创建模板
    const promptTemplate = await loadKnowledgeTemplateFile('agentic-create')

    // 替换占位符，如果模板中没有占位符则自动追加
    let task: string
    if (promptTemplate.includes('{{userDescription}}')) {
      task = promptTemplate.replace(/\{\{userDescription\}\}/g, userDescription)
    } else {
      // 降级处理：模板中没有占位符，在末尾追加用户描述
      console.warn('[Agentic Knowledge Create] 模板中未找到 {{userDescription}} 占位符，将自动追加用户描述')
      task = `${promptTemplate}\n\n## ${t('modal.userRequirement')}\n${userDescription}`
    }

    // 获取启用的工具
    const enabledTools = agenticConfig.tools.filter(t => t.enabled)

    // 获取 LLM 提供商
    let selectedProvider = await (await import('../../utils/storage')).getDefaultLLMProvider()
    if (agenticConfig.providerId) {
      const { loadLLMProvidersFromFile } = await import('../../utils/storage')
      const providers = await loadLLMProvidersFromFile()
      const found = providers.find(p => p.id === agenticConfig.providerId)
      if (found) selectedProvider = found
    }

    if (!selectedProvider) {
      addToast(t('modal.toast.noUsableProvider'), 'error')
      return
    }

    const selectedModel = agenticConfig.modelId || selectedProvider.defaultModel

    console.log('='.repeat(60))
    console.log('[Agentic Knowledge Create] 开始执行 Agent Loop')
    console.log('[Agentic Knowledge Create] 任务:', userDescription)
    console.log('[Agentic Knowledge Create] 提供商:', selectedProvider.name)
    console.log('[Agentic Knowledge Create] 模型:', selectedModel)
    console.log('[Agentic Knowledge Create] 工具:', enabledTools.map(t => t.type).join(', '))
    console.log('='.repeat(60))

    try {
      await executeAgenticLoop({
        task,
        tools: enabledTools,
        provider: selectedProvider,
        model: selectedModel,
        projectPath: currentProject.path,
        maxIterations: agenticConfig.maxIterations,
        timeout: agenticConfig.timeout
      })
    } catch (error) {
      console.error('[Agentic Knowledge Create] 执行失败:', error)
    }
  }

  // 中止 Agentic 执行
  const handleAbortAgentic = async () => {
    try {
      await abortAgenticLoop()
      addToast(t('modal.toast.abortSent'), 'warning')
    } catch (error) {
      console.error('中止 Agentic 失败:', error)
    }
  }

  const handleSubmit = async () => {
    // 验证知识名称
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

    // 提交
    const outcome = await onConfirm({
      name: name.trim(),
      summary: summary.trim(),
      content: content.trim(),
      tags,
      category: category.trim(),
      filepath: category.trim() ? `${category.trim()}/${name.trim()}` : name.trim(),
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
    setSummary('')
    setContent('')
    setTags([])
    setCategory('')
    setUserDescription('')
    setIsAddingTag(false)
    setNewTagInput('')
    setInvalidFields(new Set())
    setCreateMode('select')
    clearAgenticSteps()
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

  // 确认返回选择
  const handleConfirmBack = () => {
    setShowBackConfirm(false)
    // 清空当前创建方式的内容
    setUserDescription('')
    clearAgenticSteps()
    setName('')
    setSummary('')
    setContent('')
    setCreateMode('select')
  }

  // 取消返回选择
  const handleCancelBack = () => {
    setShowBackConfirm(false)
  }

  // 渲染模式选择界面
  const renderModeSelect = () => (
    <div className="flex flex-col items-center justify-center py-8 px-10">
      <div className="flex gap-6">
        <button
          onClick={() => setCreateMode('manual')}
          className="flex flex-col items-center gap-3 p-7 w-40 border border-gray-200 rounded-xl hover:border-gray-300 hover:bg-gray-50 transition-all"
        >
          <div className="w-12 h-12 rounded-full bg-blue-50 flex items-center justify-center">
            <PenLine size={24} className="text-blue-500" />
          </div>
          <span className="text-sm font-medium text-gray-700">{t('modal.createMode.manual')}</span>
        </button>
        <button
          onClick={() => setCreateMode('agentic')}
          className="flex flex-col items-center gap-3 p-7 w-40 border border-gray-200 rounded-xl hover:border-gray-300 hover:bg-gray-50 transition-all"
        >
          <div className="w-12 h-12 rounded-full bg-purple-50 flex items-center justify-center">
            <Bot size={24} className="text-purple-500" />
          </div>
          <span className="text-sm font-medium text-gray-700">{t('modal.createMode.agentic')}</span>
        </button>
      </div>
    </div>
  )

  // 渲染 Agentic 创建界面
  const renderAgenticCreate = () => (
    <div className="space-y-5 max-h-[60vh] overflow-y-auto pr-2">
      {/* 用户描述输入 */}
      <div>
        <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
          <Bot size={16} className="text-macos-text-secondary" />
          {t('modal.createPrompt')}
        </label>
        <Textarea
          placeholder={t('modal.agenticPlaceholder')}
          value={userDescription}
          onChange={(e) => {
            setUserDescription(e.target.value)
            if (invalidFields.has('userDescription')) setInvalidFields(new Set())
          }}
          rows={6}
          invalid={invalidFields.has('userDescription')}
          disabled={isAgenticRunning}
        />
      </div>

      {/* Agent 执行日志 - 使用 AgentLoopLogger 组件 */}
      {agenticSteps.length > 0 && (
        <AgentLoopLogger
          steps={agenticSteps}
          isRunning={isAgenticRunning}
          expandedSteps={expandedSteps}
          onToggleExpand={toggleStepExpand}
          maxHeight={300}
        />
      )}

      {/* 控制按钮 */}
      <div className="flex items-center justify-end gap-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            // 如果有输入内容或执行日志，显示确认弹窗
            if (userDescription.trim() || agenticSteps.length > 0) {
              setShowBackConfirm(true)
            } else {
              setCreateMode('select')
            }
          }}
          disabled={isAgenticRunning}
        >
          {t('modal.back')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (!isAgenticRunning) {
              clearAgenticSteps()
              handleAgenticGenerate()
            } else {
              handleAbortAgentic()
            }
          }}
          className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
        >
          {isAgenticRunning ? (
            <>
              <Loader2 size={14} className="animate-spin mr-1.5" />
              {t('modal.abortGenerate')}
            </>
          ) : (
            <>
              <Wand2 size={14} className="mr-1.5" />
              {t('modal.startGenerate')}
            </>
          )}
        </Button>
      </div>
    </div>
  )

  // 渲染手动编辑界面
  const renderManualEdit = () => (
    <div className="flex-1 min-h-0 overflow-y-auto pr-2 space-y-5">
      {/* 知识名称 */}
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
          autoFocus={createMode === 'manual'}
          disabled={mode === 'edit' || isNameLocked}
          invalid={invalidFields.has('name')}
        />
        {(mode === 'edit' || isNameLocked) && (
          <p className="mt-1 text-xs text-macos-text-tertiary">
            {isNameLocked ? t('modal.nameLocked') : t('modal.nameImmutable')}
          </p>
        )}
      </div>

      {/* 知识摘要 */}
      <div>
        <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
          <MessageSquare size={16} className="text-macos-text-secondary" />
          {t('modal.summary')}
        </label>
        <Textarea
          placeholder={t('modal.summaryPlaceholder')}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          rows={2}
        />
      </div>

      {/* 知识分类 - 点击弹出文件夹选择器 */}
      <div>
        <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
          <FolderOpen size={16} className="text-macos-text-secondary" />
          {t('modal.category')}
        </label>
        <button
          type="button"
          onClick={() => setIsCategorySelectOpen(true)}
          className={`w-full flex items-center justify-between px-3 py-2 text-left text-sm border rounded-lg transition-colors
            ${category ? 'border-gray-200 bg-white hover:border-gray-300' : 'border-gray-200 bg-white hover:border-gray-300 text-macos-text-tertiary'}`}
        >
          <span className="flex items-center gap-2 truncate">
            {category ? (
              <>
                <FolderOpen size={14} className="text-gray-400 flex-shrink-0" />
                <span className="text-gray-700">{category}</span>
              </>
            ) : (
              <span>{t('modal.categoryHint')}</span>
            )}
          </span>
          <ChevronRight size={14} className="text-gray-400 flex-shrink-0" />
        </button>
        <p className="mt-1 text-xs text-macos-text-tertiary">
          {t('modal.categoryPathHint')}
        </p>
      </div>

      {/* 知识标签 */}
      <div>
        <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
          <Tag size={16} className="text-macos-text-secondary" />
          {t('modal.tags')}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {/* 已添加的标签 */}
          {tags.map((tag, index) => (
            <span
              key={index}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 text-blue-600 rounded-full text-sm"
            >
              {tag}
              <button
                type="button"
                onClick={() => handleRemoveTag(index)}
                className="ml-0.5 hover:text-blue-800 transition-colors"
              >
                <X size={14} />
              </button>
            </span>
          ))}

          {/* 添加标签按钮或输入框 */}
          {isAddingTag ? (
            <div className="inline-flex items-center gap-1">
              <input
                ref={tagInputRef}
                type="text"
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                onKeyDown={handleTagKeyDown}
                placeholder={t('modal.tagPlaceholder')}
                className="px-2.5 py-1 w-24 text-sm border border-gray-300 rounded-full focus:outline-none focus:border-gray-400"
              />
              <button
                type="button"
                onClick={handleAddTag}
                className="p-1 hover:bg-gray-100 rounded-full transition-colors"
              >
                <Check size={16} className="text-green-600" />
              </button>
              <button
                type="button"
                onClick={handleCancelAddTag}
                className="p-1 hover:bg-gray-100 rounded-full transition-colors"
              >
                <X size={16} className="text-gray-400" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setIsAddingTag(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-dashed border-gray-300 text-gray-500 rounded-full text-sm hover:border-gray-400 hover:text-gray-600 transition-colors"
            >
              <Plus size={14} />
              {t('modal.addTag')}
            </button>
          )}
        </div>
        <p className="mt-1 text-xs text-macos-text-tertiary">{t('modal.tagsHint')}</p>
      </div>

      {/* 知识内容 */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <label className="flex items-center gap-2 text-sm font-medium text-macos-text">
            <BookOpen size={16} className="text-macos-text-secondary" />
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
              {t('modal.edit')}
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
              {t('modal.preview')}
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
            excludePath={excludePath}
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
  )

  // 根据模式渲染内容
  const renderContent = () => {
    if (mode === 'edit') {
      return renderManualEdit()
    }

    switch (createMode) {
      case 'select':
        return renderModeSelect()
      case 'agentic':
        return renderAgenticCreate()
      case 'manual':
        return renderManualEdit()
      default:
        return renderModeSelect()
    }
  }

  // 计算是否显示底部按钮
  const showFooter = mode === 'edit' || createMode === 'manual'

  return (
    <>
      <Modal
        layoutKey="knowledge"
        persistLayout={mode === 'edit' || createMode !== 'select'}
        isOpen={isOpen}
        onClose={() => handleClose()}
        title={mode === 'create' ? '' : t('modal.titleEdit')}
        size={mode === 'create' && createMode === 'select' ? 'sm' : 'xl'}
        footer={
          showFooter ? (
            <div className="flex justify-end gap-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (mode === 'edit') {
                    handleClose()
                  } else {
                    // 手动创建模式下，如果有内容，显示确认弹窗
                    if (name.trim() || summary.trim() || content.trim()) {
                      setShowBackConfirm(true)
                    } else {
                      setCreateMode('select')
                    }
                  }
                }}
              >
                {mode === 'edit' ? t('modal.cancel') : t('modal.back')}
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
          ) : undefined
        }
      >
        {renderContent()}
      </Modal>

      {/* 确认关闭弹窗 */}
      <ConfirmModal
        isOpen={showConfirm}
        title={t('modal.exitConfirm.title')}
        message={t('modal.exitConfirm.message')}
        confirmText={t('modal.exitConfirm.confirm')}
        cancelText={t('modal.exitConfirm.cancel')}
        onConfirm={handleConfirmClose}
        onCancel={handleCancelClose}
      />

      {/* 确认返回选择弹窗 */}
      <ConfirmModal
        isOpen={showBackConfirm}
        title={t('modal.backConfirm.title')}
        message={t('modal.backConfirm.message')}
        confirmText={t('modal.backConfirm.confirm')}
        cancelText={t('modal.backConfirm.cancel')}
        onConfirm={handleConfirmBack}
        onCancel={handleCancelBack}
      />

      {/* 分类选择弹窗 */}
      <CategorySelectModal
        isOpen={isCategorySelectOpen}
        onClose={() => setIsCategorySelectOpen(false)}
        onSelect={(path) => setCategory(path)}
        currentCategory={category}
      />
    </>
  )
}