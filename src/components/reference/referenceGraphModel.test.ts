import { describe, expect, it } from 'vitest'
import type { ReferenceGraphData } from '../../types'
import {
  getReferenceKindBadge,
  referenceImpactText,
  referenceNodeId,
  toReferenceForceGraphData,
} from './referenceGraphModel'

describe('reference graph model', () => {
  it('maps core graph nodes/edges to force-graph ids and links', () => {
    const graph: ReferenceGraphData = {
      nodes: [
        { kind: 'nodes', name: 'a', path: 'nodes/a.md' },
        { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
        { kind: 'nodes', name: 'missing', path: 'nodes/missing.md', missing: true },
      ],
      edges: [
        { from: 'nodes/a', to: 'skills/base', relation: 'uses' },
        { from: 'nodes/a', to: 'nodes/missing' },
      ],
    }
    expect(toReferenceForceGraphData(graph)).toEqual({
      nodes: [
        { kind: 'nodes', name: 'a', path: 'nodes/a.md', id: 'nodes/a' },
        { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md', id: 'skills/base' },
        { kind: 'nodes', name: 'missing', path: 'nodes/missing.md', missing: true, id: 'nodes/missing' },
      ],
      links: [
        { from: 'nodes/a', to: 'skills/base', relation: 'uses', source: 'nodes/a', target: 'skills/base' },
        { from: 'nodes/a', to: 'nodes/missing', source: 'nodes/a', target: 'nodes/missing' },
      ],
    })
    expect(referenceNodeId('knowledges', 'backend/api')).toBe('knowledges/backend/api')
  })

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
