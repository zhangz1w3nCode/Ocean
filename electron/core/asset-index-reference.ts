import * as fs from 'node:fs'
import * as path from 'node:path'
import { type AssetKind, isAssetKind } from './review-paths'
import { referenceAssetPath } from './reference'
import { type Database, loadSqlite } from './sqlite-adapter'
import {
  ASSET_INDEX_SCHEMA_VERSION,
  type AssetIndexQueryMeta,
  readAssetIndexQueryMeta,
  resolveAssetIndexDbPath,
} from './asset-index'

/**
 * 引用/图谱/影响面/domain 的索引查询层。
 *
 * 与 asset-index-query.ts（列表/搜索）同一原则：只读 index.sqlite，不逐文件读盘、不跑 git。
 * 索引来自某个 git commit（构建时的快照），未提交的工作树改动不会反映在这里；
 * 只有当索引不可用、被关闭或读取失败、调用方回落到 scanAssets + buildReferenceGraph 时，
 * 才会读到工作树当前内容。
 *
 * 形状与 electron/core/reference-graph.ts 的既有函数完全对齐，便于对拍：
 * - neighbors ↔ referenceNeighbors（含 relation，空串省略）
 * - graph ↔ buildReferenceGraph / subgraphAround（含 missing 悬空节点）
 * - impact ↔ impact（反向 BFS 传递闭包，逐行带 depth）
 */

export type ReferenceGraphDirection = 'in' | 'out'

export interface IndexReferenceNode {
  kind: AssetKind
  name: string
  path: string
  missing?: true
  relation?: string
  depth?: number
}

export interface IndexReferenceEdge {
  from: string
  to: string
  relation?: string
}

export interface IndexReferenceGraph {
  nodes: IndexReferenceNode[]
  edges: IndexReferenceEdge[]
}

export interface IndexGraphOptions {
  center?: { kind: AssetKind; name: string }
  depth?: number
}

export interface AssetIndexDomainInfo {
  domain: string
  count: number
}

const openReadOnly = (dbPath: string): Database =>
  new (loadSqlite().DatabaseSync)(dbPath, { readOnly: true })

/** `<kind>/<name>` 稳定标识拆回 kind + name；name 允许含 `/`（知识 domain 子目录）。 */
const splitReferenceKey = (id: string): { kind: AssetKind; name: string } | null => {
  const slash = id.indexOf('/')
  if (slash <= 0 || slash === id.length - 1) return null
  const kind = id.slice(0, slash)
  if (!isAssetKind(kind)) return null
  return { kind, name: id.slice(slash + 1) }
}

const compareNode = (a: IndexReferenceNode, b: IndexReferenceNode): number =>
  a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)

/** 把 `<kind>/<name>` 还原成节点对象；assets 里没有即为悬空目标（missing: true）。 */
const resolveNode = (db: Database, id: string): IndexReferenceNode | null => {
  const parsed = splitReferenceKey(id)
  if (!parsed) return null
  const row = db
    .prepare('SELECT kind, name, path FROM assets WHERE kind = ? AND name = ? LIMIT 1')
    .get(parsed.kind, parsed.name) as { kind: string; name: string; path: string } | undefined
  if (row) return { kind: row.kind as AssetKind, name: row.name, path: row.path }
  return {
    kind: parsed.kind,
    name: parsed.name,
    path: referenceAssetPath({ type: parsed.kind, name: parsed.name }),
    missing: true,
  }
}

/** 一个 `<kind>/<name>` 是否作为节点存在：真实资产，或被任意边引用（悬空目标也算节点）。 */
export function hasIndexNode(dbPath: string, kind: AssetKind, name: string): boolean {
  if (!fs.existsSync(dbPath)) return false
  const db = openReadOnly(dbPath)
  try {
    const asset = db
      .prepare('SELECT 1 AS present FROM assets WHERE kind = ? AND name = ? LIMIT 1')
      .get(kind, name) as { present: number } | undefined
    if (asset) return true
    const key = `${kind}/${name}`
    const edge = db
      .prepare('SELECT 1 AS present FROM asset_edges WHERE from_id = ? OR to_id = ? LIMIT 1')
      .get(key, key) as { present: number } | undefined
    return !!edge
  } finally {
    db.close()
  }
}

/**
 * 直接邻居，与 referenceNeighbors 同形：
 * - in：谁直接指向当前资产（to_id = anchor）；
 * - out：当前资产直接指向谁（from_id = anchor）；
 * 同一邻居只保留一次，relation 只在非空时出现，按 kind/name 稳定排序。
 */
export function neighbors(
  dbPath: string,
  kind: AssetKind,
  name: string,
  direction: ReferenceGraphDirection,
): IndexReferenceNode[] {
  if (!fs.existsSync(dbPath)) return []
  const anchorKey = `${kind}/${name}`
  const db = openReadOnly(dbPath)
  try {
    const sql = direction === 'in'
      ? 'SELECT from_id AS neighbor, relation FROM asset_edges WHERE to_id = ? ORDER BY rowid'
      : 'SELECT to_id AS neighbor, relation FROM asset_edges WHERE from_id = ? ORDER BY rowid'
    const rows = db.prepare(sql).all(anchorKey) as Array<{ neighbor: string; relation: string }>
    const seen = new Set<string>()
    const out: IndexReferenceNode[] = []
    for (const row of rows) {
      if (seen.has(row.neighbor)) continue
      const node = resolveNode(db, row.neighbor)
      if (!node) continue
      seen.add(row.neighbor)
      if (row.relation) node.relation = row.relation
      out.push(node)
    }
    return out.sort(compareNode)
  } finally {
    db.close()
  }
}

const normalizeDepth = (depth: number | undefined, fallback: number): number =>
  Number.isInteger(depth) && (depth as number) > 0 ? (depth as number) : fallback

/**
 * 以 center 为中心取 depth 层内的无向子图（入边 + 出边），与 reference-graph.subgraphAround 一致：
 * 只保留两端都在子图内的边；中心不存在时返回空图。
 */
function subgraphAround(
  full: IndexReferenceGraph,
  center: { kind: AssetKind; name: string },
  depth: number | undefined,
): IndexReferenceGraph {
  const centerKey = `${center.kind}/${center.name}`
  if (!full.nodes.some((node) => `${node.kind}/${node.name}` === centerKey)) {
    return { nodes: [], edges: [] }
  }
  const adjacency = new Map<string, Set<string>>()
  const link = (from: string, to: string): void => {
    if (!adjacency.has(from)) adjacency.set(from, new Set())
    adjacency.get(from)!.add(to)
  }
  for (const edge of full.edges) {
    link(edge.from, edge.to)
    link(edge.to, edge.from)
  }
  const maxDepth = normalizeDepth(depth, 1)
  const visited = new Set<string>([centerKey])
  let frontier = [centerKey]
  for (let step = 0; step < maxDepth && frontier.length > 0; step += 1) {
    const next: string[] = []
    for (const key of frontier) {
      for (const neighbor of adjacency.get(key) || []) {
        if (visited.has(neighbor)) continue
        visited.add(neighbor)
        next.push(neighbor)
      }
    }
    frontier = next
  }
  return {
    nodes: full.nodes.filter((node) => visited.has(`${node.kind}/${node.name}`)),
    edges: full.edges.filter((edge) => visited.has(edge.from) && visited.has(edge.to)),
  }
}

/**
 * 引用图，与 buildReferenceGraph/subgraphAround 同形：
 * - 节点来自 assets；悬空目标（只是边端点、没有主文档）补成 missing: true 节点；
 * - 边来自 asset_edges；
 * - 传 center 时返回以它为中心的无向子图，depth 非法时按 1；不传 center 返回全图。
 */
export function graph(dbPath: string, options: IndexGraphOptions = {}): IndexReferenceGraph {
  if (!fs.existsSync(dbPath)) return { nodes: [], edges: [] }
  const db = openReadOnly(dbPath)
  try {
    const assetRows = db.prepare('SELECT kind, name, path FROM assets').all() as Array<{
      kind: string
      name: string
      path: string
    }>
    const nodeMap = new Map<string, IndexReferenceNode>()
    for (const row of assetRows) {
      nodeMap.set(`${row.kind}/${row.name}`, { kind: row.kind as AssetKind, name: row.name, path: row.path })
    }
    const edgeRows = db
      .prepare('SELECT from_id, to_id, relation FROM asset_edges ORDER BY rowid')
      .all() as Array<{ from_id: string; to_id: string; relation: string }>
    const edges: IndexReferenceEdge[] = []
    const ensureNode = (id: string): void => {
      if (nodeMap.has(id)) return
      const node = resolveNode(db, id)
      if (node) nodeMap.set(id, node)
    }
    for (const row of edgeRows) {
      ensureNode(row.from_id)
      ensureNode(row.to_id)
      const edge: IndexReferenceEdge = { from: row.from_id, to: row.to_id }
      if (row.relation) edge.relation = row.relation
      edges.push(edge)
    }
    const full: IndexReferenceGraph = {
      nodes: [...nodeMap.values()].sort(compareNode),
      edges: edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    }
    if (!options.center) return full
    return subgraphAround(full, options.center, options.depth)
  } finally {
    db.close()
  }
}

/**
 * 反向 BFS 传递闭包（谁受影响），与 reference-graph.impact 同形：
 * 不包含起点自身，逐行带 depth（从 1 开始）；visited 保证环不死循环。
 * 起点不存在时返回空数组。
 */
export function impact(
  dbPath: string,
  kind: AssetKind,
  name: string,
  depth?: number,
): IndexReferenceNode[] {
  if (!fs.existsSync(dbPath)) return []
  const anchorKey = `${kind}/${name}`
  const db = openReadOnly(dbPath)
  try {
    const edgeRows = db.prepare('SELECT from_id, to_id FROM asset_edges').all() as Array<{
      from_id: string
      to_id: string
    }>
    const incoming = new Map<string, string[]>()
    for (const row of edgeRows) {
      const list = incoming.get(row.to_id)
      if (list) list.push(row.from_id)
      else incoming.set(row.to_id, [row.from_id])
    }
    if (!incoming.has(anchorKey)) return []
    const maxDepth = normalizeDepth(depth, 1)
    const visited = new Set<string>([anchorKey])
    const out: IndexReferenceNode[] = []
    let frontier = [anchorKey]
    for (let currentDepth = 1; currentDepth <= maxDepth && frontier.length > 0; currentDepth += 1) {
      const next: string[] = []
      for (const key of frontier) {
        for (const sourceKey of incoming.get(key) || []) {
          if (visited.has(sourceKey)) continue
          visited.add(sourceKey)
          const node = resolveNode(db, sourceKey)
          if (!node) continue
          node.depth = currentDepth
          out.push(node)
          next.push(sourceKey)
        }
      }
      frontier = next
    }
    return out.sort(
      (a, b) =>
        (a.depth as number) - (b.depth as number) ||
        a.kind.localeCompare(b.kind) ||
        a.name.localeCompare(b.name),
    )
  } finally {
    db.close()
  }
}

// 与 knowledge.ts 的 listDomains 保持同一排除口径，避免把隐藏/依赖目录算成 domain。
const DOMAIN_EXCLUDED_SEGMENTS = new Set(['.git', '.svn', '.hg', '.DS_Store', 'node_modules'])

const isDomainSegmentAllowed = (segment: string): boolean =>
  !!segment && !segment.startsWith('.') && !DOMAIN_EXCLUDED_SEGMENTS.has(segment)

/**
 * 从 assets（kind=knowledges）派生 domain 列表并按 keyword 匹配，与
 * knowledge.searchDomains / DomainInfo 同形：`{ domain, count }`，count 为直接位于该目录的知识数。
 *
 * 与目录扫描的已知差异（报告里写明）：只看「至少含一个知识」的目录及其祖先，
 * 空目录不会被派生出来；索引来自某次 commit，未提交改动不反映。
 */
export function domains(dbPath: string, keyword: string): AssetIndexDomainInfo[] {
  const kw = String(keyword ?? '').trim().toLowerCase()
  if (!kw) return []
  if (!fs.existsSync(dbPath)) return []
  const db = openReadOnly(dbPath)
  try {
    const rows = db.prepare("SELECT path FROM assets WHERE kind = 'knowledges'").all() as Array<{ path: string }>
    const counts = new Map<string, number>()
    for (const row of rows) {
      const rel = row.path.replace(/^knowledges\//, '').replace(/\.md$/, '')
      const slash = rel.lastIndexOf('/')
      if (slash < 0) continue
      const domain = rel.slice(0, slash)
      if (!domain.split('/').every(isDomainSegmentAllowed)) continue
      counts.set(domain, (counts.get(domain) || 0) + 1)
    }
    // 目录扫描会把只包含子目录的祖先 domain 也列出来（count 0），这里补齐祖先。
    for (const domain of [...counts.keys()]) {
      const parts = domain.split('/')
      for (let i = 1; i < parts.length; i += 1) {
        const ancestor = parts.slice(0, i).join('/')
        if (!counts.has(ancestor)) counts.set(ancestor, 0)
      }
    }
    const all: AssetIndexDomainInfo[] = [...counts.entries()].map(([domain, count]) => ({ domain, count }))
    return all
      .filter((item) => item.domain.toLowerCase().includes(kw))
      .sort((a, b) => a.domain.localeCompare(b.domain))
  } finally {
    db.close()
  }
}

// ============================================================================
// 轻量门禁与回落：桌面 IPC 与 CLI 共用同一份判定，只读 index.json + index_meta，
// 不调用 getStatus、不跑任何 git 命令。
// ============================================================================

export type IndexQueryGateReason = 'ok' | 'no-root' | 'disabled' | 'idle' | 'schema-mismatch' | 'error'

export interface IndexQueryTarget {
  available: boolean
  reason: IndexQueryGateReason
  dbPath: string | null
  meta: AssetIndexQueryMeta | null
}

/** 只读 `.ocean/setting/index.json` 与 index_meta 单行；缺库/关库/schema 不符一律不可用。 */
export function resolveIndexQueryTarget(
  root: string | null | undefined,
  userDataDir: string,
): IndexQueryTarget {
  if (!root) return { available: false, reason: 'no-root', dbPath: null, meta: null }
  let enabled = false
  try {
    const configPath = path.join(root, '.ocean', 'setting', 'index.json')
    enabled = JSON.parse(fs.readFileSync(configPath, 'utf-8')).enabled === true
  } catch {
    enabled = false
  }
  if (!enabled) return { available: false, reason: 'disabled', dbPath: null, meta: null }
  try {
    const dbPath = resolveAssetIndexDbPath(userDataDir, root)
    const meta = readAssetIndexQueryMeta(dbPath)
    if (!meta) return { available: false, reason: 'idle', dbPath, meta: null }
    if (!Number.isFinite(meta.schemaVersion) || meta.schemaVersion !== ASSET_INDEX_SCHEMA_VERSION) {
      return { available: false, reason: 'schema-mismatch', dbPath, meta }
    }
    return { available: true, reason: 'ok', dbPath, meta }
  } catch {
    return { available: false, reason: 'error', dbPath: null, meta: null }
  }
}

export type ReferenceQuerySource = 'index' | 'scan'

export interface ReferenceQueryResult<T> {
  source: ReferenceQuerySource
  data: T
  indexMeta?: AssetIndexQueryMeta
  reason?: string
}

/**
 * 索引可用就读索引，否则回落 scan。索引读取抛错也回落 scan，保证查询不因索引损坏而不可用。
 */
export function runReferenceQuery<T>(options: {
  root: string | null | undefined
  userDataDir: string
  index: (dbPath: string) => T
  scan: () => T
}): ReferenceQueryResult<T> {
  const target = resolveIndexQueryTarget(options.root, options.userDataDir)
  if (target.available && target.dbPath) {
    try {
      return { source: 'index', data: options.index(target.dbPath), indexMeta: target.meta ?? undefined }
    } catch (error) {
      return { source: 'scan', data: options.scan(), reason: `index-error:${String(error)}` }
    }
  }
  return { source: 'scan', data: options.scan(), reason: target.reason }
}
