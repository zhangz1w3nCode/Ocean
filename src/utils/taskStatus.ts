import type { TFunction } from 'i18next'
import type { TaskStatus } from '../types'

// 状态文案都来自 tasks 命名空间；用 TFunction<'tasks'> 保持与 useTranslation('tasks') 的精确类型兼容。
type Translate = TFunction<'tasks'>

// 内部状态值只用于存储与状态机判断，绝不直接进界面：展示一律走 i18n。
export const TASK_STATUS_VALUES: readonly TaskStatus[] = ['等待处理', '处理中', '已完成', '已取消']

const STATUS_I18N_KEY: Record<TaskStatus, string> = {
  '等待处理': 'status.pending',
  '处理中': 'status.processing',
  '已完成': 'status.completed',
  '已取消': 'status.cancelled',
}

/** 状态枚举 → 当前语言文案；未知值原样返回（旧数据/扩展值不崩）。 */
export const taskStatusLabel = (t: Translate, status: string | null | undefined): string => {
  if (!status) return ''
  const key = STATUS_I18N_KEY[status as TaskStatus]
  return key ? t(key) : status
}
