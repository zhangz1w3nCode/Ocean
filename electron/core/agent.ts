import * as fs from 'node:fs'
import * as path from 'node:path'
import { Document } from 'yaml'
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
  const { fields } = parseFrontmatter(raw)
  if (opts?.description !== undefined) fields.description = opts.description
  if (opts?.model) fields.model = opts.model
  if (opts?.color) fields.color = opts.color
  if (opts?.tools !== undefined) fields.tools = opts.tools
  if (opts?.systemPromptMode) fields.systemPromptMode = opts.systemPromptMode
  if (opts?.inheritProjectContext !== undefined) fields.inheritProjectContext = String(opts.inheritProjectContext)
  if (opts?.inheritSkills !== undefined) fields.inheritSkills = String(opts.inheritSkills)
  const updated = buildFrontmatter(fields, content)
  fs.writeFileSync(filePath, updated, 'utf-8')
}

export function del(root: string, name: string): void {
  const filePath = path.join(dir(root), `${name}.md`)
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
}

// --- frontmatter helpers ---

function parseFrontmatter(raw: string): { fields: Record<string, string>, body: string } {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!match) return { fields: {}, body: raw }
  const block = match[1]
  const body = match[2] || ''
  const fields: Record<string, string> = {}
  for (const line of block.split('\n')) {
    const idx = line.indexOf(':')
    if (idx > 0) {
      const key = line.substring(0, idx).trim()
      const val = line.substring(idx + 1).trim()
      if (key) fields[key] = val
    }
  }
  return { fields, body }
}

function buildFrontmatter(fields: Record<string, string>, body: string): string {
  let fm = '---\n'
  for (const [key, val] of Object.entries(fields)) {
    fm += `${key}: ${val}\n`
  }
  fm += `---\n\n${body}\n`
  return fm
}
