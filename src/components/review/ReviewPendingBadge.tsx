import type { FC } from 'react'

interface ReviewPendingBadgeProps {
  count: number
  className?: string
}

/**
 * 资产列表项的「待审」角标：挂在卡片右上角外侧的小气泡。
 * 只做展示，pointer-events-none 避免挡住卡片自身的 hover 操作按钮。
 */
export const ReviewPendingBadge: FC<ReviewPendingBadgeProps> = ({ count, className = '' }) => {
  if (count <= 0) return null
  return (
    <span
      className={`
        pointer-events-none absolute -top-1.5 -right-1.5 z-10
        inline-flex items-center gap-1 px-2 py-0.5 rounded-full
        bg-amber-50 border border-amber-200 text-amber-600
        text-[11px] font-medium leading-none shadow-sm
        ${className}
      `}
    >
      待审
      <span className="text-amber-600">{count > 99 ? '99+' : count}</span>
    </span>
  )
}