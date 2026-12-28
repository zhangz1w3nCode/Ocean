import type { AssetKind } from '../../types'
import i18n from '../../i18n'
import { getReferenceType } from '../ui/MarkdownRenderer/WikiLink'

export interface ReferenceKindBadge {
  label: string
  color: string
  bgColor: string
}

/** 用 WikiLink 同一套路径判定获取六类资产的 chip 文案与配色。 */
export function getReferenceKindBadge(kind: AssetKind): ReferenceKindBadge {
  const path = kind === 'skills'
    ? 'skills/__reference__/SKILL.md'
    : kind === 'workflows'
      ? 'workflows/__reference__/WORKFLOW.md'
      : `${kind}/__reference__.md`
  const style = getReferenceType(path)
  return { label: style.icon, color: style.color, bgColor: style.bgColor }
}

/** 审核详情固定文案；N 为直接入向资产数（去重，由主进程保证）。 */
export function referenceImpactText(count: number): string {
  return i18n.t('reference:model.impact', { count })
}
