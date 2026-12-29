import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ASSET_SEARCH_DEBOUNCE_MS,
  appendUniqueAssets,
  searchAssetsPageFromIndex,
  type AssetDataSource,
  type IndexAssetKind,
} from '../services/assetIndexData'

/**
 * 六页共用的搜索 Hook（索引模式按 keyset 分页）：
 * - 索引模式：输入防抖 80ms 后调用 assets-search 第一页（60 条，≥3 字符 trigram、1–2 字符 LIKE
 *   回退在主进程完成）；滚动到底时 loadMore 追加下一页。
 * - 索引不可用/关闭：保持原页面同步 filter 语义（立即过滤，不防抖、不分页）。
 */

export interface AssetListPaging {
  total: number
  hasMore: boolean
  loadMore: () => Promise<void>
  loadingMore: boolean
}

export interface UseAssetSearchResult<T> {
  results: T[]
  /** 当前是否处于“索引分页”模式（用于决定是否显示“已加载 x / y”与滚动加载） */
  paged: boolean
  searching: boolean
  total: number
  hasMore: boolean
  loadingMore: boolean
  loadMore: () => Promise<void>
}

interface SearchView<T> {
  query: string | null
  items: T[]
  nextCursor: string | null
  total: number
}

const emptyView = <T,>(): SearchView<T> => ({ query: null, items: [], nextCursor: null, total: 0 })
const noopLoadMore = async (): Promise<void> => {}

export function useAssetSearch<T>(params: {
  kind: IndexAssetKind
  items: T[]
  query: string
  dataSource: AssetDataSource
  localFilter: (item: T) => boolean
  listPaging: AssetListPaging
}): UseAssetSearchResult<T> {
  const { kind, items, query, dataSource, localFilter, listPaging } = params
  const [debouncedQuery, setDebouncedQuery] = useState(query)
  const [view, setView] = useState<SearchView<T>>(() => emptyView<T>())
  const [searching, setSearching] = useState(false)
  const [searchLoadingMore, setSearchLoadingMore] = useState(false)
  const [indexFailed, setIndexFailed] = useState(false)
  const requestRef = useRef(0)

  useEffect(() => {
    if (query === debouncedQuery) return
    const timer = setTimeout(() => setDebouncedQuery(query), ASSET_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query, debouncedQuery])

  useEffect(() => {
    // 切换 kind 时丢弃上一类的结果
    requestRef.current += 1
    setView(emptyView<T>())
    setIndexFailed(false)
    setSearching(false)
    setSearchLoadingMore(false)
  }, [kind])

  useEffect(() => {
    if (dataSource !== 'index' || !debouncedQuery) {
      // 只有清空搜索/退出索引模式才回到完整列表；查询切换期间保留上一批结果，
      // 否则每次输入都会短暂重渲染整页卡片（视觉闪烁）。
      requestRef.current += 1
      setView(emptyView<T>())
      setIndexFailed(false)
      setSearching(false)
      setSearchLoadingMore(false)
      return
    }
    const requestId = ++requestRef.current
    let cancelled = false
    setSearching(true)
    searchAssetsPageFromIndex<T>(kind, debouncedQuery)
      .then((page) => {
        if (cancelled || requestId !== requestRef.current) return
        if (!page) {
          setIndexFailed(true)
          setView(emptyView<T>())
        } else {
          setView({ query: debouncedQuery, items: page.items, nextCursor: page.nextCursor, total: page.total })
        }
        setSearching(false)
      })
      .catch(() => {
        if (cancelled || requestId !== requestRef.current) return
        setIndexFailed(true)
        setView(emptyView<T>())
        setSearching(false)
      })
    return () => {
      cancelled = true
    }
  }, [dataSource, debouncedQuery, kind])

  const loadMoreSearch = useCallback(async () => {
    if (dataSource !== 'index' || indexFailed || !debouncedQuery) return
    if (view.query !== debouncedQuery || !view.nextCursor || searching || searchLoadingMore) return
    const requestId = requestRef.current
    const cursor = view.nextCursor
    setSearchLoadingMore(true)
    try {
      const page = await searchAssetsPageFromIndex<T>(kind, debouncedQuery, { cursor })
      if (requestId !== requestRef.current) return
      if (!page) {
        setIndexFailed(true)
        return
      }
      setView((prev) => (prev.query === debouncedQuery
        ? {
            query: prev.query,
            items: appendUniqueAssets(prev.items, page.items),
            nextCursor: page.nextCursor,
            total: page.total,
          }
        : prev))
    } catch {
      if (requestId === requestRef.current) setIndexFailed(true)
    } finally {
      if (requestId === requestRef.current) setSearchLoadingMore(false)
    }
  }, [dataSource, debouncedQuery, indexFailed, kind, searchLoadingMore, searching, view.nextCursor, view.query])

  const indexActive = dataSource === 'index' && !indexFailed
  if (indexActive) {
    if (!debouncedQuery) {
      return {
        results: items,
        paged: true,
        searching: false,
        total: listPaging.total,
        hasMore: listPaging.hasMore,
        loadingMore: listPaging.loadingMore,
        loadMore: listPaging.loadMore,
      }
    }
    const current = view.query === debouncedQuery
    // 查询切换期间保留上一批结果，只有“从未出过结果”的首次搜索才用完整列表占位，
    // 避免每次输入短暂重渲染整页卡片。
    const results = current ? view.items : (view.items.length > 0 ? view.items : (searching ? items : []))
    return {
      results,
      paged: true,
      searching,
      total: current ? view.total : (view.items.length > 0 ? view.total : (searching ? listPaging.total : 0)),
      hasMore: current && !!view.nextCursor,
      loadingMore: searchLoadingMore,
      loadMore: loadMoreSearch,
    }
  }

  const lowered = query.toLowerCase()
  const filtered = items.filter((item) => localFilter(item) || lowered === '')
  return {
    results: filtered,
    paged: false,
    searching: false,
    total: filtered.length,
    hasMore: false,
    loadingMore: false,
    loadMore: noopLoadMore,
  }
}
