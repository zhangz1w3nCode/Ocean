import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  openAssetDetail: vi.fn(),
}))

vi.mock('../../utils/assetNavigation', () => ({
  openAssetDetail: mocks.openAssetDetail,
}))

vi.mock('./AssetGraph', () => ({
  AssetGraphModal: () => null,
}))

import { AssetGraphView } from './AssetGraphView'

describe('AssetGraphView', () => {
  beforeEach(() => {
    mocks.openAssetDetail.mockClear()
  })

  it('把 onAssetClick 的 kind/name 原样映射到 openAssetDetail(kind, name)', () => {
    // 组件本身没有 hooks，直接调用即可拿到它渲染出的 AssetGraphModal 元素。
    const view = AssetGraphView({}) as any
    const modal = view.props.children as any

    expect(modal.props.embedded).toBe(true)
    modal.props.onAssetClick({ kind: 'skills', name: 'base' })

    expect(mocks.openAssetDetail).toHaveBeenCalledTimes(1)
    expect(mocks.openAssetDetail).toHaveBeenCalledWith('skills', 'base')
  })
})
