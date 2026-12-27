import { beforeEach, describe, expect, it } from 'vitest'
import { useReferenceGraphFilterStore } from './referenceGraphFilterStore'

describe('referenceGraphFilterStore center', () => {
  beforeEach(() => {
    useReferenceGraphFilterStore.setState({ center: null })
  })

  it('defaults to the global view', () => {
    expect(useReferenceGraphFilterStore.getState().center).toBeNull()
  })

  it('stores the selected center asset', () => {
    useReferenceGraphFilterStore.getState().setCenter({ kind: 'knowledges', name: '客户画像规范' })
    expect(useReferenceGraphFilterStore.getState().center).toEqual({ kind: 'knowledges', name: '客户画像规范' })
  })

  it('clears the center back to the global view', () => {
    useReferenceGraphFilterStore.getState().setCenter({ kind: 'nodes', name: '客户资料清洗' })
    useReferenceGraphFilterStore.getState().clearCenter()
    expect(useReferenceGraphFilterStore.getState().center).toBeNull()
  })

  it('resetFilter restores kinds, missing targets and the global center together', () => {
    const store = useReferenceGraphFilterStore.getState()
    store.setCenter({ kind: 'agents', name: '客户成功助手' })
    store.clearKinds()
    store.setShowMissing(false)
    useReferenceGraphFilterStore.getState().resetFilter()

    const state = useReferenceGraphFilterStore.getState()
    expect(state.center).toBeNull()
    expect(state.showMissing).toBe(true)
    expect(state.visibleKinds).toEqual(['nodes', 'resources', 'agents', 'skills', 'workflows', 'knowledges'])
  })
})
