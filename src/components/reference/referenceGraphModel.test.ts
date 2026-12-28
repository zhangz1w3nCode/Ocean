import { describe, expect, it } from 'vitest'
import { getReferenceKindBadge, referenceImpactText } from './referenceGraphModel'

describe('reference graph model', () => {
  it('uses WikiLink type labels and colors for all six asset kinds', () => {
    expect(getReferenceKindBadge('agents')).toEqual({ label: '智能体', color: '#9333EA', bgColor: '#F3E8FF' })
    expect(getReferenceKindBadge('nodes')).toEqual({ label: '节点', color: '#2563EB', bgColor: '#DBEAFE' })
    expect(getReferenceKindBadge('resources')).toEqual({ label: '资源', color: '#059669', bgColor: '#D1FAE5' })
    expect(getReferenceKindBadge('knowledges')).toEqual({ label: '知识', color: '#2563EB', bgColor: '#DBEAFE' })
    expect(getReferenceKindBadge('skills')).toEqual({ label: '技能', color: '#7C3AED', bgColor: '#EDE9FE' })
    expect(getReferenceKindBadge('workflows')).toEqual({ label: '工作流', color: '#DC2626', bgColor: '#FEE2E2' })
  })

  it('renders the direct-inbound impact count wording', () => {
    expect(referenceImpactText(0)).toBe('本次变更影响 0 处引用')
    expect(referenceImpactText(3)).toBe('本次变更影响 3 处引用')
  })
})
