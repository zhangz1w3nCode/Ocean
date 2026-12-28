import { useEffect, useRef, useState } from 'react'
import {
  ASSET_SEARCH_DEBOUNCE_MS,
  searchAssetsFromIndex,
  type AssetDataSource,
  type IndexAssetKind,
} from '../services/assetIndexData'

/**
 * 六页共用的搜索 Hook：
 * - 索引模式：输入防抖 175ms 后调用 assets-search（≥3 字符 trigram、1–2 字符 LIKE 回退在主进程完成）；
 * - loader 模式：保持原页面同步 filter 语义（立即过滤，不防抖）。
 */
export function useAssetSearch<T>(params: {
  kind: IndexAssetKind
  items: T[]
  query: string
  dataSource: AssetDataSource
  localFilter: (item: T) => boolean
}): { results: T[]; searching: boolean } {
  const { kind, items, query, dataSource, localFilter } = params
  const [debouncedQuery, setDebouncedQuery] = useState(query)
  const [indexResults, setIndexResults] = useState<T[] | null>(null)
  const [indexFailed, setIndexFailed] = useState(false)
  const [searching, setSearching] = useState(false)
  const requestRef = useRef(0)

  useEffect(() => {
    if (query === debouncedQuery) return
    const timer = setTimeout(() => setDebouncedQuery(query), ASSET_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query, debouncedQuery])

  useEffect(() => {
    // 切换 kind 时丢弃上一类的结果
    setIndexResults(null)
    setIndexFailed(false)
  }, [kind])

  useEffect(() => {
    if (dataSource !== 'index' || !debouncedQuery) {
      // 只有清空搜索/退出索引模式才回到完整列表；查询切换期间保留上一批结果，
      // 否则每次输入都会短暂重渲染 1200 张卡片（视觉闪烁 + 搜索耗时假性偏高）。
      setIndexResults(null)
      setSearching(false)
      return
    }
    const requestId = ++requestRef.current
    setSearching(true)
    let cancelled = false
    searchAssetsFromIndex<T>(kind, debouncedQuery)
      .then((results) => {
        if (cancelled || requestId !== requestRef.current) return
        if (results === null) {
          setIndexFailed(true)
          setIndexResults(null)
        } else {
          setIndexResults(results)
        }
        setSearching(false)
      })
      .catch(() => {
        if (cancelled || requestId !== requestRef.current) return
        setIndexFailed(true)
        setIndexResults(null)
        setSearching(false)
      })
    return () => {
      cancelled = true
    }
  }, [dataSource, debouncedQuery, kind])

  if (dataSource === 'index' && !indexFailed) {
    if (!debouncedQuery) return { results: items, searching: false }
    return { results: indexResults ?? items, searching }
  }

  const lowered = query.toLowerCase()
  return {
    results: items.filter((item) => localFilter(item) || lowered === ''),
    searching: false,
  }
}
