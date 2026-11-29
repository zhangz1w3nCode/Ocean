import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseDocument, Document } from 'yaml'
import { resolveAssetDir } from './executor'

export function dir(root: string): string {
  return path.join(root, resolveAssetDir(root), 'agents')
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
  fs.writeFileSync(filePath, `---\n${doc.toString().trimEnd()}\n---\n\n${content}\n`, 'utf-8')
}

export function update(root: string, name: string, content: string, opts?: {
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
  const { fm } = splitRaw(raw)
  if (fm === null) {
    fs.writeFileSync(filePath, content, 'utf-8')
    return
  }

  const doc = parseDocument(fm)
  const obj = (doc.toJS() ?? {}) as Record<string, unknown>
  const side = currentSide(root)

  if (opts?.description !== undefined) doc.set('description', opts.description)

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
    if (opts?.model) doc.set('model', opts.model)
    if (opts?.color) doc.set('color', opts.color)
    if (opts?.tools !== undefined) doc.set('tools', opts.tools)
    if (opts?.systemPromptMode) doc.set('systemPromptMode', opts.systemPromptMode)
    if (opts?.inheritProjectContext !== undefined) {
      doc.set('inheritProjectContext', opts.inheritProjectContext)
    }
    if (opts?.inheritSkills !== undefined) doc.set('inheritSkills', opts.inheritSkills)
  }

  fs.writeFileSync(filePath, `---\n${doc.toString().trimEnd()}\n---\n\n${content}\n`, 'utf-8')
}

export function del(root: string, name: string): void {
  const filePath = path.join(dir(root), `${name}.md`)
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
}
