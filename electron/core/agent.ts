import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseDocument, Document } from 'yaml'
import { resolveAssetDir } from './executor'
import { assetDir } from './paths'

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
 * 归一化正文首尾换行。
 *
 * 写盘模板固定是 `---\n<fm>\n---\n\n<body>\n`，而 splitRaw 的 `\r?\n?` 只吃掉一个换行，
 * 读回来的 body 会带前后各一个换行（`\n正文\n`）。若把读到的 body 原样写回，
 * 每轮往返都会多一层空行：CLI `read` → `update` 就是这条路径。
 * 写入前统一削掉首尾换行，读-写往返才能稳定。
 */
export function normalizeBody(content: string): string {
  return content.replace(/^\n+/, '').replace(/\n+$/, '')
}

function writeAgentFile(filePath: string, doc: Document, content: string): void {
  fs.writeFileSync(filePath, `---\n${doc.toString().trimEnd()}\n---\n\n${normalizeBody(content)}\n`, 'utf-8')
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
}): void {
  const d = dir(root)
  const filePath = path.join(d, `${name}.md`)
  if (fs.existsSync(filePath)) throw new Error(`智能体已存在: ${name}`)

  const side = currentSide(root)
  const doc = new Document({})
  doc.set('name', name)
  if (opts?.description) doc.set('description', opts.description)

  const own: Record<string, unknown> = {}
  own.model = opts?.model || 'haiku'
  own.systemPromptMode = opts?.systemPromptMode || 'inherit'
  if (opts?.color) own.color = opts.color
  else if (side === 'claude') own.color = 'blue'
  if (opts?.tools) own.tools = opts.tools
  if (opts?.inheritProjectContext) own.inheritProjectContext = true
  if (opts?.inheritSkills) own.inheritSkills = true

  doc.set(side, own)

  fs.mkdirSync(d, { recursive: true })
  writeAgentFile(filePath, doc, content)
}

export function update(root: string, name: string, content: string | null, opts?: {
  description?: string
  model?: string
  color?: string
  tools?: string
  systemPromptMode?: string
  inheritProjectContext?: boolean
  inheritSkills?: boolean
}): void {
  const filePath = path.join(dir(root), `${name}.md`)
  if (!fs.existsSync(filePath)) throw new Error(`智能体不存在: ${name}`)

  const raw = fs.readFileSync(filePath, 'utf-8')
  const { fm, body } = splitRaw(raw)
  if (fm === null) {
    if (content !== null) fs.writeFileSync(filePath, content, 'utf-8')
    return
  }

  const doc = parseDocument(fm)
  const obj = (doc.toJS() ?? {}) as Record<string, unknown>
  const side = currentSide(root)

  if (opts?.description) doc.set('description', opts.description)

  if (isNestedDoc(obj)) {
    const setOwn = (key: string, value: unknown) => {
      if (value !== undefined) doc.setIn([side, key], value)
    }
    setOwn('model', opts?.model)
    setOwn('color', opts?.color)
    setOwn('tools', opts?.tools)
    setOwn('systemPromptMode', opts?.systemPromptMode)
    setOwn('inheritProjectContext', opts?.inheritProjectContext)
    setOwn('inheritSkills', opts?.inheritSkills)
  } else if (side === 'pi') {
    if (opts?.model !== undefined) doc.set('model', opts.model)
    if (opts?.color !== undefined) doc.set('color', opts.color)
    if (opts?.tools !== undefined) doc.set('tools', opts.tools)
    if (opts?.systemPromptMode !== undefined) doc.set('systemPromptMode', opts.systemPromptMode)
    if (opts?.inheritProjectContext !== undefined) {
      doc.set('inheritProjectContext', opts.inheritProjectContext)
    }
    if (opts?.inheritSkills !== undefined) doc.set('inheritSkills', opts.inheritSkills)
  }

  fs.writeFileSync(filePath, `---\n${doc.toString().trimEnd()}\n---\n\n${normalizeBody(content === null ? body : content)}\n`, 'utf-8')
}

export function del(root: string, name: string): void {
  const filePath = path.join(dir(root), `${name}.md`)
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
}
