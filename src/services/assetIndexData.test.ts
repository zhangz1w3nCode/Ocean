import { afterEach, describe, expect, it } from 'vitest'
import {
  ASSET_LIST_PAGE_MAX,
  ASSET_LIST_PAGE_SIZE,
  ASSET_SEARCH_DEBOUNCE_MS,
  appendUniqueAssets,
  loadAssetsPageWithIndex,
  searchAssetsPageFromIndex,
} from './assetIndexData'

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window
})

const setApi = (api: unknown) => {
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
}

describe('assetIndexData 分页与回落语义', () => {
  it('默认页 60、最大 200、搜索防抖 80ms', () => {
    expect(ASSET_LIST_PAGE_SIZE).toBe(60)
    expect(ASSET_LIST_PAGE_MAX).toBe(200)
    expect(ASSET_SEARCH_DEBOUNCE_MS).toBeGreaterThanOrEqual(60)
    expect(ASSET_SEARCH_DEBOUNCE_MS).toBeLessThanOrEqual(120)
  })

  it('索引不可用（网页端/无 API）→ 首页回落 loader，total=条数', async () => {
    ;(globalThis as unknown as { window: unknown }).window = {}
    const result = await loadAssetsPageWithIndex('agents', async () => [{ id: 'loader' }])
    expect(result).toEqual({ items: [{ id: 'loader' }], source: 'loader', nextCursor: null, total: 1 })
    expect(await searchAssetsPageFromIndex('agents', 'abc')).toBeNull()
  })

  it('source=unavailable / IPC 抛错 → 首页回落 loader', async () => {
    setApi({
      assetsListByKind: async () => ({ success: true, source: 'unavailable', items: [], nextCursor: null, total: 0 }),
    })
    const first = await loadAssetsPageWithIndex('nodes', async () => [{ id: 'fallback' }])
    expect(first.source).toBe('loader')
    expect(first.items).toEqual([{ id: 'fallback' }])

    setApi({
      assetsListByKind: async () => {
        throw new Error('ipc failed')
      },
    })
    const second = await loadAssetsPageWithIndex('nodes', async () => [{ id: 'fallback-2' }])
    expect(second.source).toBe('loader')
  })

  it('后续页索引不可用 → 返回空页，调用方停止追加', async () => {
    setApi({
      assetsListByKind: async () => ({ success: true, source: 'unavailable', items: [] }),
    })
    const page = await loadAssetsPageWithIndex('nodes', async () => [{ id: 'fallback' }], { cursor: 'abc' })
    expect(page).toEqual({ items: [], source: 'loader', nextCursor: null, total: -1 })
  })

  it('source=index → 透传 items/nextCursor/total，并把 cursor+limit 传给 IPC', async () => {
    const calls: any[] = []
    setApi({
      assetsListByKind: async (_kind: string, options: any) => {
        calls.push(options)
        return { success: true, source: 'index', items: [{ id: 'a' }], nextCursor: 'next-1', total: 1200 }
      },
      assetsSearch: async (_kind: string, _query: string, options: any) => {
        calls.push(options)
        return { success: true, source: 'index', items: [{ id: 'hit' }], nextCursor: 'next-s', total: 5 }
      },
    })
    const list = await loadAssetsPageWithIndex('skills', async () => [], { cursor: null, limit: 30 })
    expect(list).toEqual({ items: [{ id: 'a' }], source: 'index', nextCursor: 'next-1', total: 1200 })
    expect(calls[0]).toEqual({ cursor: null, limit: 30 })

    const search = await searchAssetsPageFromIndex('skills', 'abc', { cursor: 'c1', limit: 500 })
    expect(search).toEqual({ items: [{ id: 'hit' }], source: 'index', nextCursor: 'next-s', total: 5 })
    expect(calls[1]).toEqual({ cursor: 'c1', limit: 200 })
  })

  it('appendUniqueAssets 按 filepath/name 去重', () => {
    const a = { name: 'k1', filepath: 'cat/k1' }
    const b = { name: 'k1', filepath: 'cat/k1' }
    const c = { name: 'k2', filepath: 'cat/k2' }
    expect(appendUniqueAssets([a], [b, c])).toEqual([a, c])
  })
})
