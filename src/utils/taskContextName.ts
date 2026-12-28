import type { TFunction } from 'i18next'

/**
 * 自动创建的「初始上下文」在存储层固定使用的内部名（同时用于文件名与 trace 事件字段）。
 * 这是稳定的哨兵值：不能在生成/写盘时按语言改写，否则旧数据、重命名、同名覆盖都会漂移。
 * 展示层统一通过本模块按当前界面语言渲染。
 */
export const INITIAL_CONTEXT_NAME = '初始上下文'

// 时间线 / 上下文卡片文案都在 tasks 命名空间；与 useTranslation('tasks') 返回的 t 精确兼容。
type Translate = TFunction<'tasks'>

/** 上下文主题的显示名：初始上下文哨兵按当前语言渲染，用户自建主题原样保留。 */
export const taskContextDisplayName = (name: string, t: Translate): string =>
  name === INITIAL_CONTEXT_NAME ? t('context.initialName') : name

/** 「文件夹/主题」显示路径：只映射主题段，文件夹保持原样。 */
export const taskContextDisplayPath = (folder: string, name: string, t: Translate): string => {
  const displayName = taskContextDisplayName(name, t)
  return folder ? `${folder}/${displayName}` : displayName
}

/** 对已经拼成「文件夹/主题」的字符串做同样的末段映射（用于旧 trace 的 message 原文）。 */
export const localizeTaskContextPath = (path: string, t: Translate): string => {
  const slash = path.lastIndexOf('/')
  if (slash < 0) return taskContextDisplayName(path, t)
  return path.slice(0, slash + 1) + taskContextDisplayName(path.slice(slash + 1), t)
}
