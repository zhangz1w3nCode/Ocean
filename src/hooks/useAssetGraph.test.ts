import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAssetGraphData, fetchAssetGraphSafely } from './useAssetGraph'
import type { ReferenceGraphData } from '../types'

const graph = (data: ReferenceGraphData): ReferenceGraphData => data

const degreeOf = (data: ReturnType<typeof buildAssetGraphData>, id: string) => {
  const node = data.nodes.find((item) => item.id === id)
  if (!node) throw new Error(`未找到节点 ${id}`)
  return { inDegree: node.inDegree, outDegree: node.outDegree }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('buildAssetGraphData', () => {
  it('节点 id 使用 kind/name，missing 目标保留并标记，出入度按边计算', () => {
    const data = buildAssetGraphData(graph({
      nodes: [
        { kind: 'nodes', name: 'alpha', path: 'nodes/alpha.md' },
        { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
        { kind: 'knowledges', name: 'ghost', path: 'knowledges/ghost.md', missing: true },
      ],
      edges: [
        { from: 'nodes/alpha', to: 'skills/base', relation: '使用' },
        { from: 'nodes/alpha', to: 'knowledges/ghost', relation: '引用' },
        { from: 'skills/base', to: 'nodes/alpha', relation: '被引用' },
      ],
    }))

    expect(data.nodes.map((node) => node.id)).toEqual([
      'nodes/alpha',
      'skills/base',
      'knowledges/ghost',
    ])
    expect(data.nodes.find((node) => node.id === 'knowledges/ghost')).toMatchObject({
      id: 'knowledges/ghost',
      name: 'ghost',
      missing: true,
      inDegree: 1,
      outDegree: 0,
    })
    expect(degreeOf(data, 'nodes/alpha')).toEqual({ inDegree: 1, outDegree: 2 })
    expect(degreeOf(data, 'skills/base')).toEqual({ inDegree: 1, outDegree: 1 })
    expect(data.links).toEqual([
      { source: 'nodes/alpha', target: 'skills/base', label: '使用' },
      { source: 'nodes/alpha', target: 'knowledges/ghost', label: '引用' },
      { source: 'skills/base', target: 'nodes/alpha', label: '被引用' },
    ])
  })

  it('自环被忽略，重复边按现有口径只保留第一条且只计一次出入度', () => {
    const data = buildAssetGraphData(graph({
      nodes: [
        { kind: 'nodes', name: 'alpha', path: 'nodes/alpha.md' },
        { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
      ],
      edges: [
        { from: 'nodes/alpha', to: 'nodes/alpha', relation: '自引用' },
        { from: 'nodes/alpha', to: 'skills/base', relation: '第一条' },
        { from: 'nodes/alpha', to: 'skills/base', relation: '第二条' },
      ],
    }))

    expect(data.links).toEqual([
      { source: 'nodes/alpha', target: 'skills/base', label: '第一条' },
    ])
    expect(degreeOf(data, 'nodes/alpha')).toEqual({ inDegree: 0, outDegree: 1 })
    expect(degreeOf(data, 'skills/base')).toEqual({ inDegree: 1, outDegree: 0 })
  })

  it('空图返回空 nodes/links', () => {
    expect(buildAssetGraphData({ nodes: [], edges: [] })).toEqual({ nodes: [], links: [] })
  })

  it('只有边没有节点时返回空图，不制造悬空链接', () => {
    const data = buildAssetGraphData(graph({
      nodes: [],
      edges: [{ from: 'nodes/alpha', to: 'skills/base', relation: '使用' }],
    }))
    expect(data).toEqual({ nodes: [], links: [] })
  })

  it('端点不在 nodes 里的边被忽略，其余节点仍保留', () => {
    const data = buildAssetGraphData(graph({
      nodes: [{ kind: 'nodes', name: 'alpha', path: 'nodes/alpha.md' }],
      edges: [{ from: 'nodes/alpha', to: 'skills/unknown', relation: '使用' }],
    }))
    expect(data.nodes.map((node) => node.id)).toEqual(['nodes/alpha'])
    expect(data.links).toEqual([])
    expect(degreeOf(data, 'nodes/alpha')).toEqual({ inDegree: 0, outDegree: 0 })
  })
})

describe('fetchAssetGraphSafely', () => {
  it('IPC 失败时返回空图且不抛出未处理异常', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(fetchAssetGraphSafely(async () => {
      throw new Error('ipc down')
    })).resolves.toEqual({ nodes: [], edges: [] })

    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(String(consoleError.mock.calls[0][0])).toContain('加载资产图谱失败')
  })

  it('IPC 成功时原样返回引用图', async () => {
    const payload = graph({
      nodes: [{ kind: 'nodes', name: 'alpha', path: 'nodes/alpha.md' }],
      edges: [],
    })
    await expect(fetchAssetGraphSafely(async () => payload)).resolves.toBe(payload)
  })
})
