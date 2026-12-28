import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { FlowEditor } from '../components/flow/FlowEditor'
import { useWorkflowStore } from '../stores/workflowStore'
import { useFlowEditorStore } from '../stores/flowEditorStore'
import { useToastStore } from '../stores/toastStore'

interface FlowEditorPageProps {
  workflowId?: string
  onBack?: () => void
}

export const FlowEditorPage: FC<FlowEditorPageProps> = ({
  workflowId,
  onBack,
}) => {
  const { t } = useTranslation('flow')
  const { saveWorkflowData, getWorkflowById } = useWorkflowStore()
  const { nodes, edges } = useFlowEditorStore()
  const { addToast } = useToastStore()

  const workflow = workflowId ? getWorkflowById(workflowId) : null
  const workflowName = workflow?.name || t('editor.unnamedWorkflow')

  const handleSave = async () => {
    if (!workflowId) {
      addToast(t('editor.saveNoId'), 'error')
      return
    }

    // 显示"正在保存..."，不自动消失（duration = 0）
    const loadingToastId = addToast(t('editor.saving'), 'info', 0)

    const success = await saveWorkflowData(workflowId, nodes, edges)

    // 移除"正在保存..."提示
    useToastStore.getState().removeToast(loadingToastId)

    // 显示结果
    if (success) {
      addToast(t('editor.saveSuccess'), 'success')
    } else {
      addToast(t('editor.saveFailed'), 'error')
    }
  }

  return (
    <div className="h-full w-full">
      <FlowEditor
        workflowId={workflowId}
        workflowName={workflowName}
        onBack={onBack}
        onSave={handleSave}
      />
    </div>
  )
}