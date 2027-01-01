import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useEffect, useRef } from 'react'
import { Type, Wand2, Eye, Edit3, MessageSquare, FileCode, FileText, FolderOpen, Plus, Trash2, PenLine, Brain, Bot, Loader2 } from 'lucide-react'
import { Modal, Input, Textarea, Button, ConfirmModal, MarkdownEditor, MarkdownRenderer, OptimizeModal } from '../ui'
import { SkillResourceDetailModal } from './SkillResourceDetailModal'
import { SkillResourceEditModal } from './SkillResourceEditModal'
import { useToastStore } from '../../stores/toastStore'
import { shouldShowAssetWriteSuccessToast } from '../../utils/reviewFeedback'
import { assetSaveReferenceNotices } from '../../utils/assetSaveReferenceNotice'
import { useReviewStore } from '../../stores/reviewStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useProjectStore } from '../../stores/projectStore'
import { generateWithLLM, parseLlmContent } from '../../services/llmService'
import { getDefaultLLMProvider, isElectron, loadSkillTemplateFile, loadSkillResourcesDetailed } from '../../utils/storage'
import { useAgentLoop } from '../../hooks/useAgentLoop'
import { AgentLoopLogger } from '../agent/AgentLoopLogger'
import type { AssetSaveOutcome, SkillFile, SkillResource } from '../../types'
import { getAssetDirName } from '../../utils/asset-config'
import { buildAssetDirRef } from '../../utils/referencePath'
import {
  type SkillDraftResources,
  emptySkillDraftResources,
  toSkillDraftResources,
  upsertSkillDraftFile,
  removeSkillDraftFile,
  toSkillResources,
  type SkillDraftInput,
} from '../../utils/skillDraft'

// 创建模式类型
type CreateMode = 'select' | 'manual' | 'smart' | 'agentic'

interface SkillModalProps {
  isOpen: boolean
  onClose: () => void
  // 草稿一次提交：技能内容 + 全部资源文件（托管态只产生 1 条待审）
  onConfirm: (draft: Omit<SkillDraftInput, 'source'>) => Promise<AssetSaveOutcome>
  mode: 'create' | 'edit'
  initialData?: SkillFile
  existingNames?: string[]
}

type TabType = 'content' | 'scripts' | 'references' | 'examples'

const tabConfig = {
  content: {
    label: 'tabs.content',
    icon: Wand2,
    color: 'text-violet-600',
    bgColor: 'bg-violet-50',
  },
  scripts: {
    label: 'tabs.scripts',
    icon: FileCode,
    color: 'text-violet-600',
    bgColor: 'bg-violet-50',
  },
  references: {
    label: 'tabs.references',
    icon: FileText,
    color: 'text-blue-600',
    bgColor: 'bg-blue-50',
  },
  examples: {
    label: 'tabs.examples',
    icon: FolderOpen,
    color: 'text-green-600',
    bgColor: 'bg-green-50',
  },
}

export const SkillModal: FC<SkillModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  mode,
  initialData,
  existingNames = [],
}) => {
  const { t } = useTranslation('skills')
  const { addToast } = useToastStore()
  const { agenticConfig, loadAgenticConfig } = useSettingsStore()
  const { currentProject } = useProjectStore()

  // 创建模式
  const [createMode, setCreateMode] = useState<CreateMode>('select')

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [content, setContent] = useState('')

  // LLM创建的用户描述
  const [userDescription, setUserDescription] = useState('')

  // 加载状态
  const [isGenerating, setIsGenerating] = useState(false)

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

  // 计算排除路径（编辑模式下排除当前技能）
  const excludePath = mode === 'edit' && initialData ? buildAssetDirRef('skills', initialData.name) : undefined

  // 编辑/预览模式
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('edit')

  // 标签页状态
  const [activeTab, setActiveTab] = useState<TabType>('content')

  // 草稿里的资源文件（只在内存：新增/编辑/删除都不写盘、不入队）
  const [draftResources, setDraftResources] = useState<SkillDraftResources>(emptySkillDraftResources)
  // 未纳入草稿的非文本文件（二进制 / 非 UTF-8 文本）：磁盘原文件保持不变，必须显式告知用户
  const [skippedDraftFiles, setSkippedDraftFiles] = useState<string[]>([])

  // 资源详情弹窗状态
  const [isResourceDetailOpen, setIsResourceDetailOpen] = useState(false)
  const [viewingResource, setViewingResource] = useState<SkillResource | null>(null)

  // 资源编辑弹窗状态
  const [isResourceEditOpen, setIsResourceEditOpen] = useState(false)
  const [resourceEditMode, setResourceEditMode] = useState<'create' | 'edit'>('create')
  const [editingResource, setEditingResource] = useState<SkillResource | null>(null)

  // 确认弹窗状态
  const [showConfirm, setShowConfirm] = useState(false)
  const [showBackConfirm, setShowBackConfirm] = useState(false)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deletingFileName, setDeletingFileName] = useState<string | null>(null)

  // 优化弹窗状态
  const [showOptimizeModal, setShowOptimizeModal] = useState(false)

  // 验证失败的字段
  const [invalidFields, setInvalidFields] = useState<Set<string>>(new Set())

  // 初始数据快照（用于检测是否有修改）
  const initialSnapshot = useRef<string>('')

  // 生成当前数据快照（含草稿文件）
  const getSnapshot = () => {
    return JSON.stringify({
      name,
      description,
      content,
      draftResources,
      createMode,
      userDescription,
    })
  }

  // 检测是否有修改
  const hasChanges = () => {
    return getSnapshot() !== initialSnapshot.current
  }

  // 打开弹窗时把该技能现有的 SKILL.md 与 scripts/·references/·examples/ 下的文本文件读进草稿。
  // 非文本文件（二进制 / 非 UTF-8 文本，判定在主进程 isSnapshotTextFile）不进草稿：
  // 读成字符串会得到替换字符，写回就是不可逆损坏（P1-A）。原文件不会被写、也不会被删。
  const loadAllResources = async (skillName: string) => {
    const [scripts, references, examples] = await Promise.all([
      loadSkillResourcesDetailed(skillName, 'scripts'),
      loadSkillResourcesDetailed(skillName, 'references'),
      loadSkillResourcesDetailed(skillName, 'examples'),
    ])
    setDraftResources(toSkillDraftResources({
      scripts: scripts.files,
      references: references.files,
      examples: examples.files,
    }))
    const skipped = [...scripts.skipped, ...references.skipped, ...examples.skipped]
    setSkippedDraftFiles(skipped)
  }

  // 当弹窗打开或 initialData 变化时，重置表单
  useEffect(() => {
    if (isOpen) {
      // 加载 Agentic 配置
      loadAgenticConfig()

      if (mode === 'edit' && initialData) {
        setName(initialData.name)
        setDescription(initialData.description || '')
        setContent(initialData.content || '')
        setCreateMode('manual') // 编辑模式直接进入手动模式
        // 加载资源文件
        loadAllResources(initialData.name)
      } else {
        // 创建模式：重置为默认值
        setName('')
        setDescription('')
        setContent('')
        setUserDescription('')
        setCreateMode('select')
        setDraftResources(emptySkillDraftResources())
        setSkippedDraftFiles([])
      }
      setInvalidFields(new Set())
      setViewMode('edit')
      setActiveTab('content')
      closeResourceModals()
      clearAgenticSteps()
      // 延迟设置快照，确保状态已更新
      setTimeout(() => {
        initialSnapshot.current = getSnapshot()
      }, 0)
    }
  }, [isOpen, mode, initialData, loadAgenticConfig, clearAgenticSteps])

  // 智能生成技能
  const handleSmartGenerate = async () => {
    // 验证用户描述
    if (!userDescription.trim()) {
      setInvalidFields(new Set(['userDescription']))
      addToast(t('modal.toast.descRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    // 从配置文件获取启用 LLM 提供商
    const defaultProvider = await getDefaultLLMProvider()
    if (!defaultProvider) {
      addToast(t('modal.toast.noProvider'), 'warning')
      return
    }

    // 校验 Base URL
    if (!defaultProvider.baseUrl) {
      addToast(t('modal.toast.missingBaseUrl'), 'warning')
      return
    }

    // 校验 API Key
    if (!defaultProvider.apiKey) {
      addToast(t('modal.toast.missingApiKey'), 'warning')
      return
    }

    // 校验模型
    if (!defaultProvider.defaultModel) {
      addToast(t('modal.toast.missingModel'), 'warning')
      return
    }

    setIsGenerating(true)

    try {
      // 从本地文件加载模板
      const promptTemplate = await loadSkillTemplateFile('llm-create')

      const result = await generateWithLLM(
        defaultProvider,
        promptTemplate,
        userDescription
      )

      if (!result.success || !result.content) {
        addToast(result.error || t('modal.toast.llmCallFailed'), 'error')
        setIsGenerating(false)
        return
      }

      // 解析返回的内容
      const parsed = parseLlmContent(result.content)
      if (!parsed) {
        addToast(t('modal.toast.parseFailed'), 'warning')
        setIsGenerating(false)
        return
      }

      // 填充表单 - 只填充内容，名称和描述由用户填写
      setContent(parsed.content)

      // 切换到手动模式以进行编辑
      setCreateMode('manual')
      addToast(t('modal.toast.created'), 'success')
    } catch (error) {
      addToast(t('modal.toast.generateFailed', { error: error instanceof Error ? error.message : t('common:state.unknownError') }), 'error')
    } finally {
      setIsGenerating(false)
    }
  }

  // Agentic 智能生成技能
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
    const promptTemplate = await loadSkillTemplateFile('agentic-create')

    // 替换占位符，如果模板中没有占位符则自动追加
    let task: string
    if (promptTemplate.includes('{{userDescription}}')) {
      task = promptTemplate.replace(/\{\{userDescription\}\}/g, userDescription)
    } else {
      // 降级处理：模板中没有占位符，在末尾追加用户描述
      console.warn('[Agentic Skill Create] 模板中未找到 {{userDescription}} 占位符，将自动追加用户描述')
      task = `${promptTemplate}\n\n## ${t('modal.userRequirement')}\n${userDescription}`
    }

    // 获取启用的工具
    const enabledTools = agenticConfig.tools.filter(t => t.enabled)

    // 获取 LLM 提供商
    let selectedProvider = await getDefaultLLMProvider()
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
    console.log('[Agentic Skill Create] 开始执行 Agent Loop')
    console.log('[Agentic Skill Create] 任务:', userDescription)
    console.log('[Agentic Skill Create] 提供商:', selectedProvider.name)
    console.log('[Agentic Skill Create] 模型:', selectedModel)
    console.log('[Agentic Skill Create] 工具:', enabledTools.map(t => t.type).join(', '))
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
      console.error('[Agentic Skill Create] 执行失败:', error)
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
    // 验证技能名称
    if (!name.trim()) {
      setInvalidFields(new Set(['name']))
      addToast(t('modal.toast.nameRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    // 验证名称格式（只允许字母、数字、中划线、下划线）
    const nameRegex = /^[a-zA-Z0-9_-]+$/
    if (!nameRegex.test(name.trim())) {
      setInvalidFields(new Set(['name']))
      addToast(t('modal.toast.nameInvalid'), 'warning')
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
      setActiveTab('content')
      setInvalidFields(new Set(['content']))
      addToast(t('modal.toast.contentRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    // 清除验证失败状态
    setInvalidFields(new Set())

    // 提交：一个调用带 SKILL.md + 全部草稿文件（托管态 = 恰好 1 条待审）
    const outcome = await onConfirm({
      name: name.trim(),
      description: description.trim(),
      content: content.trim(),
      resources: draftResources,
    })

    if (outcome.success) {
      // 托管开启时只进审核队列（store 已弹「已进入审核队列」），不再谎报创建成功；
      // 与线上无差异时更不能再报成功（store 已弹「与线上无差异，未入队」）
      if (!outcome.unchanged && shouldShowAssetWriteSuccessToast(useReviewStore.getState().status.managed)) {
        addToast(mode === 'create' ? t('modal.toast.createSuccess') : t('modal.toast.updateSuccess'), 'success')
      }
      // 非文本文件没有写进快照：必须说出来，否则用户以为已经保存（P1-A / P2-R2）
      if (outcome.skippedBinaryFiles && outcome.skippedBinaryFiles.length > 0) {
        addToast(
          t('modal.toast.skippedBinary', { count: outcome.skippedBinaryFiles.length, files: outcome.skippedBinaryFiles.join(', ') }),
          'warning'
        )
      }
      // 未进入引用图的链接与 skippedBinaryFiles 同一提示位，不阻断「保存成功」语义
      for (const notice of assetSaveReferenceNotices(outcome)) addToast(notice, 'warning')
      handleClose(true)
    } else {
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
    setContent('')
    setUserDescription('')
    setInvalidFields(new Set())
    setActiveTab('content')
    setCreateMode('select')
    setDraftResources(emptySkillDraftResources())
    closeResourceModals()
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
    // 清空当前创建方式的内容（含草稿文件）
    setUserDescription('')
    clearAgenticSteps()
    setName('')
    setDescription('')
    setContent('')
    setDraftResources(emptySkillDraftResources())
    setCreateMode('select')
  }

  // 取消返回选择
  const handleCancelBack = () => {
    setShowBackConfirm(false)
  }

  // 关闭资源详情/编辑弹窗
  const closeResourceModals = () => {
    setIsResourceDetailOpen(false)
    setViewingResource(null)
    setIsResourceEditOpen(false)
    setEditingResource(null)
  }

  // 资源标签页：编辑态与手动创建态都可用（新建技能也能先加脚本/文档，保存时一次性创建）
  const canEditResources = mode === 'edit' || createMode === 'manual'

  // 新建资源文件
  const handleCreateResource = () => {
    setResourceEditMode('create')
    setEditingResource(null)
    setIsResourceEditOpen(true)
  }

  // 编辑资源文件
  const handleEditResource = (resource: SkillResource) => {
    setResourceEditMode('edit')
    setEditingResource(resource)
    setIsResourceEditOpen(true)
  }

  // 点击文件名查看详情
  const handleViewResource = (resource: SkillResource) => {
    setViewingResource(resource)
    setIsResourceDetailOpen(true)
  }

  // 从详情弹窗进入编辑
  const handleEditFromDetail = () => {
    if (viewingResource) {
      setIsResourceDetailOpen(false)
      setResourceEditMode('edit')
      setEditingResource(viewingResource)
      setIsResourceEditOpen(true)
    }
  }

  // 资源编辑保存回调：只改内存草稿（不写盘、不入队），保存技能时一并提交
  const handleSaveResourceCallback = async (fileName: string, fileContent: string) => {
    if (activeTab === 'content') return false
    setDraftResources((current) => upsertSkillDraftFile(current, activeTab, fileName, fileContent))
    addToast(t('modal.toast.addedToDraft'), 'info')
    return true
  }

  // 点击删除资源：草稿里删除就是普通编辑（不调 IPC、不提示「暂不支持」）
  const handleDeleteResourceClick = (name: string) => {
    setDeletingFileName(name)
    setDeleteConfirmOpen(true)
  }

  // 确认删除资源：只改草稿；保存后由审核通过把快照之外的线上文件删掉
  const handleConfirmDeleteResource = async () => {
    if (activeTab === 'content' || !deletingFileName) return
    const removing = deletingFileName
    setDraftResources((current) => removeSkillDraftFile(current, activeTab, removing))
    addToast(t('modal.toast.removedFromDraft'), 'info')
    setDeleteConfirmOpen(false)
    setDeletingFileName(null)
  }

  // 获取文件扩展名提示
  const getFilePlaceholder = () => {
    switch (activeTab) {
      case 'scripts':
        return 'main.py'
      case 'references':
      case 'examples':
        return 'document.md'
      default:
        return 'filename'
    }
  }

  // 获取内容提示
  const getContentPlaceholder = () => {
    switch (activeTab) {
      case 'scripts':
        return t('modal.scriptDefault')
      case 'references':
        return t('modal.referenceDefault')
      case 'examples':
        return t('modal.exampleDefault')
      default:
        return ''
    }
  }

  // 渲染模式选择界面
  const renderModeSelect = () => (
    <div className="flex flex-col items-center justify-center py-8 px-10">
      <div className="flex gap-6">
        <button
          onClick={() => setCreateMode('manual')}
          className="flex flex-col items-center gap-3 p-7 w-40 border border-gray-200 rounded-xl hover:border-gray-300 hover:bg-gray-50 transition-all"
        >
          <div className="w-12 h-12 rounded-full bg-yellow-50 flex items-center justify-center">
            <PenLine size={24} className="text-yellow-500" />
          </div>
          <span className="text-sm font-medium text-gray-700">{t('modal.createMode.manual')}</span>
        </button>
        <button
          onClick={() => setCreateMode('smart')}
          className="flex flex-col items-center gap-3 p-7 w-40 border border-gray-200 rounded-xl hover:border-gray-300 hover:bg-gray-50 transition-all"
        >
          <div className="w-12 h-12 rounded-full bg-pink-50 flex items-center justify-center">
            <Brain size={24} className="text-pink-400" />
          </div>
          <span className="text-sm font-medium text-gray-700">{t('modal.createMode.llm')}</span>
        </button>
        <button
          onClick={() => setCreateMode('agentic')}
          className="flex flex-col items-center gap-3 p-7 w-40 border border-gray-200 rounded-xl hover:border-gray-300 hover:bg-gray-50 transition-all"
        >
          <div className="w-12 h-12 rounded-full bg-blue-50 flex items-center justify-center">
            <Bot size={24} className="text-blue-500" />
          </div>
          <span className="text-sm font-medium text-gray-700">{t('modal.createMode.agentic')}</span>
        </button>
      </div>
    </div>
  )

  // 渲染 LLM 创建界面
  const renderSmartCreate = () => (
    <div className="space-y-5">
      {/* 用户描述输入 */}
      <div>
        <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
          <MessageSquare size={16} className="text-macos-text-secondary" />
          {t('modal.createPrompt')}
        </label>
        <Textarea
          placeholder={t('modal.createPlaceholder')}
          value={userDescription}
          onChange={(e) => {
            setUserDescription(e.target.value)
            if (invalidFields.has('userDescription')) setInvalidFields(new Set())
          }}
          rows={6}
          invalid={invalidFields.has('userDescription')}
          disabled={isGenerating}
        />
      </div>

      {/* 控制按钮 */}
      <div className="flex items-center justify-end gap-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            // 如果有输入内容，显示确认弹窗
            if (userDescription.trim()) {
              setShowBackConfirm(true)
            } else {
              setCreateMode('select')
            }
          }}
          disabled={isGenerating}
        >
          {t('modal.backToSelect')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={handleSmartGenerate}
          disabled={isGenerating}
          className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
        >
          {isGenerating ? (
            <>
              <Loader2 size={14} className="animate-spin mr-1.5" />
              {t('modal.generating')}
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
          {t('modal.backToSelect')}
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

  // 根据模式渲染内容
  const renderContent = () => {
    if (mode === 'edit') {
      return renderManualEdit()
    }

    switch (createMode) {
      case 'select':
        return renderModeSelect()
      case 'smart':
        return renderSmartCreate()
      case 'agentic':
        return renderAgenticCreate()
      case 'manual':
        return renderManualEdit()
      default:
        return renderModeSelect()
    }
  }

  // 渲染手动编辑界面
  const renderManualEdit = () => (
    <div className="flex-1 min-h-0 overflow-y-auto pr-2 space-y-5">
      {/* 技能名称 */}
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
          disabled={mode === 'edit'}
          invalid={invalidFields.has('name')}
        />
        {mode === 'edit' && (
          <p className="mt-1 text-xs text-macos-text-tertiary">{t('modal.nameImmutable')}</p>
        )}
        {mode === 'create' && (
          <p className="mt-1 text-xs text-macos-text-tertiary">{t('modal.nameRule')}</p>
        )}
      </div>

      {/* 技能描述 */}
      <div>
        <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
          <MessageSquare size={16} className="text-macos-text-secondary" />
          {t('modal.description')}
        </label>
        <Textarea
          placeholder={t('modal.descriptionPlaceholder')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={4}
        />
      </div>

      {/* 标签页切换 - 编辑模式与手动创建模式（可在保存前先把文件放进草稿） */}
      {canEditResources && (
        <div className="flex items-center gap-1 bg-gray-100 rounded-xl p-1.5">
          {(Object.keys(tabConfig) as TabType[]).map((tab) => {
            const config = tabConfig[tab]
            const Icon = config.icon
            const isActive = activeTab === tab
            return (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setActiveTab(tab)
                  closeResourceModals()
                }}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 flex-1 justify-center ${
                  isActive
                    ? 'bg-white text-gray-800 shadow-sm'
                    : 'text-gray-500 hover:text-gray-700 hover:bg-gray-200/50'
                }`}
              >
                <Icon size={16} className={isActive && 'color' in config ? config.color : ''} />
                {t(config.label)}
              </button>
            )
          })}
        </div>
      )}

      {/* 内容区域 */}
      {activeTab === 'content' ? (
        /* 技能内容编辑 */
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex items-center justify-between mb-1.5">
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text">
              <Wand2 size={16} className="text-violet-500" />
              {t('modal.content')}
            </label>
            <div className="flex items-center gap-2">
              {/* 优化按钮 - 编辑模式和手动创建模式显示 */}
              {(mode === 'edit' || createMode === 'manual') && (
                <button
                  type="button"
                  onClick={() => setShowOptimizeModal(true)}
                  disabled={!content.trim()}
                  title={t('modal.optimizeTitle')}
                  className="flex items-center justify-center w-7 h-7 rounded-md bg-gradient-to-r from-rose-400 via-fuchsia-500 to-indigo-500 text-white hover:from-rose-500 hover:via-fuchsia-600 hover:to-indigo-600 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
                >
                  <Wand2 size={14} />
                </button>
              )}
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
          </div>

          {/* 编辑模式 */}
          {viewMode === 'edit' && (
            <div className="flex-1 min-h-0">
              <MarkdownEditor
                placeholder={t('modal.contentPlaceholder')}
                value={content}
                onChange={(e) => {
                  setContent(e.target.value)
                  if (invalidFields.has('content')) setInvalidFields(new Set())
                }}
                invalid={invalidFields.has('content')}
                className="font-mono text-sm h-full"
                excludePath={excludePath}
              />
            </div>
          )}

          {/* 预览模式 */}
          {viewMode === 'preview' && (
            <div
              className={`bg-gray-50 rounded-lg p-4 flex-1 min-h-0 overflow-y-auto ${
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
      ) : (
        /* 资源文件管理 */
        <div className="space-y-3">
          {/* 目录说明 */}
          <div className={`${currentTabConfig.bgColor} rounded-lg p-3`}>
            <div className="flex items-center gap-2">
              <currentTabConfig.icon size={16} className={currentTabConfig.color} />
              <span className={`text-sm font-medium ${currentTabConfig.color}`}>
                {activeTab}/
              </span>
            </div>
          </div>

          {/* 未纳入草稿的非文本文件：明确告知，避免用户以为文件丢了或编辑已生效 */}
          {skippedDraftFiles.length > 0 && (
            <div className="text-xs bg-amber-50 text-amber-700 rounded-lg p-3">
              {t('modal.skippedDraft', { count: skippedDraftFiles.length, files: skippedDraftFiles.join(', ') })}
            </div>
          )}

          {/* 文件列表 */}
          <div className="border border-gray-200 rounded-lg divide-y divide-gray-100 max-h-[300px] overflow-y-auto">
            {currentResources.length > 0 ? (
              currentResources.map((resource) => (
                <div
                  key={resource.name}
                  className="flex items-center justify-between p-3 hover:bg-gray-50"
                >
                  <button
                    onClick={() => handleViewResource(resource)}
                    className="flex items-center gap-2 flex-1 text-left cursor-pointer"
                  >
                    <currentTabConfig.icon size={16} className={currentTabConfig.color} />
                    <span className="text-sm text-gray-700 hover:text-gray-900">{resource.name}</span>
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleEditResource(resource)}
                      className="p-1.5 hover:bg-gray-100 rounded text-gray-400 hover:text-gray-600"
                    >
                      <Edit3 size={14} />
                    </button>
                    <button
                      onClick={() => handleDeleteResourceClick(resource.name)}
                      className="p-1.5 hover:bg-red-50 rounded text-gray-400 hover:text-red-500"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))
            ) : (
              <div className="p-8 text-center">
                <p className="text-sm text-gray-400 mb-2">{t('modal.emptyFiles')}</p>
                <p className="text-xs text-gray-300">{t('modal.addFileHint')}</p>
              </div>
            )}
          </div>

          {/* 新建按钮 */}
          <Button
            variant="outline"
            size="sm"
            onClick={handleCreateResource}
            className="w-full border-dashed"
          >
            <Plus size={16} />
            {t('modal.addFile')}
          </Button>
        </div>
      )}

      {/* 创建模式提示 */}
      {mode === 'create' && createMode === 'manual' && (
        <div className="text-xs text-macos-text-tertiary bg-violet-50 rounded-lg p-3">
          <p className="font-medium text-violet-700 mb-1">{t('modal.createHintTitle')}</p>
          <p>{t('modal.createHintBody')}</p>
        </div>
      )}
    </div>
  )

  // 计算是否显示底部按钮
  const showFooter = mode === 'edit' || createMode === 'manual'

  // 获取当前 tab 的资源列表
  const currentResources = activeTab === 'content' ? [] : toSkillResources(draftResources, activeTab)
  const currentTabConfig = tabConfig[activeTab]

  return (
    <>
      <Modal
        layoutKey="skill"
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
                    if (name.trim() || description.trim() || content.trim()) {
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

      {/* 删除确认弹窗 */}
      <ConfirmModal
        isOpen={deleteConfirmOpen}
        title={t('modal.deleteFileConfirm.title')}
        message={t('modal.deleteFileConfirm.message', { name: deletingFileName })}
        confirmText={t('modal.deleteFileConfirm.confirm')}
        cancelText={t('modal.deleteFileConfirm.cancel')}
        onConfirm={handleConfirmDeleteResource}
        onCancel={() => {
          setDeleteConfirmOpen(false)
          setDeletingFileName(null)
        }}
      />

      {/* 优化弹窗 - 编辑模式和手动创建模式 */}
      {(mode === 'edit' || createMode === 'manual') && (
        <OptimizeModal
          isOpen={showOptimizeModal}
          onClose={() => setShowOptimizeModal(false)}
          currentContent={content}
          onConfirm={(optimizedContent) => {
            setContent(optimizedContent)
            addToast(t('modal.toast.optimizeApplied'), 'success')
          }}
          title={t('modal.optimizeTitle')}
          templateType="skill-optimize"
        />
      )}
      {/* 资源详情弹窗 */}
      {canEditResources && (
        <SkillResourceDetailModal
          isOpen={isResourceDetailOpen}
          onClose={() => {
            setIsResourceDetailOpen(false)
            setViewingResource(null)
          }}
          onEdit={handleEditFromDetail}
          resource={viewingResource}
          tabLabel={t(currentTabConfig.label)}
          TabIcon={currentTabConfig.icon}
          tabColor={currentTabConfig.color}
        />
      )}

      {/* 资源编辑弹窗 */}
      {canEditResources && (
        <SkillResourceEditModal
          isOpen={isResourceEditOpen}
          onClose={() => {
            setIsResourceEditOpen(false)
            setEditingResource(null)
          }}
          onConfirm={handleSaveResourceCallback}
          mode={resourceEditMode}
          initialData={editingResource}
          existingNames={currentResources.map((r) => r.name)}
          filePlaceholder={getFilePlaceholder()}
          contentPlaceholder={getContentPlaceholder()}
        />
      )}
    </>
  )
}
