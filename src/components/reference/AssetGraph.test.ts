import { describe, expect, it, vi } from 'vitest'

// force-graph 在模块加载期即访问 window；单测只覆盖点击纯逻辑，这里用空组件替换画布。
vi.mock('react-force-graph-2d', () => ({ default: () => null }))

import { emitAssetNodeClick, resolveAssetClickTarget } from './AssetGraph'

describe('AssetGraph 节点点击', () => {
  it('missing 节点点击不调用 onAssetClick，只触发缺失提示', () => {
    const onAssetClick = vi.fn()
    const onMissing = vi.fn()

    const target = emitAssetNodeClick(
      { id: 'skills/not-exist', missing: true },
      onAssetClick,
      onMissing,
    )

    expect(target).toBeNull()
    expect(onAssetClick).not.toHaveBeenCalled()
    expect(onMissing).toHaveBeenCalledTimes(1)
  })

  it('正常节点点击按 {kind,name} 调用 onAssetClick', () => {
    const onAssetClick = vi.fn()
    const onMissing = vi.fn()

    emitAssetNodeClick({ id: 'skills/base', missing: false }, onAssetClick, onMissing)

    expect(onAssetClick).toHaveBeenCalledTimes(1)
    expect(onAssetClick).toHaveBeenCalledWith({ kind: 'skills', name: 'base' })
    expect(onMissing).not.toHaveBeenCalled()
  })

  it('未标记 missing 的节点按 kind/name 解析，name 保留后续斜杠', () => {
    expect(resolveAssetClickTarget({ id: 'knowledges/domain/topic' })).toEqual({
      kind: 'knowledges',
      name: 'domain/topic',
    })
  })

  it('不含 kind/name 分隔符的节点不可跳转', () => {
    const onAssetClick = vi.fn()
    const onMissing = vi.fn()

    expect(emitAssetNodeClick({ id: 'no-separator' }, onAssetClick, onMissing)).toBeNull()
    expect(resolveAssetClickTarget({ id: 'no-separator' })).toBeNull()
    expect(onAssetClick).not.toHaveBeenCalled()
    expect(onMissing).not.toHaveBeenCalled()
  })
})
