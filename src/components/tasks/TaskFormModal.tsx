import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useEffect, useRef } from 'react'
import { Type, FileText, User, GitBranch, Tags, CircleDot, Edit3, Eye, Link2, Workflow } from 'lucide-react'
import { Modal, Input, Button, ConfirmModal, Dropdown, MarkdownEditor, MarkdownRenderer } from '../ui'
import { TagChipsInput } from './TagChipsInput'
import { WorkflowBindingPicker } from './WorkflowBindingPicker'
import { useToastStore } from '../../stores/toastStore'
import { useCodebaseStore } from '../../stores/codebaseStore'
import type { TaskSummary, TaskStatus, CreateTaskPayload, UpdateTaskPayload } from '../../types'

interface TaskFormModalProps {
  isOpen: boolean
  onClose: () => void
  mode: 'create' | 'edit'
  /** 编辑模式下的当前任务（提供名称/内容/处理人/仓库/标签/状态初值） */
  task?: TaskSummary & { content?: string } | null
  /** 创建模式的名称唯一性校验（已有任务名列表） */
  existingNames?: string[]
  /** 可关联的已有任务名列表（编辑模式自动排除自身） */
  taskOptions?: string[]
  onConfirm: (payload: CreateTaskPayload | UpdateTaskPayload) => Promise<boolean>
}

const STATUS_BADGE_CLASSES: Record<string, string> = {
  '等待处理': 'bg-gray-100 text-gray-500',
  '处理中': 'bg-blue-50 text-blue-600',
  '已完成': 'bg-green-50 text-green-600',
  '已取消': 'bg-red-50 text-red-600',
}

// 工作流名 → 实例 ID 列表。用无原型对象，避免工作流名恰好是 __proto__/constructor 时命中原型链
function buildInstancesByWorkflow(items: Array<{ instanceId: string; workflowName: string }>): Record<string, string[]> {
  const map: Record<string, string[]> = Object.create(null)
  for (const item of items) {
    if (!Object.hasOwn(map, item.workflowName)) map[item.workflowName] = []
    map[item.workflowName].push(item.instanceId)
  }
  return map
}

export const TaskFormModal: FC<TaskFormModalProps> = ({
  isOpen,
  onClose,
  mode,
  task = null,
  existingNames = [],
  taskOptions = [],
  onConfirm,
}) => {
  const { t } = useTranslation('tasks')
  const { addToast } = useToastStore()
  // 「关联仓库」可选项：当前项目 .ocean/codebases/ 下的代码库名称，打开表单时拉取
  const codebases = useCodebaseStore(s => s.codebases)
  useEffect(() => {
    if (isOpen) void useCodebaseStore.getState().loadCodebases()
  }, [isOpen])
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [handler, setHandler] = useState('')
  const [repoList, setRepoList] = useState<string[]>([])
  const [tagsList, setTagsList] = useState<string[]>([])
  const [relatedTaskList, setRelatedTaskList] = useState<string[]>([])
  // 绑定工作流 / 实例（可选项）：候选来自当前项目 .ocean/workflows/（经 preload IPC 读取）
  const [boundWorkflow, setBoundWorkflow] = useState('')
  const [boundInstance, setBoundInstance] = useState('')
  const [workflowOptions, setWorkflowOptions] = useState<string[]>([])
  const [instanceOptions, setInstanceOptions] = useState<Array<{ instanceId: string; workflowName: string }>>([])
  const [status, setStatus] = useState<TaskStatus>('等待处理')
  // 任务内容编辑/预览切换（仅创建模式的内容字段）
  const [contentPreview, setContentPreview] = useState<'edit' | 'preview'>('edit')

  const [invalidFields, setInvalidFields] = useState<Set<string>>(new Set())
  const [showConfirm, setShowConfirm] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const initialSnapshot = useRef<string>('')

  // 表单实时镜像（ref）：脏检测快照必须读到重置后的值，
  // 直接闭包捕获 state 会拿到「上一次会话 → 重置」间的旧值造成误判
  const formStateRef = useRef({ name, content, handler, repoList, tagsList, relatedTaskList, boundWorkflow, boundInstance, status })
  formStateRef.current = { name, content, handler, repoList, tagsList, relatedTaskList, boundWorkflow, boundInstance, status }

  const isCreate = mode === 'create'
  const taskStatus = (task?.status || '等待处理') as TaskStatus
  const isTerminal = !isCreate && (taskStatus === '已完成' || taskStatus === '已取消')
  const statusLabel: Record<TaskStatus, string> = {
    '等待处理': t('status.pending'),
    '处理中': t('status.processing'),
    '已完成': t('status.completed'),
    '已取消': t('status.cancelled'),
  }
  // 非终态均可手动选择状态（等待处理含自动流转选项；手动选择优先于自动规则）
  const canSelectStatus = !isCreate && !isTerminal
  // 选项 = 当前状态 + 可手动流转的前进状态
  const statusOptions: { value: TaskStatus; label: string }[] = taskStatus === '等待处理'
    ? [{ value: '等待处理', label: statusLabel['等待处理'] }, { value: '处理中', label: statusLabel['处理中'] }, { value: '已完成', label: statusLabel['已完成'] }, { value: '已取消', label: statusLabel['已取消'] }]
    : [{ value: '处理中', label: statusLabel['处理中'] }, { value: '已完成', label: statusLabel['已完成'] }, { value: '已取消', label: statusLabel['已取消'] }]

  const getSnapshot = () => {
    return JSON.stringify(formStateRef.current)
  }

  const hasChanges = () => getSnapshot() !== initialSnapshot.current

  useEffect(() => {
    if (isOpen) {
      if (isCreate) {
        setName('')
        setContent('')
        setHandler('')
        setRepoList([])
        setTagsList([])
        setRelatedTaskList([])
        setBoundWorkflow('')
        setBoundInstance('')
        setStatus('等待处理')
        setContentPreview('edit')
      } else {
        setName(task?.name || '')
        setContent(task?.content || '')
        setHandler(task?.handler || '')
        setRepoList(task?.relatedCodebases || [])
        setTagsList(task?.tags || [])
        setRelatedTaskList(task?.relatedTasks || [])
        setBoundWorkflow(task?.workflow || '')
        setBoundInstance(task?.workflowInstance || '')
        setStatus(taskStatus)
      }
      setInvalidFields(new Set())
      setTimeout(() => {
        initialSnapshot.current = getSnapshot()
      }, 0)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, mode, task])

  // 绑定候选：打开表单时拉取工作流与实例列表（仅 Electron 环境有 electronAPI）
  useEffect(() => {
    if (!isOpen) return
    const api = window.electronAPI
    if (!api) return
    void (async () => {
      try {
        const [wfRes, instRes] = await Promise.all([api.loadAllWorkflowFolders(), api.listWorkflowInstances()])
        if (wfRes?.success && wfRes.folders) setWorkflowOptions(wfRes.folders)
        if (instRes?.success && instRes.instances) {
          setInstanceOptions((instRes.instances as Array<{ instanceId: string; workflowName: string }>).map(i => ({
            instanceId: String(i.instanceId),
            workflowName: String(i.workflowName),
          })))
        }
      } catch (error) {
        console.error('加载工作流候选失败:', error)
      }
    })()
  }, [isOpen])

  const handleSubmit = async () => {
    if (isSubmitting) return

    // 门禁：等待处理 → 处中 必须先指定处理人（与后端状态机同步）
    if (!isCreate && status === '处理中' && taskStatus === '等待处理' && !handler.trim()) {
      setInvalidFields(new Set(['handler']))
      addToast(t('form.toast.handlerRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    if (!name.trim()) {
      setInvalidFields(new Set(['name']))
      addToast(t('form.toast.nameRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    if (isCreate && existingNames.includes(name.trim())) {
      setInvalidFields(new Set(['name']))
      addToast(t('form.toast.nameExists'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    if (isCreate && !content.trim()) {
      setInvalidFields(new Set(['content']))
      addToast(t('form.toast.contentRequired'), 'warning')
      setTimeout(() => setInvalidFields(new Set()), 3000)
      return
    }

    setInvalidFields(new Set())
    setIsSubmitting(true)

    let success: boolean
    if (isCreate) {
      success = await onConfirm({
        name: name.trim(),
        content: content.trim(),
        handler: handler.trim(),
        relatedCodebases: repoList,
        tags: tagsList,
        relatedTasks: relatedTaskList,
        workflow: boundWorkflow,
        workflowInstance: boundWorkflow ? boundInstance : '',
      } as CreateTaskPayload)
      if (success) addToast(t('form.toast.createSuccess'), 'success')
    } else {
      success = await onConfirm({
        name: name.trim(),
        content: content.trim(),
        handler: handler.trim(),
        relatedCodebases: repoList,
        tags: tagsList,
        relatedTasks: relatedTaskList,
        workflow: boundWorkflow,
        workflowInstance: boundWorkflow ? boundInstance : '',
        status: canSelectStatus ? status : undefined,
      } as UpdateTaskPayload)
      if (success) addToast(t('form.toast.updateSuccess'), 'success')
    }

    setIsSubmitting(false)
    if (success) handleClose(true)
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

  const handleConfirmClose = () => {
    setShowConfirm(false)
    handleClose(true)
  }

  const handleCancelClose = () => {
    setShowConfirm(false)
  }

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={() => handleClose()}
        title={isCreate ? t('form.titleCreate') : t('form.titleUpdate')}
        size="lg"
        autoHeight
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="ghost" size="sm" onClick={() => handleClose()}>
              {t('form.cancel')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
            >
              {isCreate ? t('form.create') : t('form.save')}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4 flex-1 min-h-0 pr-2">
          {/* 任务名称 */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <Type size={16} className="text-macos-text-secondary" />
              {t('form.name')}
            </label>
            <Input
              placeholder={t('form.namePlaceholder')}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (invalidFields.has('name')) setInvalidFields(new Set())
              }}
              autoFocus
              disabled={!isCreate}
              invalid={invalidFields.has('name')}
            />
            {!isCreate && (
              <p className="text-xs text-macos-text-tertiary mt-1">{t('form.nameImmutable')}</p>
            )}
          </div>

          {/* 任务处理人 */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <User size={16} className="text-macos-text-secondary" />
              {t('form.handler')}
            </label>
            <Input
              placeholder={t('form.handlerPlaceholder')}
              value={handler}
              onChange={(e) => {
                setHandler(e.target.value)
                if (invalidFields.has('handler')) setInvalidFields(new Set())
              }}
              invalid={invalidFields.has('handler')}
            />
            {!isCreate && taskStatus === '等待处理' && !handler.trim() && (
              <p className="text-xs text-macos-text-tertiary mt-1">{t('form.handlerHint')}</p>
            )}
          </div>

          {/* 关联仓库（胶囊多选） */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <GitBranch size={16} className="text-macos-text-secondary" />
              {t('form.codebases')}
            </label>
            <TagChipsInput
              items={repoList}
              onChange={setRepoList}
              addLabel={t('form.addCodebase')}
              placeholder={t('form.selectCodebase')}
              itemLabel={t('form.codebaseItem')}
              variant="gray"
              options={codebases.map(c => c.name)}
              emptyOptionHint={t('form.noCodebases')}
            />
          </div>

          {/* 任务标签（胶囊多选） */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <Tags size={16} className="text-macos-text-secondary" />
              {t('form.tags')}
            </label>
            <TagChipsInput
              items={tagsList}
              onChange={setTagsList}
              addLabel={t('form.addTag')}
              placeholder={t('form.tagPlaceholder')}
              itemLabel={t('form.tagItem')}
            />
          </div>

          {/* 关联任务（选择模式：从已有任务中选择，编辑模式排除自身） */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <Link2 size={16} className="text-macos-text-secondary" />
              {t('form.relatedTasks')}
            </label>
            <TagChipsInput
              items={relatedTaskList}
              onChange={setRelatedTaskList}
              addLabel={t('form.addRelatedTask')}
              placeholder={t('form.selectTask')}
              itemLabel={t('form.relatedTaskItem')}
              variant="gray"
              options={taskOptions.filter(t => t !== name)}
              emptyOptionHint={t('form.noTasks')}
            />
          </div>

          {/* 绑定工作流（可选）：虚线添加按钮 + 多级弹层——一级选工作流，展开后二级可选实例 ID */}
          <div>
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <Workflow size={16} className="text-macos-text-secondary" />
              {t('form.bindWorkflow')}
            </label>
            <WorkflowBindingPicker
              workflow={boundWorkflow}
              instance={boundInstance}
              workflows={workflowOptions}
              instancesByWorkflow={buildInstancesByWorkflow(instanceOptions)}
              onChange={({ workflow: nextWorkflow, instance: nextInstance }) => {
                setBoundWorkflow(nextWorkflow)
                setBoundInstance(nextInstance)
              }}
            />
          </div>

          {/* 任务内容：置于表单最下，携 flex-1 填满弹窗剩余高度；md 编辑（语法高亮）+ 预览切换；更新弹窗不渲染（内容编辑走任务内容卡片的放大弹窗） */}
          {isCreate && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="flex items-center justify-between mb-1.5">
                <label className="flex items-center gap-2 text-sm font-medium text-macos-text">
                  <FileText size={16} className="text-macos-text-secondary" />
                  {t('form.content')}
                </label>
                {/* 编辑/预览切换 */}
                <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-0.5">
                  <button
                    type="button"
                    onClick={() => setContentPreview('edit')}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                      contentPreview === 'edit'
                        ? 'bg-white text-gray-800 shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    <Edit3 size={14} />
                    {t('form.edit')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setContentPreview('preview')}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                      contentPreview === 'preview'
                        ? 'bg-white text-gray-800 shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    <Eye size={14} />
                    {t('form.preview')}
                  </button>
                </div>
              </div>
              {contentPreview === 'edit' ? (
                <div className="flex-1 min-h-0">
                  <MarkdownEditor
                    placeholder={t('form.contentPlaceholder')}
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
                <div className={`bg-gray-50 rounded-lg p-4 flex-1 min-h-0 overflow-y-auto ${invalidFields.has('content') ? 'ring-2 ring-gray-400' : ''}`}>
                  {content.trim() ? (
                    <MarkdownRenderer content={content} className="text-sm" />
                  ) : (
                    <p className="text-sm text-macos-text-tertiary text-center py-8">{t('form.empty')}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 状态：编辑模式 */}
          {!isCreate && (
            <div>
              <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
                <CircleDot size={16} className="text-macos-text-secondary" />
                {t('form.status')}
              </label>
              {canSelectStatus ? (
                <div className="flex items-center gap-3">
                  <Dropdown
                    value={status}
                    onChange={(v) => setStatus(v as TaskStatus)}
                    options={statusOptions}
                    placeholder={taskStatus}
                    className="w-48"
                  />
                  {taskStatus === '等待处理' && !handler.trim() && (
                    <span className="text-xs text-macos-text-tertiary">{t('form.statusHintNoHandler')}</span>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className={`text-xs px-2 py-0.5 rounded-md font-medium ${STATUS_BADGE_CLASSES[taskStatus] || STATUS_BADGE_CLASSES['等待处理']}`}>
                    {taskStatus}
                  </span>
                  <span className="text-xs text-macos-text-tertiary">{t('form.terminalHint')}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* 确认关闭弹窗（有未保存修改时） */}
      <ConfirmModal
        isOpen={showConfirm}
        title={t('form.exitTitle')}
        message={t('form.exitMessage')}
        confirmText={t('form.exitConfirm')}
        cancelText={t('form.keepEditing')}
        onConfirm={handleConfirmClose}
        onCancel={handleCancelClose}
      />
    </>
  )
}
