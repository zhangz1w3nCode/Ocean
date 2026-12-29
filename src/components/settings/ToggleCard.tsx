import type { FC, ReactNode } from 'react'
import { Switch } from '../ui'

/**
 * 设置页「图标 + 标题 + 说明 + 右侧开关」卡片。
 *
 * 这份视觉原本内联在 工作流 → 设置 的「LLM 智能审核产物」卡片里；新增 设置 → 索引
 * 需要同一张卡，因此上提成组件，两处共用一份 DOM 结构与样式，避免出现两套皮肤。
 */
export interface ToggleCardProps {
  icon: ReactNode
  title: string
  description: string
  checked: boolean
  onToggle: (checked: boolean) => void
  disabled?: boolean
  children?: ReactNode
  testId?: string
  switchTestId?: string
}

export const ToggleCard: FC<ToggleCardProps> = ({
  icon,
  title,
  description,
  checked,
  onToggle,
  disabled = false,
  children,
  testId,
  switchTestId,
}) => {
  return (
    <div className="p-4 rounded-lg border border-gray-100" data-testid={testId}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {icon}
          <div className="text-sm font-medium text-macos-text">{title}</div>
        </div>
        <span data-testid={switchTestId}>
          <Switch checked={checked} onChange={onToggle} size="sm" disabled={disabled} />
        </span>
      </div>
      <div className="mt-2 text-xs text-macos-text-tertiary leading-relaxed">{description}</div>
      {children}
    </div>
  )
}
