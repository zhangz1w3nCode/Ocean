import { afterEach, describe, expect, it } from 'vitest'
import {
  ASSET_SEARCH_DEBOUNCE_MS,
  loadAssetsWithIndex,
  searchAssetsFromIndex,
} from './assetIndexData'

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window
})

const setApi = (api: unknown) => {
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
}

describe('assetIndexData 回落语义', () => {
  it('防抖值在需求区间 150–200ms', () => {
    expect(ASSET_SEARCH_DEBOUNCE_MS).toBeGreaterThanOrEqual(150)
    expect(ASSET_SEARCH_DEBOUNCE_MS).toBeLessThanOrEqual(200)
  })

  it('索引不可用（网页端/无 API）→ 列表回落 loader', async () => {
    ;(globalThis as unknown as { window: unknown }).window = {}
    const result = await loadAssetsWithIndex('agents', async () => [{ id: 'loader' }])
    expect(result).toEqual({ items: [{ id: 'loader' }], source: 'loader' })
    expect(await searchAssetsFromIndex('agents', 'abc')).toBeNull()
  })

  it('source=unavailable / IPC 抛错 → 回落 loader', async () => {
    setApi({
      assetsListByKind: async () => ({ success: true, source: 'unavailable', items: [] }),
    })
    const first = await loadAssetsWithIndex('nodes', async () => [{ id: 'fallback' }])
    expect(first.source).toBe('loader')
    expect(first.items).toEqual([{ id: 'fallback' }])

    setApi({
      assetsListByKind: async () => {
        throw new Error('ipc failed')
      },
    })
    const second = await loadAssetsWithIndex('nodes', async () => [{ id: 'fallback-2' }])
    expect(second.source).toBe('loader')
  })

  it('source=index → 直接返回索引对象数组', async () => {
    setApi({
      assetsListByKind: async () => ({ success: true, source: 'index', items: [{ id: 'index' }] }),
      assetsSearch: async () => ({ success: true, source: 'index', items: [{ id: 'hit' }] }),
    })
    const list = await loadAssetsWithIndex('skills', async () => [])
    expect(list).toEqual({ items: [{ id: 'index' }], source: 'index' })
    expect(await searchAssetsFromIndex('skills', 'abc')).toEqual([{ id: 'hit' }])
  })
})
