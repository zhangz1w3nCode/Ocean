import { useEffect } from 'react'
import type { AssetKind } from '../types'
import { useAppStore } from '../stores/appStore'

/**
 * 页面挂载后消费跨页面详情请求。只在 store 已完成加载时匹配，
 * 避免页面首次渲染的空数组把请求提前吞掉。
 */
export function useRequestedAssetDetail<T extends { name: string }>(
  kind: AssetKind,
  isLoaded: boolean,
  assets: T[],
  open: (asset: T) => void,
  keyOf: (asset: T) => string = (asset) => asset.name,
  paging?: { hasMore: boolean; loadMore: () => Promise<void> },
): void {
  const request = useAppStore((state) => state.assetDetailRequest)
  const consume = useAppStore((state) => state.consumeAssetDetailRequest)

  useEffect(() => {
    if (!isLoaded || !request || request.kind !== kind) return
    const asset = assets.find((item) => keyOf(item) === request.name)
    if (asset) {
      open(asset)
      consume(request.id)
      return
    }
    // 索引分页模式：目标不在已加载页内时继续追加，直到找到或没有下一页。
    // loader 模式（paging 缺省）保持原行为：找不到立即消费请求。
    if (paging?.hasMore) {
      void paging.loadMore()
      return
    }
    consume(request.id)
  }, [assets, consume, isLoaded, keyOf, kind, open, paging?.hasMore, paging?.loadMore, request])
}
