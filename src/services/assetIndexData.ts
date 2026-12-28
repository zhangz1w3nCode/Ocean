/**
 * 六类资产列表/搜索的索引取数封装。
 *
 * 约定：
 * - 索引可用（开关开、schema 匹配、状态 ready）→ IPC 返回 source='index' 的完整对象数组；
 * - 关闭 / 构建中 / 网页端 / 任何异常 → 返回 unavailable，调用方回落既有 loader。
 * 这样页面组件与卡片形状完全不变，只有数据来源切换。
 */

export type IndexAssetKind = 'agents' | 'nodes' | 'resources' | 'skills' | 'knowledges' | 'workflows'

export type AssetDataSource = 'index' | 'loader'

export const ASSET_SEARCH_DEBOUNCE_MS = 175

export interface IndexItemsResponse<T> {
  success: boolean
  source?: 'index' | 'unavailable'
  reason?: string
  items?: T[]
  error?: string
}

type IndexApi = {
  assetsListByKind?: (kind: IndexAssetKind) => Promise<IndexItemsResponse<unknown>>
  assetsSearch?: (kind: IndexAssetKind, query: string) => Promise<IndexItemsResponse<unknown>>
}

const indexApi = (): IndexApi | null => {
  if (typeof window === 'undefined' || !window.electronAPI) return null
  return (window.electronAPI as unknown as IndexApi) ?? null
}

/** 列表取数：索引成功用索引，其余情况一律回落旧 loader。 */
export async function loadAssetsWithIndex<T>(
  kind: IndexAssetKind,
  fallback: () => Promise<T[]>,
): Promise<{ items: T[]; source: AssetDataSource }> {
  const api = indexApi()
  if (api && typeof api.assetsListByKind === 'function') {
    try {
      const response = await api.assetsListByKind(kind)
      if (response?.success && response.source === 'index' && Array.isArray(response.items)) {
        return { items: response.items as T[], source: 'index' }
      }
    } catch {
      // 索引 IPC 失败：按不可用处理，回落 loader
    }
  }
  return { items: await fallback(), source: 'loader' }
}

/** 搜索取数：返回 null 表示索引不可用（调用方退回本地过滤）。 */
export async function searchAssetsFromIndex<T>(
  kind: IndexAssetKind,
  query: string,
): Promise<T[] | null> {
  const api = indexApi()
  if (!api || typeof api.assetsSearch !== 'function') return null
  try {
    const response = await api.assetsSearch(kind, query)
    if (response?.success && response.source === 'index' && Array.isArray(response.items)) {
      return response.items as T[]
    }
  } catch {
    // 索引查询异常：按不可用处理
  }
  return null
}
