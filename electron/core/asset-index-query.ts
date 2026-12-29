import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import type { AssetKind } from './review-paths'
import { composeAgentViewLocal, normalizeAgentSide, type AgentSide } from './asset-index-parse'

/**
 * 索引查询层：列表与搜索都从 index.sqlite 取数，并还原成与旧 loader 同形的对象。
 *
 * 设计边界：
 * - 查询只读 sqlite，不再逐文件读盘；技能资源列表、workflow flow.json 在构建时已入 meta；
 * - 对象形状由 asset-index-list 对拍测试锁死（六类各一条 deep-equal）；
 * - id 与旧 loader 一样是「每次加载新生成」的随机值（workflow 除外，取文件里的 id）。
 */

interface SqliteStatement {
  get(...params: any[]): any
  all(...params: any[]): any[]
}
interface Database {
  prepare(sql: string): SqliteStatement
  close(): void
}
interface SqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => Database
}

let sqliteModule: SqliteModule | null = null
const loadSqlite = (): SqliteModule => {
  if (!sqliteModule) {
    const requireFromCwd = createRequire(`${process.cwd()}/package.json`)
    sqliteModule = requireFromCwd('node:sqlite') as SqliteModule
  }
  return sqliteModule
}

export interface AssetIndexRow {
  id: number
  kind: AssetKind
  path: string
  name: string
  summary: string
  body: string
  meta: string
  search_text: string
  mtime_ms: number
  mtime_iso: string
  size_bytes: number
  content_hash: string
}

export interface AssetIndexQueryOptions {
  /** agent 侧（.ocean/asset-root.json）；默认 claude，与主进程 load-asset-root 一致 */
  agentSide?: AgentSide | string
}

const randomId = (prefix: string): string =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`

const isRecord = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseMeta = (raw: string): Record<string, any> => {
  try {
    const parsed = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const withoutMd = (file: string): string => file.replace(/\.md$/, '')

const basename = (relPath: string): string => {
  const idx = relPath.lastIndexOf('/')
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

/** .ocean 相对路径 → 去掉 kind 前缀与 .md 的资产路径（知识可带子目录）。 */
const knowledgePathOf = (relPath: string): string =>
  withoutMd(relPath.replace(/^knowledges\//, ''))

const workflowNameOf = (relPath: string): string => {
  const match = /^workflows\/([^/]+)\/WORKFLOW\.md$/.exec(relPath)
  return match ? match[1] : withoutMd(basename(relPath))
}

/** 单条索引行 → 旧 loader 对象。返回 any 是刻意的：形状由对拍测试约束。 */
export function materializeIndexRow(
  row: AssetIndexRow,
  options: AssetIndexQueryOptions = {},
  nodeBodies?: Map<string, string>,
): any {
  const meta = parseMeta(row.meta)
  const metadata = isRecord(meta.metadata) ? meta.metadata : {}
  const createdAt = row.mtime_iso || new Date(0).toISOString()
  const side = normalizeAgentSide(options.agentSide)

  switch (row.kind) {
    case 'agents': {
      const view = composeAgentViewLocal(metadata, side)
      const fallbackName = withoutMd(basename(row.path))
      return {
        id: randomId('agent'),
        name: (view.shared.name as string) || fallbackName,
        type: 'sub-agent',
        description: (view.shared.description as string) || '',
        model: (view.own.model as string) || '',
        color: (view.own.color as string) || 'blue',
        rawFrontmatter: metadata,
        content: row.body,
        createdAt,
        updatedAt: createdAt,
      }
    }
    case 'nodes': {
      const fallbackName = withoutMd(basename(row.path))
      return {
        id: (metadata.id as string) || randomId('node'),
        name: (metadata.name as string) || fallbackName,
        type: (metadata.type as string) || 'business',
        description: (metadata.description as string) || '',
        content: row.body,
        createdAt,
        updatedAt: createdAt,
      }
    }
    case 'resources': {
      return {
        id: (metadata.id as string) || randomId('resource'),
        name: withoutMd(basename(row.path)),
        type: (metadata.type as string) || 'rule',
        description: (metadata.description as string) || '',
        content: row.body,
        createdAt,
        updatedAt: createdAt,
      }
    }
    case 'skills': {
      const resources = isRecord(meta.skillResources) ? meta.skillResources : {}
      const list = (type: string): string[] =>
        Array.isArray(resources[type]) ? resources[type].filter((name: unknown): name is string => typeof name === 'string') : []
      const dirName = row.path.split('/')[1] || withoutMd(basename(row.path))
      return {
        id: randomId('skill'),
        name: (metadata.name as string) || dirName,
        type: 'skill',
        description: (metadata.description as string) || '',
        content: row.body,
        scripts: list('scripts'),
        references: list('references'),
        examples: list('examples'),
        createdAt,
        updatedAt: createdAt,
      }
    }
    case 'knowledges': {
      const knowledgePath = knowledgePathOf(row.path)
      const lastSlash = knowledgePath.lastIndexOf('/')
      const category = lastSlash > 0 ? knowledgePath.substring(0, lastSlash) : ''
      return {
        id: randomId('knowledge'),
        name: (metadata.name as string) || knowledgePath.substring(lastSlash + 1),
        type: 'knowledge',
        summary: (metadata.summary as string) || (metadata.description as string) || '',
        content: row.body,
        tags: Array.isArray(metadata.tags) ? metadata.tags : [],
        category,
        filepath: knowledgePath,
        rawFrontmatter: metadata,
        createdAt,
        updatedAt: createdAt,
      }
    }
    case 'workflows': {
      const folderName = workflowNameOf(row.path)
      const workflowMeta = isRecord(metadata.workflow) ? metadata.workflow : {}
      let nodes: any[] = []
      let edges: any[] = []
      if (typeof meta.flowJson === 'string' && meta.flowJson) {
        try {
          const flow = JSON.parse(meta.flowJson)
          nodes = Array.isArray(flow?.nodes) ? flow.nodes : []
          edges = Array.isArray(flow?.edges) ? flow.edges : []
        } catch {
          nodes = []
          edges = []
        }
      }
      if (nodeBodies) {
        for (const node of nodes) {
          if (!isRecord(node) || node.type !== 'business') continue
          const data = isRecord(node.data) ? node.data : null
          if (!data || !data.nodeRefPath || data.isLocal) continue
          const nodeName = typeof data.nodeDefName === 'string' && data.nodeDefName
            ? data.nodeDefName
            : String(data.nodeRefPath).split('/').pop()?.replace(/\.md$/, '')
          if (nodeName && nodeBodies.has(nodeName)) {
            data.content = nodeBodies.get(nodeName)
          }
        }
      }
      return {
        id: (workflowMeta.id as string) || folderName,
        name: (workflowMeta.name as string) || folderName,
        description: (workflowMeta.description as string) || '',
        nodes,
        edges,
        createdAt,
        updatedAt: createdAt,
        nodeCount: nodes.length,
        hasMetadata: true,
      }
    }
    default:
      return null
  }
}

const openReadOnly = (dbPath: string): Database =>
  new (loadSqlite().DatabaseSync)(dbPath, { readOnly: true })

const readNodeBodies = (db: Database): Map<string, string> => {
  const map = new Map<string, string>()
  for (const row of db.prepare("SELECT name, body FROM assets WHERE kind = 'nodes'").all() as Array<{ name: string; body: string }>) {
    map.set(row.name, row.body)
  }
  return map
}

export function listAssetsByKind(
  dbPath: string,
  kind: AssetKind,
  options: AssetIndexQueryOptions = {},
): any[] {
  if (!fs.existsSync(dbPath)) return []
  const db = openReadOnly(dbPath)
  try {
    const rows = db
      .prepare('SELECT * FROM assets WHERE kind = ? ORDER BY path')
      .all(kind) as AssetIndexRow[]
    const nodeBodies = kind === 'workflows' ? readNodeBodies(db) : undefined
    return rows
      .map((row) => materializeIndexRow(row, options, nodeBodies))
      .filter((item): item is any => item !== null)
  } finally {
    db.close()
  }
}

const SEARCH_COLUMNS: Record<AssetKind, string> = {
  // 工作流页面只按 name/description 过滤，索引不能引入正文命中
  workflows: '{name summary}',
  agents: '{name summary body}',
  nodes: '{name summary body}',
  resources: '{name summary body}',
  skills: '{name summary body}',
  knowledges: '{name summary body}',
}

const escapeLike = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')

export function searchAssets(
  dbPath: string,
  kind: AssetKind,
  query: string,
  options: AssetIndexQueryOptions = {},
): any[] {
  if (!fs.existsSync(dbPath)) return []
  const text = String(query ?? '')
  if (!text) return listAssetsByKind(dbPath, kind, options)
  const charCount = Array.from(text).length
  const db = openReadOnly(dbPath)
  try {
    let rows: AssetIndexRow[]
    if (charCount >= 3) {
      const phrase = `"${text.replace(/"/g, '""')}"`
      const match = `${SEARCH_COLUMNS[kind]} : ${phrase}`
      try {
        rows = db
          .prepare(
            'SELECT * FROM assets WHERE kind = ? AND id IN (SELECT rowid FROM asset_fts WHERE asset_fts MATCH ?) ORDER BY path',
          )
          .all(kind, match) as AssetIndexRow[]
      } catch {
        rows = []
      }
    } else {
      rows = []
    }

    // 1–2 字符走 LIKE；≥3 字符的 FTS 查询若因特殊字符语法失败，也退回 LIKE，
    // 保证「输入什么都能查」而不是抛错。
    const needLike = charCount < 3 || (rows.length === 0 && charCount >= 3)
    if (needLike) {
      const pattern = `%${escapeLike(text)}%`
      const includeBody = kind !== 'workflows'
      const likeSql = includeBody
        ? "SELECT * FROM assets WHERE kind = ? AND (name LIKE ? ESCAPE '\\' OR search_text LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\') ORDER BY path"
        : "SELECT * FROM assets WHERE kind = ? AND (name LIKE ? ESCAPE '\\' OR search_text LIKE ? ESCAPE '\\') ORDER BY path"
      const params = includeBody ? [kind, pattern, pattern, pattern] : [kind, pattern, pattern]
      rows = db.prepare(likeSql).all(...params) as AssetIndexRow[]
    }

    const nodeBodies = kind === 'workflows' ? readNodeBodies(db) : undefined
    return rows
      .map((row) => materializeIndexRow(row, options, nodeBodies))
      .filter((item): item is any => item !== null)
  } finally {
    db.close()
  }
}

// ============================================================================
// 分页（keyset）查询：列表与搜索都按 path 升序做 keyset 分页，不使用 OFFSET。
//
// 排序键固定为 assets.path（schema 里 UNIQUE NOT NULL），因此单列即可构造
// 严格全序；这与旧全量查询 `ORDER BY path` 的顺序完全一致，首页前 N 条可对拍。
// cursor 只对渲染层是不透明字符串，内部是 base64url(JSON{v,k,p})。
// ============================================================================

export const ASSET_LIST_DEFAULT_LIMIT = 60
export const ASSET_LIST_MAX_LIMIT = 200

export interface AssetIndexPageOptions extends AssetIndexQueryOptions {
  /** 上一页返回的 nextCursor；null/缺省表示第一页 */
  cursor?: string | null
  /** 页大小，默认 60，最大 200 */
  limit?: number
}

export interface AssetIndexPage {
  items: any[]
  nextCursor: string | null
  total: number
}

export interface AssetIndexCursor {
  v: 1
  k: 'path'
  p: string
}

/** cursor 编码排序键（path）；渲染层不要解析，只原样回传。 */
export function encodeAssetIndexCursor(rowPath: string): string {
  const payload: AssetIndexCursor = { v: 1, k: 'path', p: rowPath }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

/** 解码 cursor；空值返回 null（第一页）。非法 cursor 直接抛错，避免静默从头发送造成死循环。 */
export function decodeAssetIndexCursor(cursor: string | null | undefined): string | null {
  if (cursor === null || cursor === undefined || cursor === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'))
  } catch {
    throw new Error('invalid-cursor')
  }
  if (!isRecord(parsed) || parsed.v !== 1 || parsed.k !== 'path' || typeof parsed.p !== 'string') {
    throw new Error('invalid-cursor')
  }
  return parsed.p
}

/** limit 归一化：非数字用默认值，小于 1 取 1，大于 200 截到 200。 */
export function normalizeAssetPageLimit(limit: number | undefined): number {
  if (limit === undefined || limit === null || !Number.isFinite(Number(limit))) return ASSET_LIST_DEFAULT_LIMIT
  const value = Math.floor(Number(limit))
  if (value < 1) return 1
  return Math.min(value, ASSET_LIST_MAX_LIMIT)
}

const finalizePage = (
  db: Database,
  rows: AssetIndexRow[],
  limit: number,
  total: number,
  kind: AssetKind,
  options: AssetIndexQueryOptions,
): AssetIndexPage => {
  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const nodeBodies = kind === 'workflows' ? readNodeBodies(db) : undefined
  const items = pageRows
    .map((row) => materializeIndexRow(row, options, nodeBodies))
    .filter((item): item is any => item !== null)
  const nextCursor = hasMore && pageRows.length > 0
    ? encodeAssetIndexCursor(pageRows[pageRows.length - 1].path)
    : null
  return { items, nextCursor, total }
}

/**
 * 列表分页：按 path 升序 keyset 分页。
 * - total 是整类 COUNT(*)，与当前页无关（供“已加载 60 / 1,200”）。
 * - 多取 1 行判断是否还有下一页，避免额外 COUNT 或 OFFSET。
 */
export function listAssetsPage(
  dbPath: string,
  kind: AssetKind,
  options: AssetIndexPageOptions = {},
): AssetIndexPage {
  if (!fs.existsSync(dbPath)) return { items: [], nextCursor: null, total: 0 }
  const limit = normalizeAssetPageLimit(options.limit)
  const after = decodeAssetIndexCursor(options.cursor)
  const db = openReadOnly(dbPath)
  try {
    const countRow = db
      .prepare('SELECT COUNT(*) AS count FROM assets WHERE kind = ?')
      .get(kind) as { count?: number } | undefined
    const total = Number(countRow?.count ?? 0)
    const rows = (after === null
      ? db
          .prepare('SELECT * FROM assets WHERE kind = ? ORDER BY path LIMIT ?')
          .all(kind, limit + 1)
      : db
          .prepare('SELECT * FROM assets WHERE kind = ? AND path > ? ORDER BY path LIMIT ?')
          .all(kind, after, limit + 1)) as AssetIndexRow[]
    return finalizePage(db, rows, limit, total, kind, options)
  } finally {
    db.close()
  }
}

/**
 * 搜索分页，语义与 searchAssets 一致（≥3 字符 trigram，1–2 字符 / FTS 无命中时 LIKE），
 * 区别只是把结果按 path keyset 分页并返回 total。
 */
export function searchAssetsPage(
  dbPath: string,
  kind: AssetKind,
  query: string,
  options: AssetIndexPageOptions = {},
): AssetIndexPage {
  if (!fs.existsSync(dbPath)) return { items: [], nextCursor: null, total: 0 }
  const text = String(query ?? '')
  if (!text) return listAssetsPage(dbPath, kind, options)
  const limit = normalizeAssetPageLimit(options.limit)
  const after = decodeAssetIndexCursor(options.cursor)
  const charCount = Array.from(text).length
  const db = openReadOnly(dbPath)
  try {
    if (charCount >= 3) {
      const phrase = `"${text.replace(/"/g, '""')}"`
      const match = `${SEARCH_COLUMNS[kind]} : ${phrase}`
      try {
        const countRow = db
          .prepare(
            'SELECT COUNT(*) AS count FROM assets WHERE kind = ? AND id IN (SELECT rowid FROM asset_fts WHERE asset_fts MATCH ?)',
          )
          .get(kind, match) as { count?: number } | undefined
        const total = Number(countRow?.count ?? 0)
        if (total > 0) {
          const rows = (after === null
            ? db
                .prepare(
                  'SELECT * FROM assets WHERE kind = ? AND id IN (SELECT rowid FROM asset_fts WHERE asset_fts MATCH ?) ORDER BY path LIMIT ?',
                )
                .all(kind, match, limit + 1)
            : db
                .prepare(
                  'SELECT * FROM assets WHERE kind = ? AND id IN (SELECT rowid FROM asset_fts WHERE asset_fts MATCH ?) AND path > ? ORDER BY path LIMIT ?',
                )
                .all(kind, match, after, limit + 1)) as AssetIndexRow[]
          return finalizePage(db, rows, limit, total, kind, options)
        }
      } catch {
        // FTS 语法/索引异常：退回 LIKE，保证“输入什么都能查”
      }
    }

    const pattern = `%${escapeLike(text)}%`
    const includeBody = kind !== 'workflows'
    const predicate = includeBody
      ? "(name LIKE ? ESCAPE '\\' OR search_text LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')"
      : "(name LIKE ? ESCAPE '\\' OR search_text LIKE ? ESCAPE '\\')"
    const params = includeBody ? [kind, pattern, pattern, pattern] : [kind, pattern, pattern]
    const countRow = db
      .prepare(`SELECT COUNT(*) AS count FROM assets WHERE kind = ? AND ${predicate}`)
      .get(...params) as { count?: number } | undefined
    const total = Number(countRow?.count ?? 0)
    const rows = (after === null
      ? db
          .prepare(`SELECT * FROM assets WHERE kind = ? AND ${predicate} ORDER BY path LIMIT ?`)
          .all(...params, limit + 1)
      : db
          .prepare(`SELECT * FROM assets WHERE kind = ? AND ${predicate} AND path > ? ORDER BY path LIMIT ?`)
          .all(...params, after, limit + 1)) as AssetIndexRow[]
    return finalizePage(db, rows, limit, total, kind, options)
  } finally {
    db.close()
  }
}
