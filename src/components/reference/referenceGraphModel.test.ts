import { describe, expect, it } from 'vitest'
import type { ReferenceGraphData } from '../../types'
import {
  REFERENCE_FILTER_KIND_ORDER,
  filterCentersByName,
  filterReferenceGraph,
  getReferenceKindBadge,
  splitByQuery,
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

  describe('splitByQuery', () => {
    it('returns one unmatched segment when nothing matches', () => {
      expect(splitByQuery('客户成功助手', '不存在')).toEqual([{ text: '客户成功助手', match: false }])
      expect(splitByQuery('客户成功助手', '')).toEqual([{ text: '客户成功助手', match: false }])
    })

    it('splits a leading hit', () => {
      expect(splitByQuery('客户成功助手', '客户')).toEqual([
        { text: '客户', match: true },
        { text: '成功助手', match: false },
      ])
    })

    it('splits a trailing hit', () => {
      expect(splitByQuery('销售话术基线', '基线')).toEqual([
        { text: '销售话术', match: false },
        { text: '基线', match: true },
      ])
    })

    it('marks every occurrence in one line', () => {
      expect(splitByQuery('客户成功助手 · 客户画像规范', '客户')).toEqual([
        { text: '客户', match: true },
        { text: '成功助手 · ', match: false },
        { text: '客户', match: true },
        { text: '画像规范', match: false },
      ])
    })

    it('matches case-insensitively while keeping the original casing', () => {
      expect(splitByQuery('Customer Success', 'customer')).toEqual([
        { text: 'Customer', match: true },
        { text: ' Success', match: false },
      ])
      expect(splitByQuery('ocean-cli', 'OCEAN')).toEqual([
        { text: 'ocean', match: true },
        { text: '-cli', match: false },
      ])
    })
  })

  describe('filterCentersByName', () => {
    const centers = [
      { kind: 'nodes' as const, name: '客户资料清洗' },
      { kind: 'knowledges' as const, name: '客户画像规范' },
      { kind: 'agents' as const, name: 'Customer Success' },
      { kind: 'skills' as const, name: 'ocean-cli' },
    ]

    it('returns no center for an empty or whitespace-only query', () => {
      expect(filterCentersByName(centers, '')).toEqual([])
      expect(filterCentersByName(centers, '   ')).toEqual([])
    })

    it('matches asset names case-insensitively and trims the query', () => {
      expect(filterCentersByName(centers, 'customer').map((center) => center.name)).toEqual(['Customer Success'])
      expect(filterCentersByName(centers, '  OCEAN  ').map((center) => center.name)).toEqual(['ocean-cli'])
      expect(filterCentersByName(centers, '客户').map((center) => center.name)).toEqual(['客户资料清洗', '客户画像规范'])
    })

    it('matches the localized type name', () => {
      expect(filterCentersByName(centers, '知识').map((center) => center.name)).toEqual(['客户画像规范'])
      expect(filterCentersByName(centers, '智能体').map((center) => center.name)).toEqual(['Customer Success'])
      expect(filterCentersByName(centers, '技能').map((center) => center.name)).toEqual(['ocean-cli'])
    })

    it('returns an empty list when nothing matches', () => {
      expect(filterCentersByName(centers, '不存在的资产')).toEqual([])
    })
  })

  describe('filterReferenceGraph', () => {
    const graph: ReferenceGraphData = {
      nodes: [
        { kind: 'nodes', name: 'a', path: 'nodes/a.md' },
        { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
        { kind: 'knowledges', name: 'doc', path: 'knowledges/doc.md' },
        { kind: 'nodes', name: 'missing', path: 'nodes/missing.md', missing: true },
      ],
      edges: [
        { from: 'nodes/a', to: 'skills/base', relation: 'uses' },
        { from: 'skills/base', to: 'knowledges/doc', relation: 'documents' },
        { from: 'nodes/a', to: 'nodes/missing' },
      ],
    }

    it('keeps the original graph when every kind is visible and missing targets are shown', () => {
      expect(filterReferenceGraph(graph, REFERENCE_FILTER_KIND_ORDER, true)).toEqual(graph)
    })

    it('drops a hidden kind and every edge touching it', () => {
      const filtered = filterReferenceGraph(graph, REFERENCE_FILTER_KIND_ORDER.filter((kind) => kind !== 'skills'), true)
      expect(filtered.nodes.map((node) => referenceNodeId(node.kind, node.name))).toEqual([
        'nodes/a',
        'knowledges/doc',
        'nodes/missing',
      ])
      expect(filtered.edges).toEqual([{ from: 'nodes/a', to: 'nodes/missing' }])
      // 被隐藏节点不再出现，且没有边仍引用它。
      const ids = new Set(filtered.nodes.map((node) => referenceNodeId(node.kind, node.name)))
      expect(ids.has('skills/base')).toBe(false)
      expect(filtered.edges.some((edge) => edge.from === 'skills/base' || edge.to === 'skills/base')).toBe(false)
    })

    it('hides missing targets together with their edges when showMissing is off', () => {
      const filtered = filterReferenceGraph(graph, REFERENCE_FILTER_KIND_ORDER, false)
      expect(filtered.nodes.some((node) => node.missing)).toBe(false)
      expect(filtered.edges.some((edge) => edge.to === 'nodes/missing' || edge.from === 'nodes/missing')).toBe(false)
    })

    it('returns an empty graph when no kind is visible', () => {
      expect(filterReferenceGraph(graph, [], true)).toEqual({ nodes: [], edges: [] })
      expect(filterReferenceGraph(graph, new Set(), true)).toEqual({ nodes: [], edges: [] })
    })

    it('lists the six filter kinds in the PRD order', () => {
      expect(REFERENCE_FILTER_KIND_ORDER).toEqual([
        'nodes',
        'resources',
        'agents',
        'skills',
        'workflows',
        'knowledges',
      ])
    })
  })
})
