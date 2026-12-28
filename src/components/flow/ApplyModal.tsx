import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useEffect } from 'react'
import { Wand2, ArrowLeft, Edit3, Eye, Type, FileText } from 'lucide-react'
import { Modal, Button, MarkdownEditor, MarkdownRenderer, Input, Textarea } from '../ui'
import { useToastStore } from '../../stores/toastStore'
import { useSkillStore } from '../../stores/skillStore'

interface ApplyModalProps {
  isOpen: boolean
  onClose: () => void
  workflowName: string
  workflowId: string | null
}

type ApplyTarget = 'skill' | null
type Step = 'select' | 'edit'

export const ApplyModal: FC<ApplyModalProps> = ({
  isOpen,
  onClose,
  workflowName,
  workflowId,
}) => {
  const { t } = useTranslation('flow')
  const { addToast } = useToastStore()
  const { skillFiles, createSkill } = useSkillStore()
  const [step, setStep] = useState<Step>('select')
  const [selectedTarget, setSelectedTarget] = useState<ApplyTarget>(null)
  const [isCreating, setIsCreating] = useState(false)
  // 编辑/预览模式
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('preview')
  // 技能名称（可编辑）
  const [skillName, setSkillName] = useState('')
  // 技能描述（可编辑）
  const [skillDescription, setSkillDescription] = useState('')
  // 技能内容（可编辑）
  const [skillContent, setSkillContent] = useState('')

  // 根据当前工作流名称生成工作流路径。
  // 这里必须写完整的 `.ocean/` 前缀，不能用去点形式：
  // 这段内容会被写进技能文件，由外部 agent 在项目根直接读取文件，
  // 去点形式（workflows/x/WORKFLOW.md）只有 Ocean 自己的 resolveAssetRef 能解析。
  const workflowPath = `.ocean/workflows/${workflowName}/WORKFLOW.md`

  // 生成默认技能内容
  const generateDefaultSkillContent = () => `# 用户需求
- $ARGUMENTS

# 工作流
- 位置：\`${workflowPath}\`

# 强制要求
- 强制按照\`工作流\`的内容执行

# 禁止事项
- 不按照强制按照\`工作流\`的内容执行 注意替换内容中的工作流位置
`

  // 弹窗打开时重置状态
  useEffect(() => {
    if (isOpen) {
      setStep('select')
      setSelectedTarget(null)
      setViewMode('preview')

      // 生成默认名称和内容
      const baseName = workflowName.toLowerCase().replace(/\s+/g, '-')
      setSkillName(`${baseName}-workflow-skill`)
      setSkillDescription('')
      setSkillContent(generateDefaultSkillContent())
    }
  }, [isOpen, workflowName])

  // 选择目标并进入编辑步骤
  const handleSelectTarget = (target: ApplyTarget) => {
    if (!target) return
    setSelectedTarget(target)
    setStep('edit')
    setViewMode('preview')
  }

  // 返回选择步骤
  const handleBack = () => {
    setStep('select')
  }

  const applyTargets = [
    {
      id: 'skill' as const,
      name: t('apply.skillName'),
      description: t('apply.skillDesc'),
      icon: Wand2,
      color: 'bg-violet-100 text-violet-600',
    },
  ]

  const targetInfo = applyTargets.find(t => t.id === selectedTarget)

  const handleCreateSkill = async () => {
    if (!workflowId) {
      addToast(t('apply.noWorkflow'), 'error')
      return
    }

    // 检查名称是否已存在
    const existingNames = skillFiles.map((s) => s.name)
    if (existingNames.includes(skillName.trim())) {
      addToast(t('apply.alreadyApplied'), 'warning')
      return
    }

    setIsCreating(true)

    try {
      // 工作流资产在 .ocean/workflows/ 下。技能内容会被外部 agent 在项目根直接读取，
      // 因此这里统一归一化为**物理可解析的完整路径**（带 .ocean/ 前缀），而不是去点形式——
      // 去点形式只有 Ocean 的 resolveAssetRef 能解析，外部 agent 在磁盘上找不到。
      // 内容中可能残留任意旧前缀（.pi / .claude / .workflows），一并归一化，不影响用户其他编辑内容。
      const canonicalWorkflowPath = `.ocean/workflows/${workflowName}/WORKFLOW.md`
      let finalContent = skillContent
      finalContent = finalContent.split(`.pi/workflows/${workflowName}/WORKFLOW.md`).join(canonicalWorkflowPath)
      finalContent = finalContent.split(`.claude/workflows/${workflowName}/WORKFLOW.md`).join(canonicalWorkflowPath)
      finalContent = finalContent.split(`.workflows/${workflowName}/WORKFLOW.md`).join(canonicalWorkflowPath)
      // 创建技能
      const result = await createSkill({
        name: skillName.trim(),
        description: skillDescription.trim(),
        content: finalContent,
      })

      if (result) {
        addToast(t('apply.createSuccess'), 'success')
        onClose()
      } else {
        addToast(t('apply.createFailed'), 'error')
      }
    } catch (error) {
      console.error('创建技能失败:', error)
      addToast(t('apply.createFailed'), 'error')
    } finally {
      setIsCreating(false)
    }
  }

  const handleConfirm = () => {
    // 验证技能表单
    if (selectedTarget === 'skill') {
      if (!skillName.trim()) {
        addToast(t('apply.nameRequired'), 'warning')
        return
      }
      if (!skillDescription.trim()) {
        addToast(t('apply.descRequired'), 'warning')
        return
      }
      if (!skillContent.trim()) {
        addToast(t('apply.contentRequired'), 'warning')
        return
      }
      handleCreateSkill()
    }
  }

  // 获取当前名称和内容
  const currentName = skillName
  const currentContent = skillContent
  const setCurrentName = setSkillName
  const setCurrentContent = setSkillContent

  // 选择步骤
  if (step === 'select') {
    return (
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={t('apply.titleApply')}
        size="lg"
      >
        <div className="space-y-4">
          <p className="text-sm text-gray-500">
            {t('apply.desc', { name: workflowName })}
          </p>

          <div className="space-y-2">
            {applyTargets.map((target) => {
              const Icon = target.icon

              return (
                <button
                  key={target.id}
                  onClick={() => handleSelectTarget(target.id)}
                  className="w-full flex items-center gap-4 p-4 rounded-xl border-2 border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50 transition-all text-left"
                >
                  <div
                    className={`w-12 h-12 rounded-xl flex items-center justify-center ${target.color}`}
                  >
                    <Icon size={24} />
                  </div>

                  <div className="flex-1">
                    <h3 className="font-semibold text-gray-800">{target.name}</h3>
                    <p className="text-sm text-gray-500">{target.description}</p>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      </Modal>
    )
  }

  // 编辑步骤
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('apply.titleCreate', { name: targetInfo?.name || '' })}
      size="xl"
      headerLeft={
        <button
          onClick={handleBack}
          className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 transition-colors"
        >
          <ArrowLeft size={16} />
          {t('apply.back')}
        </button>
      }
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={isCreating}>
            {t('apply.cancel')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleConfirm}
            disabled={isCreating}
            className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isCreating ? t('apply.creating') : t('apply.create', { name: targetInfo?.name || '' })}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* 名称 */}
        <div>
          <label className="flex items-center gap-2 text-sm font-medium text-gray-700 mb-1.5">
            <Type size={16} className={selectedTarget === 'skill' ? 'text-violet-500' : 'text-gray-500'} />
            {t('apply.nameLabel', { name: targetInfo?.name || '' })}
          </label>
          <Input
            placeholder={t('apply.namePlaceholder', { name: targetInfo?.name || '' })}
            value={currentName}
            onChange={(e) => setCurrentName(e.target.value)}
          />
        </div>

        {/* 技能描述（仅技能时显示） */}
        {selectedTarget === 'skill' && (
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 mb-1.5">
              <FileText size={16} className="text-violet-500" />
              {t('apply.skillDescLabel')}
            </label>
            <Textarea
              placeholder={t('apply.skillDescPlaceholder')}
              value={skillDescription}
              onChange={(e) => setSkillDescription(e.target.value)}
              rows={2}
            />
          </div>
        )}

        {/* 编辑/预览切换 */}
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-medium text-gray-700">{t('apply.preview', { name: targetInfo?.name || '' })}</h4>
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
              {t('apply.edit')}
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
              {t('apply.previewBtn')}
            </button>
          </div>
        </div>

        {/* 编辑模式 */}
        {viewMode === 'edit' && (
          <MarkdownEditor
            value={currentContent}
            onChange={(e) => setCurrentContent(e.target.value)}
            rows={8}
            className="font-mono text-sm"
          />
        )}

        {/* 预览模式 */}
        {viewMode === 'preview' && (
          <div className="bg-gray-50 rounded-lg p-4 min-h-[200px] max-h-[300px] overflow-y-auto">
            {currentContent.trim() ? (
              <MarkdownRenderer content={currentContent} />
            ) : (
              <p className="text-sm text-gray-400 text-center py-8">
                {t('apply.empty')}
              </p>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
