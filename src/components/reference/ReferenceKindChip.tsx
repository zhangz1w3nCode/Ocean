import type { FC } from 'react'
import type { AssetKind } from '../../types'
import { getReferenceKindBadge } from './referenceGraphModel'

interface ReferenceKindChipProps {
  kind: AssetKind
  className?: string
}

export const ReferenceKindChip: FC<ReferenceKindChipProps> = ({ kind, className = '' }) => {
  const badge = getReferenceKindBadge(kind)
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[13px] font-medium ${className}`}
      style={{ color: badge.color, backgroundColor: badge.bgColor }}
    >
      {badge.label}
    </span>
  )
}
