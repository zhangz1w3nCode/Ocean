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
