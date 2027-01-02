// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n, { initI18n } from '../../i18n'

// 图谱数据由 hook 提供；这里只要稳定的节点/关系数用于断言统计文案。
const mocks = vi.hoisted(() => ({
  graph: {
    nodes: [
      { id: 'skills/base', name: 'base', inDegree: 0, outDegree: 1 },
      { id: 'agents/reviewer', name: 'reviewer', inDegree: 1, outDegree: 0 },
    ] as Array<Record<string, unknown>>,
    links: [
      { source: 'skills/base', target: 'agents/reviewer', label: 'reference' },
    ] as Array<Record<string, unknown>>,
  },
}))

vi.mock('../../hooks/useAssetGraph', () => ({
  useAssetGraph: () => ({
    graphData: mocks.graph,
    hasGraph: mocks.graph.nodes.length > 0,
  }),
}))

// force-graph 在模块加载期访问 canvas/window，测试只关心 DOM 文案。
vi.mock('react-force-graph-2d', () => ({ default: () => null }))

import { AssetGraphModal } from './AssetGraph'

// React 19 的 act 需要显式声明测试环境；这里直接挂载真实组件，不引入 testing-library。
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub

const CHINESE = /[\u4e00-\u9fff]/

let container: HTMLDivElement
let root: Root

const renderModal = async (embedded = false) => {
  await act(async () => {
    root.render(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(AssetGraphModal, { isOpen: true, embedded, onClose: () => {} }),
      ),
    )
  })
}

const click = async (node: Element) => {
  await act(async () => {
    node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

beforeEach(async () => {
  await act(async () => {
    await initI18n('en-US')
  })
  mocks.graph.nodes = [
    { id: 'skills/base', name: 'base', inDegree: 0, outDegree: 1 },
    { id: 'agents/reviewer', name: 'reviewer', inDegree: 1, outDegree: 0 },
  ]
  mocks.graph.links = [
    { source: 'skills/base', target: 'agents/reviewer', label: 'reference' },
  ]
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  // 语言实例在测试文件间共享，回落中文避免影响其它用例。
  await initI18n('zh-CN')
})

describe('AssetGraph 英文 locale', () => {
  it('头部、统计与设置面板全部渲染英文，不出现中文', async () => {
    await renderModal()

    expect(container.textContent).toContain('Assets graph')
    expect(container.textContent).toContain('2 assets · 1 relations')

    const settingsButton = container.querySelector('button[title="Settings"]')
    expect(settingsButton).not.toBeNull()
    await click(settingsButton!)

    for (const text of [
      'Graph settings',
      'Node size',
      'Link length',
      'Link width',
      'Label size',
      'Relation label size',
      'Show relation labels',
      'Center force',
      'Link strength',
      'Node repulsion',
      'Reset to default',
    ]) {
      expect(container.textContent, text).toContain(text)
    }
    expect(container.textContent).not.toMatch(CHINESE)
  })

  it('空图谱提示为英文', async () => {
    mocks.graph.nodes = []
    mocks.graph.links = []
    await renderModal()

    expect(container.textContent).toContain('No asset data')
    expect(container.textContent).toContain('Create an asset to view the graph')
    expect(container.textContent).not.toMatch(CHINESE)
  })

  it('英文 key 覆盖缺失目标提示且不含中文', async () => {
    for (const key of [
      'graph.title',
      'graph.stats',
      'graph.graphSettings',
      'graph.settingsButton',
      'graph.emptyTitle',
      'graph.emptyHint',
      'graph.targetAssetNotFound',
      'graph.nodeSize',
      'graph.linkLength',
      'graph.linkWidth',
      'graph.labelSize',
      'graph.relationLabelSize',
      'graph.showRelationLabel',
      'graph.centerForce',
      'graph.linkStrength',
      'graph.chargeStrength',
      'graph.reset',
    ]) {
      const text = i18n.t(`reference:${key}`, { nodes: 2, links: 1 })
      expect(text, key).not.toBe(`reference:${key}`)
      expect(text, key).not.toMatch(CHINESE)
    }
    expect(i18n.t('reference:graph.targetAssetNotFound')).toBe('Target asset not found')
  })
})

describe('AssetGraph 中文 locale', () => {
  it('保持原有中文文案', async () => {
    await act(async () => {
      await initI18n('zh-CN')
    })
    await renderModal()

    expect(container.textContent).toContain('资产图谱')
    expect(container.textContent).toContain('2 个资产, 1 条关系')

    const settingsButton = container.querySelector('button[title="设置"]')
    expect(settingsButton).not.toBeNull()
    await click(settingsButton!)

    for (const text of [
      '图谱设置',
      '节点大小',
      '连线长度',
      '连线粗细',
      '标签大小',
      '关系标签大小',
      '展示关系标签',
      '向心力',
      '连线吸引力',
      '节点互斥力',
      '重置为默认',
    ]) {
      expect(container.textContent, text).toContain(text)
    }
    expect(i18n.t('reference:graph.targetAssetNotFound')).toBe('目标资产不存在')
  })
})
