/**
 * 工作流 WORKFLOW.md 生成器（渲染层入口）。
 *
 * 实现只有一份：electron/core/workflow-md-generator.ts（纯字符串、无 fs/React 依赖）。
 * 桌面端、CLI 与渲染层共用它，保证两边生成的 WORKFLOW.md 逐字节一致；
 * 语言按当前界面语言（= 当前项目语言）选择：en-US 生成英文模板，其余（含 zh-CN）保持中文原文。
 */
import i18n, { normalizeLanguage } from '../i18n'
import type { AppLanguage } from '../types'
import {
  ensureWorkflowId,
  generateWorkflowMd,
  newWorkflowId,
  type WorkflowMdLanguage,
} from '../../electron/core/workflow-md-generator'

export { ensureWorkflowId, newWorkflowId }

export const currentWorkflowMdLanguage = (): WorkflowMdLanguage =>
  normalizeLanguage(i18n.resolvedLanguage ?? i18n.language) as WorkflowMdLanguage

export const generateWorkflowMdContent = (
  workflow: any,
  nodes: any[],
  edges: any[],
  language: AppLanguage | WorkflowMdLanguage = currentWorkflowMdLanguage(),
): string => generateWorkflowMd(workflow, nodes, edges, language)
