import i18n from '../i18n'

/**
 * 状态文案映射。同时服务两种语义不同的状态：
 * - 实例整体状态（三态）：pending / running / completed
 * - 节点 trace 事件状态（时间线表）：active / completed / failed
 * 两者仅在 completed 上同形，其余不可混用。
 */
export function formatStatus(status: string): string {
  const statusKeyMap: Record<string, string> = {
    pending: 'ui:status.pending',
    running: 'ui:status.running',
    completed: 'ui:status.completed',
    active: 'ui:status.active',
    failed: 'ui:status.failed',
    unknown: 'ui:status.unknown',
  }
  const key = statusKeyMap[status]
  return key ? i18n.t(key) : status
}

export function formatRelativeTime(isoString: string): string {
  const date = new Date(isoString)
  const pad = (n: number) => n.toString().padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 当前界面语言对应的日期 locale（用于 toLocaleDateString 等）。 */
export const getDateLocale = (): string => (i18n.language === 'en-US' ? 'en-US' : 'zh-CN')
