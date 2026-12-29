import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { parse as parseYaml } from 'yaml'
import { scanAssets, walkAssetFiles } from './asset-scan'
import { buildReferenceGraph } from './reference-graph'
import { buildIndexedAssetView } from './asset-index-parse'
import { loadSqlite, type Database, type SqliteStatement } from './sqlite-adapter'

/**
 * 资产索引（设置 → 索引）的 core 实现。
 *
 * 存储位置：<userData>/cache/asset-index/<sha256(realpath(projectRoot))>/index.sqlite。
 * 索引是缓存而不是源数据：不进 .ocean、不进 Git；关闭开关不删文件、不构建。
 *
 * 表结构（三张业务表 + index_meta + 一条 PRAGMA 版本号）：
 * - assets：kind/path/name/summary/body/meta/search_text/mtime/size/hash 的投影；
 *   v2 起 body 存 frontmatter 之后的正文（卡片/详情直接用），meta 存解析后的
 *   frontmatter 与 kind 专属数据（workflow flow.json / skill 资源列表）；
 * - asset_fts：trigram + contentless-delete 全文索引，正文不重复落盘；
 * - asset_edges：引用图边，from/to 用 <kind>/<name> 稳定标识。
 * - index_meta：本份索引的 schema/文档数，以及对应的 Git 提交、分支、同步时间与数据源模式。
 *
 * 构建：临时库写满后 rename 覆盖正式库；失败只删临时库，旧库原样保留。
 */

export const ASSET_INDEX_SCHEMA_VERSION = 4
export const ASSET_INDEX_SETTING_KEY = 'assetIndex'
export const ASSET_INDEX_PROGRESS_INTERVAL = 200

export interface AssetIndexSetting {
  enabled: boolean
}

export interface AssetIndexBuildProgress {
  processed: number
  total: number
}

export type AssetIndexSourceMode = 'remote-ref' | 'local-head' | 'worktree'

export interface AssetIndexSourceMetadata {
  commit: string | null
  branch: string | null
  fetchedAt: string | null
  mode: AssetIndexSourceMode
}

export interface AssetIndexBuildOptions {
  // 项目根（含 .ocean/）；枚举规则完全复用 scanAssets
  root: string
  // 最终库路径；同目录会写临时库再 rename
  dbPath: string
  onProgress?: (progress: AssetIndexBuildProgress) => void
  progressInterval?: number
  // 索引内容对应的 Git 快照；底层直建测试缺省按工作树记录。
  source?: AssetIndexSourceMetadata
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
  sourceCommit: string | null
  sourceBranch: string | null
  sourceFetchedAt: string | null
  sourceMode: AssetIndexSourceMode | null
}

/** 查询路径只读这一行；不 COUNT 全表、不检查工作树，保证单次读取为微秒级。 */
export interface AssetIndexQueryMeta {
  schemaVersion: number
  docCount: number
  sourceCommit: string | null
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
  body TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  search_text TEXT NOT NULL DEFAULT '',
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  mtime_iso TEXT NOT NULL DEFAULT '',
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
CREATE TABLE index_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL,
  doc_count INTEGER NOT NULL,
  source_commit TEXT,
  source_branch TEXT,
  source_fetched_at TEXT,
  source_mode TEXT NOT NULL CHECK (source_mode IN ('remote-ref', 'local-head', 'worktree'))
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

function statOf(root: string, relPath: string): { mtimeMs: number; mtimeIso: string; sizeBytes: number } {
  try {
    const stat = fs.statSync(path.join(root, '.ocean', relPath))
    return {
      mtimeMs: Math.round(stat.mtimeMs),
      // 与 loader 的 stats.mtime.toISOString() 完全一致（不能被 mtime_ms 的四舍五入污染）
      mtimeIso: stat.mtime.toISOString(),
      sizeBytes: stat.size,
    }
  } catch {
    return { mtimeMs: 0, mtimeIso: new Date(0).toISOString(), sizeBytes: 0 }
  }
}

/**
 * 技能资源列表：一次 walk 已覆盖全部技能目录文件，构建时按路径归类，
 * 查询侧不再读目录。与 listSkillResourceFiles 的 files 字段同口径（文件名排序）。
 */
function collectSkillResourceMap(root: string): Map<string, Record<string, string[]>> {
  const map = new Map<string, Record<string, string[]>>()
  const files = walkAssetFiles(root)
  const types = ['scripts', 'references', 'examples'] as const
  for (const file of files) {
    const match = /^skills\/([^/]+)\/(scripts|references|examples)\/([^/]+)$/.exec(file.relPath)
    if (!match) continue
    const [, skillName, resourceType, fileName] = match
    if (file.symlink) continue
    let entry = map.get(skillName)
    if (!entry) {
      entry = { scripts: [], references: [], examples: [] }
      map.set(skillName, entry)
    }
    entry[resourceType].push(fileName)
  }
  for (const entry of map.values()) {
    for (const type of types) entry[type].sort()
  }
  return map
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

    const source = options.source ?? {
      commit: null,
      branch: null,
      fetchedAt: null,
      mode: 'worktree' as const,
    }
    db.prepare(
      'INSERT INTO index_meta (id, schema_version, doc_count, source_commit, source_branch, source_fetched_at, source_mode) VALUES (1, ?, ?, ?, ?, ?, ?)',
    ).run(ASSET_INDEX_SCHEMA_VERSION, total, source.commit, source.branch, source.fetchedAt, source.mode)

    const insertAsset = db.prepare(
      'INSERT INTO assets (kind, path, name, summary, body, meta, search_text, mtime_ms, mtime_iso, size_bytes, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const insertFts = db.prepare(
      'INSERT INTO asset_fts (rowid, name, summary, body, kind) VALUES (?, ?, ?, ?, ?)',
    )

    const skillResources = collectSkillResourceMap(options.root)

    options.onProgress?.({ processed: 0, total })
    db.exec('BEGIN')
    let processed = 0
    for (const asset of scan.assets) {
      const stat = statOf(options.root, asset.path)
      const summary = extractAssetSummary(asset.content)
      const view = buildIndexedAssetView(asset, {
        skillResources: asset.kind === 'skills' ? skillResources.get(asset.name) : undefined,
      })
      const meta = JSON.stringify({
        metadata: view.metadata,
        ...(view.extra ?? {}),
      })
      const info = insertAsset.run(
        asset.kind,
        asset.path,
        asset.name,
        summary,
        view.body,
        meta,
        view.searchText,
        stat.mtimeMs,
        stat.mtimeIso,
        stat.sizeBytes,
        sha256(asset.flowJson ? `${asset.content}\n${asset.flowJson}` : asset.content),
      )
      insertFts.run(info.lastInsertRowid, asset.name, view.searchText, view.ftsBody, asset.kind)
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
    const schemaVersion = Number(versionRow?.user_version ?? 0)
    const countRow = db.prepare('SELECT COUNT(*) AS count FROM assets').get() as { count?: number } | undefined
    const edgeRow = db.prepare('SELECT COUNT(*) AS count FROM asset_edges').get() as { count?: number } | undefined
    let sourceRow: Record<string, unknown> | undefined
    if (schemaVersion >= 3) {
      try {
        sourceRow = db.prepare('SELECT source_commit, source_branch, source_fetched_at, source_mode FROM index_meta WHERE id = 1').get() as Record<string, unknown> | undefined
      } catch {
        // v2 库没有 index_meta；保留 schema 版本让上层走整库重建。
      }
    }
    const sourceMode = sourceRow?.source_mode
    return {
      assetCount: Number(countRow?.count ?? 0),
      edgeCount: Number(edgeRow?.count ?? 0),
      builtAtMs: Math.round(stat.mtimeMs),
      sizeBytes: stat.size,
      schemaVersion,
      sourceCommit: typeof sourceRow?.source_commit === 'string' ? sourceRow.source_commit : null,
      sourceBranch: typeof sourceRow?.source_branch === 'string' ? sourceRow.source_branch : null,
      sourceFetchedAt: typeof sourceRow?.source_fetched_at === 'string' ? sourceRow.source_fetched_at : null,
      sourceMode: sourceMode === 'remote-ref' || sourceMode === 'local-head' || sourceMode === 'worktree'
        ? sourceMode
        : null,
    }
  } finally {
    db.close()
  }
}

/**
 * 查询 IPC 的轻量元信息读取：只打开只读连接并读 index_meta 的单行投影。
 * 正常路径不执行 COUNT(*) 或 PRAGMA；仅旧 schema 缺列时用 PRAGMA 识别版本，且始终不跑 git。
 */
export function readAssetIndexQueryMeta(dbPath: string): AssetIndexQueryMeta | null {
  if (!fs.existsSync(dbPath)) return null
  const db = new (loadSqlite().DatabaseSync)(dbPath, { readOnly: true })
  try {
    try {
      const row = db
        .prepare('SELECT schema_version, doc_count, source_commit FROM index_meta WHERE id = 1')
        .get() as { schema_version?: unknown; doc_count?: unknown; source_commit?: unknown } | undefined
      if (!row) return null
      return {
        schemaVersion: Number(row.schema_version),
        docCount: Number(row.doc_count),
        sourceCommit: typeof row.source_commit === 'string' ? row.source_commit.toLowerCase() : null,
      }
    } catch (error) {
      // v3 及更早的库没有上述三列；用 PRAGMA 识别为 schema 不符，交给后台重建。
      const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
      const schemaVersion = Number(versionRow?.user_version ?? 0)
      if (schemaVersion > 0 && schemaVersion !== ASSET_INDEX_SCHEMA_VERSION) {
        return { schemaVersion, docCount: 0, sourceCommit: null }
      }
      throw error
    }
  } finally {
    db.close()
  }
}

/** 同 commit 幂等命中时只刷新数据源元信息，不重写资产/FTS/边表。 */
export function updateAssetIndexSourceMetadata(
  dbPath: string,
  source: AssetIndexSourceMetadata,
): void {
  const db = new (loadSqlite().DatabaseSync)(dbPath)
  try {
    db.prepare(
      'UPDATE index_meta SET source_commit = ?, source_branch = ?, source_fetched_at = ?, source_mode = ? WHERE id = 1',
    ).run(source.commit, source.branch, source.fetchedAt, source.mode)
  } finally {
    db.close()
  }
}
