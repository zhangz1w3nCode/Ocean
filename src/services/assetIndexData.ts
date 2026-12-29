/**
 * 六类资产列表/搜索的索引取数封装（keyset 分页）。
 *
 * 约定：
 * - 索引可用（开关开、schema 匹配、状态 ready）→ IPC 返回一页对象 + nextCursor + total；
 * - 关闭 / 构建中 / 网页端 / 任何异常 → 首页回落既有 loader（loader 一次给全量，
 *   total = items.length、nextCursor = null，行为与改造前一致）；后续页若索引中途不可用则停止追加。
 */

export type IndexAssetKind = 'agents' | 'nodes' | 'resources' | 'skills' | 'knowledges' | 'workflows'

export type AssetDataSource = 'index' | 'loader'

/** 搜索输入防抖：PR2 实测 175ms 里约 175ms 都是防抖下限，这里压到 80ms。 */
export const ASSET_SEARCH_DEBOUNCE_MS = 80

/** 首页与追加页大小；最大 200 与主进程约束保持一致。 */
export const ASSET_LIST_PAGE_SIZE = 60
export const ASSET_LIST_PAGE_MAX = 200

export interface IndexPageResponse<T> {
  success: boolean
  source?: 'index' | 'unavailable'
  reason?: string
  items?: T[]
  nextCursor?: string | null
  total?: number
  error?: string
}

export interface AssetPage<T> {
  items: T[]
  source: AssetDataSource
  nextCursor: string | null
  total: number
}

export interface AssetPageRequest {
  cursor?: string | null
  limit?: number
}

type IndexApi = {
  assetsListByKind?: (kind: IndexAssetKind, options?: AssetPageRequest) => Promise<IndexPageResponse<unknown>>
  assetsSearch?: (kind: IndexAssetKind, query: string, options?: AssetPageRequest) => Promise<IndexPageResponse<unknown>>
}

const indexApi = (): IndexApi | null => {
  if (typeof window === 'undefined' || !window.electronAPI) return null
  return (window.electronAPI as unknown as IndexApi) ?? null
}

const normalizeLimit = (limit?: number): number => {
  if (limit === undefined || !Number.isFinite(Number(limit))) return ASSET_LIST_PAGE_SIZE
  return Math.min(Math.max(Math.floor(Number(limit)), 1), ASSET_LIST_PAGE_MAX)
}

const isIndexPage = (response: IndexPageResponse<unknown> | undefined): boolean =>
  !!response && response.success === true && response.source === 'index' && Array.isArray(response.items)

const toPage = <T>(response: IndexPageResponse<unknown>): AssetPage<T> => ({
  items: (response.items ?? []) as T[],
  source: 'index',
  nextCursor: typeof response.nextCursor === 'string' && response.nextCursor ? response.nextCursor : null,
  total: Number.isFinite(Number(response.total)) ? Number(response.total) : (response.items?.length ?? 0),
})

/** 首页取数：索引成功用索引第一页，否则回落旧 loader（全量、不分页）。 */
export async function loadAssetsPageWithIndex<T>(
  kind: IndexAssetKind,
  fallback: () => Promise<T[]>,
  request: AssetPageRequest = {},
): Promise<AssetPage<T>> {
  const api = indexApi()
  if (api && typeof api.assetsListByKind === 'function') {
    try {
      const response = await api.assetsListByKind(kind, {
        cursor: request.cursor ?? null,
        limit: normalizeLimit(request.limit),
      })
      if (isIndexPage(response)) return toPage<T>(response)
    } catch {
      // 索引 IPC 失败：按不可用处理
    }
  }
  // 只有第一页可以回落 loader；后续页索引不可用时返回空页（source=loader），调用方据此停止追加。
  if (request.cursor) {
    return { items: [], source: 'loader', nextCursor: null, total: -1 }
  }
  const items = await fallback()
  return { items, source: 'loader', nextCursor: null, total: items.length }
}

/** 搜索取数：返回 null 表示索引不可用（调用方退回本地过滤）。 */
export async function searchAssetsPageFromIndex<T>(
  kind: IndexAssetKind,
  query: string,
  request: AssetPageRequest = {},
): Promise<AssetPage<T> | null> {
  const api = indexApi()
  if (!api || typeof api.assetsSearch !== 'function') return null
  try {
    const response = await api.assetsSearch(kind, query, {
      cursor: request.cursor ?? null,
      limit: normalizeLimit(request.limit),
    })
    if (isIndexPage(response)) return toPage<T>(response)
  } catch {
    // 索引查询异常：按不可用处理
  }
  return null
}

/** 分页追加时的稳定身份：不使用每次查询都会重新生成的随机 id。 */
export const assetIdentity = (item: unknown): string => {
  if (item && typeof item === 'object') {
    const record = item as Record<string, unknown>
    if (typeof record.filepath === 'string' && record.filepath) return `f:${record.filepath}`
    if (typeof record.name === 'string' && record.name) return `n:${record.name}`
    if (record.id !== undefined) return `i:${String(record.id)}`
  }
  try {
    return `j:${JSON.stringify(item)}`
  } catch {
    return `s:${String(item)}`
  }
}

/** 追加页合并：防御性去重（滚动 observer 重复触发 / 重建竞态都不会产生重复卡片）。 */
export const appendUniqueAssets = <T,>(prev: T[], next: T[]): T[] => {
  if (next.length === 0) return prev
  const seen = new Set(prev.map(assetIdentity))
  const merged = [...prev]
  for (const item of next) {
    const key = assetIdentity(item)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(item)
  }
  return merged
}
