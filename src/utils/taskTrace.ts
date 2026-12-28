import type { TFunction } from 'i18next'
import type { TaskTraceEvent } from '../types'
import { taskStatusLabel } from './taskStatus'
import { localizeTaskContextPath, taskContextDisplayName, taskContextDisplayPath } from './taskContextName'

// 时间线文案都在 tasks 命名空间；与 useTranslation('tasks') 返回的 t 精确兼容。
type Translate = TFunction<'tasks'>

// 任务时间线的结构化字段键。存储层只写这些稳定键，展示层按当前语言翻译。
export type TaskTraceFieldKey =
  | 'content'
  | 'handler'
  | 'related-codebases'
  | 'tags'
  | 'related-tasks'
  | 'workflow'
  | 'workflow-instance'

const FIELD_I18N_KEY: Record<string, string> = {
  content: 'timeline.field.content',
  handler: 'timeline.field.handler',
  'related-codebases': 'timeline.field.relatedCodebases',
  tags: 'timeline.field.tags',
  'related-tasks': 'timeline.field.relatedTasks',
  workflow: 'timeline.field.workflow',
  'workflow-instance': 'timeline.field.workflowInstance',
}

// 历史事件把中文字段名当值存过（任务内容/处理人/...）。读侧做一次映射，保证旧任务在 en 下也不出中文。
const LEGACY_FIELD_KEY: Record<string, TaskTraceFieldKey> = {
  '任务内容': 'content',
  '处理人': 'handler',
  '关联仓库': 'related-codebases',
  '标签': 'tags',
  '关联任务': 'related-tasks',
  '绑定工作流': 'workflow',
  '绑定实例': 'workflow-instance',
}

const LEGACY_CREATED = /^\s*创建任务\s*$/
const LEGACY_UPDATED = /^\s*更新字段：(.*)$/
const LEGACY_STATUS = /^\s*状态变更：(.*?)\s*→\s*(.*)$/
const LEGACY_CONTEXT = /^\s*(新增|更新)上下文：(.*)$/

/** 字段值 → 稳定键；历史中文标签映射到 key，未知值原样保留（用户数据不猜）。 */
export const normalizeTaskTraceField = (field: unknown): string =>
  typeof field === 'string' ? (LEGACY_FIELD_KEY[field] ?? field) : String(field ?? '')

export const taskTraceFieldLabel = (t: Translate, field: unknown): string => {
  const key = normalizeTaskTraceField(field)
  const i18nKey = FIELD_I18N_KEY[key]
  return i18nKey ? t(i18nKey) : key
}

const contextPath = (evt: TaskTraceEvent, t: Translate): string => {
  if (evt.folder && evt.name) return taskContextDisplayPath(evt.folder, evt.name, t)
  if (evt.name) return taskContextDisplayName(evt.name, t)
  return evt.folder || ''
}

const joinFields = (t: Translate, fields: string[]): string =>
  fields.map((field) => taskTraceFieldLabel(t, field)).join(t('timeline.fieldSeparator'))

/**
 * 按当前语言组装事件说明。
 * 结构化字段优先；字段缺失时回落到历史 message（用模式映射，不用「按创建时语言固化」的原文）。
 */
export const formatTaskTraceMessage = (evt: TaskTraceEvent, t: Translate): string => {
  switch (evt.type) {
    case 'task-created':
      return t('timeline.message.taskCreated')
    case 'task-updated': {
      const fields = Array.isArray(evt.fields) ? evt.fields.filter((f) => typeof f === 'string') : []
      if (fields.length > 0) return t('timeline.message.taskUpdated', { fields: joinFields(t, fields) })
      break
    }
    case 'status-changed':
      if (evt.from != null && evt.to != null) {
        return t('timeline.message.statusChanged', {
          from: taskStatusLabel(t, evt.from),
          to: taskStatusLabel(t, evt.to),
        })
      }
      break
    case 'context-created':
    case 'context-updated': {
      const path = contextPath(evt, t)
      if (path) {
        return t(evt.type === 'context-created' ? 'timeline.message.contextCreated' : 'timeline.message.contextUpdated', { path })
      }
      break
    }
    default:
      break
  }

  const legacy = typeof evt.message === 'string' ? evt.message : ''
  if (LEGACY_CREATED.test(legacy)) return t('timeline.message.taskCreated')
  const updated = LEGACY_UPDATED.exec(legacy)
  if (updated) {
    const rawFields = updated[1].split('、').map((field) => field.trim()).filter(Boolean)
    if (rawFields.length > 0) return t('timeline.message.taskUpdated', { fields: joinFields(t, rawFields) })
  }
  const status = LEGACY_STATUS.exec(legacy)
  if (status) {
    return t('timeline.message.statusChanged', {
      from: taskStatusLabel(t, status[1].trim()),
      to: taskStatusLabel(t, status[2].trim()),
    })
  }
  const context = LEGACY_CONTEXT.exec(legacy)
  if (context) {
    return t(context[1] === '新增' ? 'timeline.message.contextCreated' : 'timeline.message.contextUpdated', {
      path: localizeTaskContextPath(context[2].trim(), t),
    })
  }
  return legacy || evt.type
}
