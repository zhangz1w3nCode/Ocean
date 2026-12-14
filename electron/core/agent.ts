import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseDocument, Document } from 'yaml'
import { resolveAssetDir } from './executor'
import { assetDir } from './paths'
import { type SaveAssetResult, assertSaved, saveAsset } from './asset-write'
import { alignToBranchHead, isManaged } from './review-git'
import { renderBodyBlock } from './frontmatter-patch'

export function dir(root: string): string {
  return assetDir(root, 'agents')
}

type Side = 'pi' | 'claude'

const SHARED_KEYS = ['name', 'description'] as const

export function currentSide(root: string): Side {
  return resolveAssetDir(root) === '.pi' ? 'pi' : 'claude'
}

export function splitRaw(raw: string): { fm: string | null; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!m) return { fm: null, body: raw }
  return { fm: m[1], body: m[2] ?? '' }
}

/**
 * 正文归一化的**唯一实现**在 frontmatter-patch.ts（normalizeBody / renderBodyBlock）：
 * create 与 update 必须共用同一口径，否则「同内容再保存」会被判为有差异。
 * 这里仅再导出，保留既有调用方（测试等）的 import 路径。
 */
export { normalizeBody } from './frontmatter-patch'

// 智能体文件正文模板：frontmatter + 归一化后的正文（正文段落与 patchFrontmatter 的 body 选项同一实现）
function renderAgentFile(doc: Document, content: string): string {
  return `---\n${doc.toString().trimEnd()}\n---\n\n${renderBodyBlock(content)}`
}

// 托管开启时先对齐 HEAD：读到的编辑基线必须等于托管分支最新（D3）
function ensureBaseline(root: string): void {
  if (!isManaged(root)) return
  const aligned = alignToBranchHead(root)
  if (!aligned.success) throw new Error(aligned.error || '无法对齐托管分支 HEAD')
}

export function isNestedDoc(obj: Record<string, unknown>): boolean {
  for (const k of ['pi', 'claude']) {
    const v = obj[k]
    if (v && typeof v === 'object' && !Array.isArray(v)) return true
  }
  return false
}

export function list(root: string): string[] {
  const d = dir(root)
  if (!fs.existsSync(d)) return []
  return fs.readdirSync(d)
    .filter(f => f.endsWith('.md'))
    .map(f => f.replace(/\.md$/, ''))
    .sort()
}

export function read(root: string, name: string): string {
  const filePath = path.join(dir(root), `${name}.md`)
  return fs.readFileSync(filePath, 'utf-8')
}

export interface ComposedAgent {
  shared: Record<string, unknown>
  own: Record<string, unknown>
  body: string
  nested: boolean
}

export function readComposed(root: string, name: string): ComposedAgent {
  const raw = read(root, name)
  const { fm, body } = splitRaw(raw)
  if (fm === null) {
    return { shared: {}, own: {}, body: raw, nested: false }
  }

  const obj = (parseDocument(fm).toJS() ?? {}) as Record<string, unknown>
  const shared: Record<string, unknown> = {}
  for (const key of SHARED_KEYS) {
    if (key in obj) shared[key] = obj[key]
  }

  if (isNestedDoc(obj)) {
    const side = currentSide(root)
    const block = obj[side]
    const own = block && typeof block === 'object' && !Array.isArray(block)
      ? { ...(block as Record<string, unknown>) }
      : {}
    return { shared, own, body, nested: true }
  }

  const own: Record<string, unknown> = {}
  if (currentSide(root) === 'pi') {
    for (const [key, value] of Object.entries(obj)) {
      if (!(SHARED_KEYS as readonly string[]).includes(key)) own[key] = value
    }
  }
  return { shared, own, body, nested: false }
}

export function create(root: string, name: string, content: string, opts?: {
  description?: string
  model?: string
  color?: string
  tools?: string
  systemPromptMode?: string
  inheritProjectContext?: boolean
  inheritSkills?: boolean
}): SaveAssetResult {
  const filePath = path.join(dir(root), `${name}.md`)
  if (fs.existsSync(filePath)) throw new Error(`智能体已存在: ${name}`)

  const side = currentSide(root)
  const doc = new Document({})
  doc.set('name', name)
  if (opts?.description) doc.set('description', opts.description)

  const own: Record<string, unknown> = {}
  // model 是展示用元信息，缺省值按侧区分——以 currentSide(root) 判定，不信任调用方传的是哪一侧：
  //   pi     —— 自由填写、没有默认模型：有值才写，不给就不出现 model 键（不能把 haiku 写进 pi 侧）
  //   claude —— haiku/sonnet/opus 三选一的真实维度，缺省 haiku（存量智能体与详情徽章都依赖它）
  const model = typeof opts?.model === 'string' ? opts.model.trim() : ''
  if (model) own.model = model
  else if (side === 'claude') own.model = 'haiku'
  own.systemPromptMode = opts?.systemPromptMode || 'inherit'
  if (opts?.color) own.color = opts.color
  else if (side === 'claude') own.color = 'blue'
  if (opts?.tools) own.tools = opts.tools
  if (opts?.inheritProjectContext) own.inheritProjectContext = true
  if (opts?.inheritSkills) own.inheritSkills = true

  doc.set(side, own)

  return assertSaved(saveAsset(root, {
    kind: 'agents',
    name,
    files: [{ relPath: `${name}.md`, content: renderAgentFile(doc, content) }],
    source: 'create',
  }))
}

export function update(root: string, name: string, content: string | null, opts?: {
  description?: string
  model?: string
  color?: string
  tools?: string
  systemPromptMode?: string
  inheritProjectContext?: boolean
  inheritSkills?: boolean
}): SaveAssetResult {
  ensureBaseline(root)
  const filePath = path.join(dir(root), `${name}.md`)
  if (!fs.existsSync(filePath)) throw new Error(`智能体不存在: ${name}`)

  const raw = fs.readFileSync(filePath, 'utf-8')
  const { fm, body } = splitRaw(raw)
  if (fm === null) {
    // 没有 frontmatter 的存量文件：保持原样，只允许整体替换正文
    if (content === null) return { success: true, queued: false }
    return assertSaved(saveAsset(root, {
      kind: 'agents',
      name,
      files: [{ relPath: `${name}.md`, content }],
      source: 'update',
    }))
  }

  const doc = parseDocument(fm)
  const obj = (doc.toJS() ?? {}) as Record<string, unknown>
  const side = currentSide(root)

  if (opts?.description) doc.set('description', opts.description)

  // update 两侧同口径：空串/纯空白视为「未提供」，不覆盖文件里已有的 model（与 description 传空不覆盖一致）。
  // claude 侧的缺省 haiku 只在 create 时给，update 不替用户补写。
  const model = typeof opts?.model === 'string' && opts.model.trim() ? opts.model.trim() : undefined

  if (isNestedDoc(obj)) {
    const setOwn = (key: string, value: unknown) => {
      if (value !== undefined) doc.setIn([side, key], value)
    }
    setOwn('model', model)
    setOwn('color', opts?.color)
    setOwn('tools', opts?.tools)
    setOwn('systemPromptMode', opts?.systemPromptMode)
    setOwn('inheritProjectContext', opts?.inheritProjectContext)
    setOwn('inheritSkills', opts?.inheritSkills)
  } else if (side === 'pi') {
    if (model !== undefined) doc.set('model', model)
    if (opts?.color !== undefined) doc.set('color', opts.color)
    if (opts?.tools !== undefined) doc.set('tools', opts.tools)
    if (opts?.systemPromptMode !== undefined) doc.set('systemPromptMode', opts.systemPromptMode)
    if (opts?.inheritProjectContext !== undefined) {
      doc.set('inheritProjectContext', opts.inheritProjectContext)
    }
    if (opts?.inheritSkills !== undefined) doc.set('inheritSkills', opts.inheritSkills)
  }

  return assertSaved(saveAsset(root, {
    kind: 'agents',
    name,
    files: [{ relPath: `${name}.md`, content: renderAgentFile(doc, content === null ? body : content) }],
    source: 'update',
  }))
}

export function del(root: string, name: string): void {
  const filePath = path.join(dir(root), `${name}.md`)
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
}
