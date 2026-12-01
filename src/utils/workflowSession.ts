// 工作流编辑会话（编辑器是唯一写入口：提交前不产生任何文件）
export const isNewWorkflowSession = (workflowId?: string | null, newWorkflow?: unknown): boolean =>
  !workflowId && !!newWorkflow

/**
 * 「应用」只跑已通过版本：没有已落盘（无 meta-data）的工作流不可应用；
 * 新建会话（尚未提交审核）由 isNewWorkflowSession 单独判断。
 */
export const canApplyWorkflow = (workflow?: { hasMetadata?: boolean } | null): boolean =>
  workflow?.hasMetadata === true
