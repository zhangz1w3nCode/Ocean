import { describe, expect, it } from 'vitest'
import { canApplyWorkflow, isNewWorkflowSession } from './workflowSession'

describe('workflowSession', () => {
  it('新建会话识别（无 workflowId + 有会话名称）', () => {
    expect(isNewWorkflowSession(null, { name: '新工作流' })).toBe(true)
    expect(isNewWorkflowSession(undefined, { name: '新工作流' })).toBe(true)
    expect(isNewWorkflowSession('wf-1', null)).toBe(false)
    expect(isNewWorkflowSession(null, null)).toBe(false)
  })

  it('只有已落盘（有已通过版本）的工作流才能应用', () => {
    expect(canApplyWorkflow(null)).toBe(false) // 新建会话：无已通过版本
    expect(canApplyWorkflow({ hasMetadata: false })).toBe(false) // 仅内存
    expect(canApplyWorkflow({ hasMetadata: true })).toBe(true) // 已通过版本
  })
})
