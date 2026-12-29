import { useEffect, useRef, type RefObject } from 'react'

/**
 * 滚动到接近底部时触发追加页。
 * - root 用页面自己的滚动容器（`.overflow-y-auto`），不是 window；
 * - sentinel 通常就是底部的“已加载 x / y”那一行；
 * - 只在 enabled（还有下一页且不在加载中）时建立 observer。
 */
export function useInfiniteScroll(params: {
  rootRef: RefObject<HTMLElement | null>
  sentinelRef: RefObject<HTMLElement | null>
  enabled: boolean
  onLoadMore: () => void
}): void {
  const { rootRef, sentinelRef, enabled, onLoadMore } = params
  const callbackRef = useRef(onLoadMore)
  callbackRef.current = onLoadMore

  useEffect(() => {
    if (!enabled) return
    const root = rootRef.current
    const sentinel = sentinelRef.current
    if (!root || !sentinel) return
    if (typeof IntersectionObserver === 'undefined') return
    let lastFiredAt = 0
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        const now = Date.now()
        if (now - lastFiredAt < 200) return
        lastFiredAt = now
        callbackRef.current()
      },
      { root, rootMargin: '240px 0px', threshold: 0 },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [rootRef, sentinelRef, enabled])
}
