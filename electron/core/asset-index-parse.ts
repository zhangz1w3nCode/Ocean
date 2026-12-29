import { parse as parseYaml } from 'yaml'
import type { AssetKind } from './review-paths'

/**
 * 索引构建与索引查询共用的「读盘解析」纯函数。
 *
 * 这里的每个解析器都刻意复刻渲染层现有 loader 的行为（包括历史遗留的
 * 逐行 key:value 解析与 YAML 解析的差异），因为 PR2 要求索引返回的对象
 * 与旧 loader 逐字段同形。复刻点集中在本文件，查询侧只消费 meta JSON。
 */

export interface ParsedMarkdown {
  metadata: Record<string, unknown>
  body: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** YAML frontmatter；解析失败按「无 frontmatter」处理（与渲染层一致）。 */
export function parseYamlFrontmatter(content: string): ParsedMarkdown {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content)
  if (!match) return { metadata: {}, body: content }
  try {
    const parsed = parseYaml(match[1])
    return { metadata: isRecord(parsed) ? parsed : {}, body: match[2] }
  } catch {
    return { metadata: {}, body: match[2] }
  }
}

/** 节点 / 资源 / 技能的历史逐行解析（不做 YAML 语义，值保持字符串）。 */
export function parseLineFrontmatter(content: string): ParsedMarkdown {
  const normalized = content.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized)
  if (!match) return { metadata: {}, body: content }
  const metadata: Record<string, unknown> = {}
  for (const line of match[1].split('\n')) {
    const colonIndex = line.indexOf(':')
    if (colonIndex > 0) {
      metadata[line.slice(0, colonIndex).trim()] = line.slice(colonIndex + 1).trim()
    }
  }
  return { metadata, body: match[2] }
}

/** WORKFLOW.md frontmatter：loader 只认 id/name/description 三个前缀行。 */
export function parseWorkflowFrontmatter(content: string): {
  id: string
  name: string
  description: string
} {
  const match = /^---\n([\s\S]*?)\n---/.exec(content)
  const out = { id: '', name: '', description: '' }
  if (!match) return out
  for (const line of match[1].split('\n')) {
    if (line.startsWith('id:')) out.id = line.substring(3).trim()
    else if (line.startsWith('name:')) out.name = line.substring(5).trim()
    else if (line.startsWith('description:')) out.description = line.substring(12).trim()
  }
  return out
}

export type AgentSide = 'pi' | 'claude' | 'codex'

const SHARED_KEYS = ['name', 'description'] as const
const SIDE_KEYS = ['pi', 'claude', 'codex'] as const

export function isNestedAgentDoc(metadata: Record<string, unknown>): boolean {
  for (const key of SIDE_KEYS) {
    const value = metadata[key]
    if (value && typeof value === 'object' && !Array.isArray(value)) return true
  }
  return false
}

/** 与 src/utils/subAgentView.ts 的 composeAgentView 保持一致。 */
export function composeAgentViewLocal(
  metadata: Record<string, unknown>,
  side: AgentSide,
): { shared: Record<string, unknown>; own: Record<string, unknown>; nested: boolean } {
  const shared: Record<string, unknown> = {}
  for (const key of SHARED_KEYS) {
    if (key in metadata) shared[key] = metadata[key]
  }
  if (isNestedAgentDoc(metadata)) {
    const block = metadata[side]
    const own = block && typeof block === 'object' && !Array.isArray(block)
      ? { ...(block as Record<string, unknown>) }
      : {}
    return { shared, own, nested: true }
  }
  const own: Record<string, unknown> = {}
  if (side !== 'claude') {
    for (const [key, value] of Object.entries(metadata)) {
      if (!(SHARED_KEYS as readonly string[]).includes(key)) own[key] = value
    }
  }
  return { shared, own, nested: false }
}

export function normalizeAgentSide(value: unknown): AgentSide {
  if (value === 'pi' || value === 'codex') return value
  return 'claude'
}

export interface IndexedAssetView {
  /** 卡片/详情使用的正文（frontmatter 之后） */
  body: string
  /** 与 summary 字段分开保留的完整 metadata，用于逐字段还原对象 */
  metadata: Record<string, unknown>
  /** 旧页面过滤器实际搜索的文本（不含 name/body） */
  searchText: string
  /** 写入 contentless FTS body 列的文本 */
  ftsBody: string
  /** kind 专属附加数据（workflow flow.json / skill 资源列表） */
  extra?: Record<string, unknown>
}

const stringValue = (value: unknown): string => (typeof value === 'string' ? value : '')

/** 把一条扫描结果转成索引行需要的内容；解析规则与旧 loader 对齐。 */
export function buildIndexedAssetView(
  asset: { kind: AssetKind; name: string; path: string; content: string; flowJson?: string },
  options?: { skillResources?: Record<string, string[]> },
): IndexedAssetView {
  switch (asset.kind) {
    case 'agents': {
      const { metadata, body } = parseYamlFrontmatter(asset.content)
      return {
        body,
        metadata,
        // AgentFile.description = view.shared.description（顶层 description）
        searchText: stringValue(metadata.description),
        ftsBody: body,
      }
    }
    case 'nodes':
    case 'resources':
    case 'skills': {
      const { metadata, body } = parseLineFrontmatter(asset.content)
      const extra = asset.kind === 'skills'
        ? { skillResources: options?.skillResources ?? { scripts: [], references: [], examples: [] } }
        : undefined
      return {
        body,
        metadata,
        searchText: stringValue(metadata.description),
        ftsBody: body,
        extra,
      }
    }
    case 'knowledges': {
      const { metadata, body } = parseYamlFrontmatter(asset.content)
      const tags = Array.isArray(metadata.tags)
        ? metadata.tags.filter((tag): tag is string => typeof tag === 'string')
        : []
      const summary = stringValue(metadata.summary) || stringValue(metadata.description)
      const knowledgePath = asset.path.replace(/^knowledges\//, '').replace(/\.md$/i, '')
      const lastSlash = knowledgePath.lastIndexOf('/')
      const category = lastSlash > 0 ? knowledgePath.substring(0, lastSlash) : ''
      // filterKnowledgeFiles 搜索 name/summary/content/category/tags
      const searchText = [summary, category, ...tags].filter(Boolean).join('\n')
      return { body, metadata, searchText, ftsBody: body }
    }
    case 'workflows': {
      const { body } = parseLineFrontmatter(asset.content)
      const workflow = parseWorkflowFrontmatter(asset.content)
      const ftsBody = asset.flowJson ? `${body}\n${asset.flowJson}` : body
      return {
        body,
        metadata: { workflow },
        // WorkflowsPage 只按 name/description 过滤
        searchText: workflow.description,
        ftsBody,
        extra: { flowJson: asset.flowJson ?? '' },
      }
    }
    default:
      return { body: asset.content, metadata: {}, searchText: '', ftsBody: asset.content }
  }
}
