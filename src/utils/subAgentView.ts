import { Document } from 'yaml'
import type { AssetRoot } from '../types'

export type Side = 'pi' | 'claude' | 'codex'

const SHARED_KEYS = ['name', 'description'] as const
// 顺序决定序列化时的来源块顺序；codex 追加在末尾，避免重排既有 pi/claude 块。
const SIDE_KEYS = ['pi', 'claude', 'codex'] as const

export const assetRootToSide = (root: AssetRoot): Side => {
  if (root === 'pi') return 'pi'
  if (root === 'codex') return 'codex'
  return 'claude'
}

// pi 与 codex 共享「自由模型输入、无默认 model/color、扁平存量视为本侧」的编辑体验；
// 注意 codex 的字段白名单更窄（只写 model），由 electron/core/agent.ts 负责收窄。
export const isPiLikeSide = (side: Side): boolean => side !== 'claude'

export interface ComposedAgentView {
  shared: Record<string, unknown>
  own: Record<string, unknown>
  nested: boolean
}

export function isNestedDoc(obj: Record<string, unknown>): boolean {
  for (const key of SIDE_KEYS) {
    const value = obj[key]
    if (value && typeof value === 'object' && !Array.isArray(value)) return true
  }
  return false
}

export function composeAgentView(
  metadata: Record<string, unknown>,
  side: Side,
): ComposedAgentView {
  const shared: Record<string, unknown> = {}
  for (const key of SHARED_KEYS) {
    if (key in metadata) shared[key] = metadata[key]
  }

  if (isNestedDoc(metadata)) {
    const block = metadata[side]
    const own = block && typeof block === 'object' && !Array.isArray(block)
      ? { ...(block as Record<string, unknown>) }
      : {}
    return { shared, own, nested: true }
  }

  const own: Record<string, unknown> = {}
  if (isPiLikeSide(side)) {
    for (const [key, value] of Object.entries(metadata)) {
      if (!(SHARED_KEYS as readonly string[]).includes(key)) own[key] = value
    }
  }
  return { shared, own, nested: false }
}

export function buildSubAgentMarkdown(
  doc: Record<string, unknown>,
  side: Side,
  edited: { name: string; description: string; own: Record<string, unknown> },
  body: string,
): string {
  const yamlDoc = new Document({})

  if (isNestedDoc(doc)) {
    yamlDoc.set('name', edited.name)
    yamlDoc.set('description', edited.description)

    // 保留未知顶层键：name/description 由 edited 提供，侧块单独重建，
    // 其余顶层键（如 version）必须原样带过，否则保存即静默丢失。
    for (const [key, value] of Object.entries(doc)) {
      if ((SIDE_KEYS as readonly string[]).includes(key)) continue
      if ((SHARED_KEYS as readonly string[]).includes(key)) continue
      yamlDoc.set(key, value)
    }

    // 侧块整体重建以保住嵌套结构与顺序；此后只对当前侧做字段级写入。
    for (const s of SIDE_KEYS) {
      if (doc[s] !== undefined) yamlDoc.set(s, yamlDoc.createNode(doc[s]))
    }
    for (const [key, value] of Object.entries(edited.own)) {
      yamlDoc.setIn([side, key], value)
    }
  } else {
    for (const [key, value] of Object.entries(doc)) {
      yamlDoc.set(key, value)
    }
    yamlDoc.set('name', edited.name)
    yamlDoc.set('description', edited.description)
    if (isPiLikeSide(side)) {
      for (const [key, value] of Object.entries(edited.own)) {
        yamlDoc.set(key, value)
      }
    }
  }

  return `---\n${yamlDoc.toString().trimEnd()}\n---\n\n${body}`
}

/**
 * 生成 sub-agent Markdown：以原始 frontmatter 为基座，只更新被编辑的字段。
 *
 * 公共内容只有 name/description/body；model、color、tools 等全部是侧专有字段，
 * 因此保存时必须与读取保持对称——拒绝写某侧，就不应展示该侧。
 */
export function generateSubAgentMarkdown(
  edited: { name: string; description: string; model: string; color: string },
  rawFrontmatter: Record<string, any> | undefined,
  content: string,
  side: Side,
): string {
  // model 是展示用元信息，没有「默认模型」：空值不写，也不拿 haiku 兜底（pi/codex 侧 haiku 无意义）。
  // 空值 = 不写入 → 嵌套基座里已有的 model 原样保留（update 不覆盖），新建则整段不出现 model 键。
  const model = typeof edited.model === 'string' ? edited.model.trim() : ''
  const own: Record<string, unknown> = {}
  if (model) own.model = model

  if (side === 'pi') {
    // pi 不主动添加 color，仅在基座已有 color 时跟随编辑（扁平顶层或嵌套 pi 块皆可）
    const sideBlock = rawFrontmatter?.[side]
    const hasSideColor =
      (sideBlock && typeof sideBlock === 'object' && !Array.isArray(sideBlock) && 'color' in sideBlock) ||
      (rawFrontmatter != null && 'color' in rawFrontmatter)
    if (hasSideColor) own.color = edited.color
  } else if (side === 'claude') {
    own.color = edited.color || 'blue'
  }
  // codex：color 不是 Codex agent role 字段。既不新增，也不改写；
  // 既有的 color 由 buildSubAgentMarkdown 原样保留（未知字段保留策略）。

  // 新建 agent（无原始 frontmatter）时预置嵌套基座：空基座会被 isNestedDoc 判为扁平，
  // 而扁平分支只在 pi-like 侧写专有字段，导致 claude 侧新建时 model/color 丢失。
  // 预置 [side] 块使新建一律生成嵌套格式，与 core 侧 create 行为一致。
  const isNew = !rawFrontmatter || Object.keys(rawFrontmatter).length === 0
  const base: Record<string, any> = isNew
    ? { name: edited.name, description: edited.description, [side]: {} }
    : rawFrontmatter!

  // 归一化 body 前导换行：buildSubAgentMarkdown 固定输出 '---\n...\n---\n\n' 分隔，
  // 而 parseSubAgentFrontmatter 会把紧随 '---\n' 的第一个 '\n' 算进 body，
  // 不归一化会导致每次保存累积一个空行。
  return buildSubAgentMarkdown(
    base,
    side,
    { name: edited.name, description: edited.description, own },
    content.replace(/^\n+/, ''),
  )
}
