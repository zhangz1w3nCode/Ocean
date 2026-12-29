import * as path from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { AssetKind } from './review-paths'
import { scanAssets } from './asset-scan'
import { searchAssets, searchAssetsPage } from './asset-index-query'
import { resolveAssetIndexDbPath } from './asset-index'
import { prepareAssetIndexQuery } from './asset-index-sync'

export interface AssetSearchMatch {
  line: number
  text: string
  before: string[]
  after: string[]
}

export interface AssetSearchResult {
  path: string
  name: string
  metadata: Record<string, unknown>
  summary: string
  matches: AssetSearchMatch[]
}

export interface SearchAssetsFromIndexOptions {
  root: string
  userDataDir: string
  kind: AssetKind
  query: string
  top?: number
  context?: number
  noSync?: boolean
  now?: () => Date
}

export interface SearchAssetsFromIndexResult {
  results: AssetSearchResult[]
  source: 'index' | 'direct'
  stale: boolean
  synced: boolean
  warning: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const normalizedTop = (value: number | undefined): number => {
  if (value === undefined || !Number.isFinite(value)) return 5
  return Math.max(0, Math.min(200, Math.floor(value)))
}

const normalizedContext = (value: number | undefined): number => {
  if (value === undefined || !Number.isFinite(value)) return 2
  return Math.max(0, Math.floor(value))
}

const findMatches = (content: string, keyword: string, context: number): AssetSearchMatch[] => {
  const lowered = keyword.toLowerCase()
  const lines = content.split(/\r?\n/)
  const matches: AssetSearchMatch[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].toLowerCase().includes(lowered)) continue
    matches.push({
      line: index + 1,
      text: lines[index],
      before: lines.slice(Math.max(0, index - context), index),
      after: lines.slice(index + 1, index + 1 + context),
    })
  }
  return matches
}

const frontmatterAndBody = (raw: string): { metadata: Record<string, unknown>; body: string } => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw)
  if (!match) return { metadata: {}, body: raw }
  let metadata: Record<string, unknown> = {}
  try {
    const parsed = parseYaml(match[1])
    if (isRecord(parsed)) metadata = parsed
  } catch {
    // frontmatter 非法时仍按正文直读，搜索不因单个文件损坏整体失败
  }
  return { metadata, body: raw.slice(match[0].length) }
}

const derivedPath = (kind: AssetKind, item: any): string => {
  if (kind === 'knowledges') {
    const filepath = typeof item.filepath === 'string' ? item.filepath : String(item.name ?? '')
    return `${filepath.replace(/^knowledges\//, '').replace(/\.md$/, '')}.md`
  }
  if (kind === 'skills') return `skills/${item.name}/SKILL.md`
  if (kind === 'workflows') return `workflows/${item.name}/WORKFLOW.md`
  return `${kind}/${item.name}.md`
}

const toResultFromIndexItem = (
  kind: AssetKind,
  item: any,
  keyword: string,
  context: number,
): AssetSearchResult => {
  const body = kind === 'workflows'
    ? String(item.description ?? '')
    : String(item.content ?? '')
  let matches = findMatches(body, keyword, context)
  const name = String(item.name ?? '')
  const summary = String(item.summary ?? item.description ?? '')
  const metadata = isRecord(item.rawFrontmatter) ? item.rawFrontmatter : {}
  if (matches.length === 0) {
    const fallbackLine = [name, summary].find((line) => line.toLowerCase().includes(keyword.toLowerCase())) ?? name
    matches = [{ line: 1, text: fallbackLine, before: [], after: [] }]
  }
  return { path: derivedPath(kind, item), name, metadata, summary, matches }
}

const directSearch = (
  root: string,
  kind: AssetKind,
  keyword: string,
  top: number,
  context: number,
): AssetSearchResult[] => {
  const lowered = keyword.toLowerCase()
  const results: AssetSearchResult[] = []
  for (const asset of scanAssets(root).assets) {
    if (asset.kind !== kind) continue
    const { metadata, body } = frontmatterAndBody(asset.content)
    const name = typeof metadata.name === 'string' && metadata.name
      ? metadata.name
      : path.basename(asset.path).replace(/\.md$/, '')
    const summary = typeof metadata.summary === 'string'
      ? metadata.summary
      : typeof metadata.description === 'string'
        ? metadata.description
        : ''
    const searchable = kind === 'workflows' ? `${name}\n${summary}` : body
    // knowledge search 的既有契约是只检索正文；其它种类在索引不可用时保持
    // loader 的 name/summary 过滤能力，避免关闭索引后搜索结果突然变少。
    const matched = kind === 'knowledges'
      ? body.toLowerCase().includes(lowered)
      : name.toLowerCase().includes(lowered)
        || summary.toLowerCase().includes(lowered)
        || searchable.toLowerCase().includes(lowered)
    if (!matched) continue
    const matches = findMatches(searchable, keyword, context)
    results.push({
      path: kind === 'knowledges' ? asset.path.replace(/^knowledges\//, '') : asset.path,
      name,
      metadata,
      summary,
      matches: matches.length > 0 ? matches : [{ line: 1, text: name, before: [], after: [] }],
    })
  }
  results.sort((a, b) => b.matches.length - a.matches.length || a.path.localeCompare(b.path))
  return results.slice(0, top)
}

/**
 * CLI 在既有命名空间下执行搜索的统一入口。
 * 索引关闭/暂不可用/自动同步失败且无旧库时回落 direct scan；任何回落与 stale 都显式返回。
 */
export function searchAssetsFromIndex(options: SearchAssetsFromIndexOptions): SearchAssetsFromIndexResult {
  const top = normalizedTop(options.top)
  const context = normalizedContext(options.context)
  if (!options.query || !options.query.trim() || top === 0) {
    return { results: [], source: 'direct', stale: false, synced: false, warning: null }
  }
  const prepared = prepareAssetIndexQuery({
    root: options.root,
    userDataDir: options.userDataDir,
    noSync: options.noSync,
    now: options.now,
  })
  if (prepared.indexAvailable) {
    const dbPath = resolveAssetIndexDbPath(options.userDataDir, options.root)
    if (options.kind === 'knowledges') {
      // 旧 knowledge search 对所有命中按 matches 数排序后再取 top；这里保留同一语义，
      // 不复用桌面分页的 path 排序，避免同名关键词下 CLI 结果集发生变化。
      const results = searchAssets(dbPath, options.kind, options.query, { bodyOnly: true })
        .map((item) => toResultFromIndexItem(options.kind, item, options.query, context))
        .sort((a, b) => b.matches.length - a.matches.length || a.path.localeCompare(b.path))
        .slice(0, top)
      return {
        results,
        source: 'index',
        stale: prepared.stale,
        synced: prepared.synced,
        warning: prepared.warning,
      }
    }
    const page = searchAssetsPage(dbPath, options.kind, options.query, {
      limit: top,
    })
    return {
      results: page.items.map((item) => toResultFromIndexItem(options.kind, item, options.query, context)),
      source: 'index',
      stale: prepared.stale,
      synced: prepared.synced,
      warning: prepared.warning,
    }
  }
  const reason = !prepared.config.enabled ? '索引已关闭，已回落直读' : '索引不可用，已回落直读'
  process.stderr.write(`提示: ${reason}\n`)
  return {
    results: directSearch(options.root, options.kind, options.query, top, context),
    source: 'direct',
    stale: prepared.stale,
    synced: prepared.synced,
    warning: prepared.warning ?? reason,
  }
}
