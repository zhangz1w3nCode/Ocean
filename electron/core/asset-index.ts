import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { parse as parseYaml } from 'yaml'
import { scanAssets } from './asset-scan'
import { buildReferenceGraph } from './reference-graph'

/**
 * 资产索引（设置 → 索引）的 core 实现。
 *
 * 存储位置：<userData>/cache/asset-index/<sha256(realpath(projectRoot))>/index.sqlite。
 * 索引是缓存而不是源数据：不进 .ocean、不进 Git；关闭开关不删文件、不构建。
 *
 * 表结构（三张业务表 + 一条 PRAGMA 版本号，不额外建 meta 表）：
 * - assets：kind/path/name/summary/mtime/size/hash 的元数据投影；
 * - asset_fts：trigram + contentless-delete 全文索引，正文不重复落盘；
 * - asset_edges：引用图边，from/to 用 <kind>/<name> 稳定标识。
 *
 * 构建：临时库写满后 rename 覆盖正式库；失败只删临时库，旧库原样保留。
 */

export const ASSET_INDEX_SCHEMA_VERSION = 1
export const ASSET_INDEX_SETTING_KEY = 'assetIndex'
export const ASSET_INDEX_PROGRESS_INTERVAL = 200

export interface AssetIndexSetting {
  enabled: boolean
}

export interface AssetIndexBuildProgress {
  processed: number
  total: number
}

export interface AssetIndexBuildOptions {
  // 项目根（含 .ocean/）；枚举规则完全复用 scanAssets
  root: string
  // 最终库路径；同目录会写临时库再 rename
  dbPath: string
  onProgress?: (progress: AssetIndexBuildProgress) => void
  progressInterval?: number
}

export interface AssetIndexBuildResult {
  dbPath: string
  assetCount: number
  edgeCount: number
  dbSizeBytes: number
  durationMs: number
}

export interface AssetIndexFileState {
  assetCount: number
  edgeCount: number
  builtAtMs: number
  sizeBytes: number
  schemaVersion: number
}

// 只声明我们用到的 node:sqlite 形状：避免把 @types/node 的实验性声明绑进公共类型。
interface SqliteStatement {
  run(...params: any[]): { lastInsertRowid: number | bigint; changes: number | bigint }
  get(...params: any[]): any
  all(...params: any[]): any[]
}
interface Database {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}
interface SqliteModule {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => Database
}

// node:sqlite 是 Node 24 内置模块，但 Vite 5 的内置模块表里没有 sqlite：静态 import 会在
// vitest 里被改写成 import('sqlite') 并解析失败。这里用 createRequire 在运行时取，
// tsc 编译成 CJS 与 vitest 的 ESM 两种形态都能工作。
let sqliteModule: SqliteModule | null = null
const loadSqlite = (): SqliteModule => {
  if (!sqliteModule) {
    const requireFromCwd = createRequire(`${process.cwd()}/package.json`)
    sqliteModule = requireFromCwd('node:sqlite') as SqliteModule
  }
  return sqliteModule
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** general.json 的 assetIndex 段；缺失/畸形一律按「关闭」处理，不修补文件。 */
export function parseAssetIndexSetting(settings: unknown): AssetIndexSetting {
  if (!isRecord(settings)) return { enabled: false }
  const section = settings[ASSET_INDEX_SETTING_KEY]
  if (!isRecord(section)) return { enabled: false }
  return { enabled: section.enabled === true }
}

/**
 * read-merge-write 的纯函数部分：只覆盖 assetIndex.enabled，其余键（language /
 * webServerEnabled / reference.* / 未知键）全部保留。assetIndex 下的兄弟键也保留。
 */
export function mergeAssetIndexSetting(
  settings: unknown,
  setting: AssetIndexSetting,
): Record<string, unknown> {
  const base = isRecord(settings) ? settings : {}
  const section = isRecord(base[ASSET_INDEX_SETTING_KEY]) ? base[ASSET_INDEX_SETTING_KEY] : {}
  return {
    ...base,
    [ASSET_INDEX_SETTING_KEY]: {
      ...(section as Record<string, unknown>),
      enabled: setting.enabled,
    },
  }
}

/** 索引目录：一个项目一份，用 realpath 的 sha256 区分（移动项目会生成新目录）。 */
export function resolveAssetIndexDir(userDataDir: string, projectRoot: string): string {
  let real = projectRoot
  try {
    real = fs.realpathSync(projectRoot)
  } catch {
    real = path.resolve(projectRoot)
  }
  const hash = crypto.createHash('sha256').update(real).digest('hex')
  return path.join(userDataDir, 'cache', 'asset-index', hash)
}

export function resolveAssetIndexDbPath(userDataDir: string, projectRoot: string): string {
  return path.join(resolveAssetIndexDir(userDataDir, projectRoot), 'index.sqlite')
}

const SCHEMA_SQL = `
CREATE TABLE assets (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL
);
CREATE VIRTUAL TABLE asset_fts USING fts5(
  name,
  summary,
  body,
  kind,
  tokenize='trigram',
  content='',
  contentless_delete=1
);
CREATE TABLE asset_edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  relation TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_assets_kind_name ON assets(kind, name);
CREATE INDEX idx_asset_edges_from ON asset_edges(from_id);
CREATE INDEX idx_asset_edges_to ON asset_edges(to_id);
`

// frontmatter 里优先 summary，其次 description；都没有时退回首行正文。
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

/**
 * 摘要：只用于列表/搜索的展示与 FTS 字段，不参与引用语义。
 * maxLength 截断按字符（码点）计，避免把中文截半。
 */
export function extractAssetSummary(content: string, maxLength = 240): string {
  if (!content) return ''
  const match = FRONTMATTER_RE.exec(content)
  let body = content
  if (match) {
    body = content.slice(match[0].length)
    try {
      const fields = parseYaml(match[1]) as unknown
      if (isRecord(fields)) {
        for (const key of ['summary', 'description']) {
          const value = fields[key]
          if (typeof value === 'string' && value.trim()) {
            return truncate(value.trim(), maxLength)
          }
        }
      }
    } catch {
      // frontmatter 不是合法 YAML：按无 frontmatter 处理，继续退回首行正文
    }
  }
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('---')) continue
    return truncate(line.replace(/^[>*\-\s]+/, '').trim(), maxLength)
  }
  return ''
}

function truncate(value: string, maxLength: number): string {
  const chars = Array.from(value)
  if (chars.length <= maxLength) return value
  return `${chars.slice(0, maxLength).join('')}…`
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function statOf(root: string, relPath: string): { mtimeMs: number; sizeBytes: number } {
  try {
    const stat = fs.statSync(path.join(root, '.ocean', relPath))
    return { mtimeMs: Math.round(stat.mtimeMs), sizeBytes: stat.size }
  } catch {
    return { mtimeMs: 0, sizeBytes: 0 }
  }
}

/**
 * 全量构建索引：临时库 + rename 原子替换。
 * 任何异常都会关闭并删除临时库后向上抛，正式库保持上一次成功构建的内容。
 */
export function buildAssetIndex(options: AssetIndexBuildOptions): AssetIndexBuildResult {
  const startedAt = Date.now()
  const scan = scanAssets(options.root)
  const total = scan.assets.length
  const interval = options.progressInterval && options.progressInterval > 0
    ? options.progressInterval
    : ASSET_INDEX_PROGRESS_INTERVAL

  fs.mkdirSync(path.dirname(options.dbPath), { recursive: true })
  const tempDbPath = `${options.dbPath}.tmp-${process.pid}-${startedAt.toString(36)}`
  let db: Database | null = null
  try {
    db = new (loadSqlite().DatabaseSync)(tempDbPath)
    db.exec('PRAGMA journal_mode = DELETE')
    db.exec(`PRAGMA user_version = ${ASSET_INDEX_SCHEMA_VERSION}`)
    db.exec(SCHEMA_SQL)

    const insertAsset = db.prepare(
      'INSERT INTO assets (kind, path, name, summary, mtime_ms, size_bytes, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const insertFts = db.prepare(
      'INSERT INTO asset_fts (rowid, name, summary, body, kind) VALUES (?, ?, ?, ?, ?)',
    )

    options.onProgress?.({ processed: 0, total })
    db.exec('BEGIN')
    let processed = 0
    for (const asset of scan.assets) {
      const stat = statOf(options.root, asset.path)
      const summary = extractAssetSummary(asset.content)
      const body = asset.flowJson ? `${asset.content}\n${asset.flowJson}` : asset.content
      const info = insertAsset.run(
        asset.kind,
        asset.path,
        asset.name,
        summary,
        stat.mtimeMs,
        stat.sizeBytes,
        sha256(body),
      )
      insertFts.run(info.lastInsertRowid, asset.name, summary, body, asset.kind)
      processed += 1
      if (processed % interval === 0) {
        options.onProgress?.({ processed, total })
      }
    }

    // 边来自既有 reference 图的同一份解析（frontmatter reference 声明），不另写解析器。
    const graph = buildReferenceGraph(scan)
    const insertEdge = db.prepare(
      'INSERT INTO asset_edges (from_id, to_id, relation) VALUES (?, ?, ?)',
    )
    for (const edge of graph.edges) {
      insertEdge.run(edge.from, edge.to, edge.relation ?? '')
    }
    db.exec('COMMIT')

    db.close()
    db = null
    fs.renameSync(tempDbPath, options.dbPath)
    options.onProgress?.({ processed: total, total })

    const stat = fs.statSync(options.dbPath)
    return {
      dbPath: options.dbPath,
      assetCount: total,
      edgeCount: graph.edges.length,
      dbSizeBytes: stat.size,
      durationMs: Date.now() - startedAt,
    }
  } catch (error) {
    try {
      db?.close()
    } catch {
      // 关闭失败不掩盖原始错误
    }
    try {
      fs.unlinkSync(tempDbPath)
    } catch {
      // 临时库可能还没创建
    }
    throw error
  }
}

/** 读取已落盘索引的状态；文件不存在返回 null，文件损坏向上抛。 */
export function readAssetIndexFileState(dbPath: string): AssetIndexFileState | null {
  if (!fs.existsSync(dbPath)) return null
  const stat = fs.statSync(dbPath)
  const db = new (loadSqlite().DatabaseSync)(dbPath, { readOnly: true })
  try {
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
    const countRow = db.prepare('SELECT COUNT(*) AS count FROM assets').get() as { count?: number } | undefined
    const edgeRow = db.prepare('SELECT COUNT(*) AS count FROM asset_edges').get() as { count?: number } | undefined
    return {
      assetCount: Number(countRow?.count ?? 0),
      edgeCount: Number(edgeRow?.count ?? 0),
      builtAtMs: Math.round(stat.mtimeMs),
      sizeBytes: stat.size,
      schemaVersion: Number(versionRow?.user_version ?? 0),
    }
  } finally {
    db.close()
  }
}
