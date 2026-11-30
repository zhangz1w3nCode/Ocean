import * as fs from 'node:fs'
import * as path from 'node:path'
import { assetDir } from './paths'
import { type SaveAssetResult, assertSaved, saveAsset } from './asset-write'
import { alignToBranchHead, isManaged } from './review-git'

export function dir(root: string): string {
  return assetDir(root, 'resources')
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

// 托管开启时先对齐 HEAD：读到的编辑基线必须等于托管分支最新（D3）
function ensureBaseline(root: string): void {
  if (!isManaged(root)) return
  const aligned = alignToBranchHead(root)
  if (!aligned.success) throw new Error(aligned.error || '无法对齐托管分支 HEAD')
}

export function create(root: string, name: string, content: string, opts?: {
  type?: string
  description?: string
}): SaveAssetResult {
  const filePath = path.join(dir(root), `${name}.md`)
  if (fs.existsSync(filePath)) throw new Error(`资源已存在: ${name}`)
  const type = opts?.type || 'rule'
  const id = `${name}-${Date.now()}`
  let fm = `---\nid: ${id}\ntype: ${type}\n`
  if (opts?.description) fm += `description: ${opts.description}\n`
  fm += `---\n\n${content}\n`
  return assertSaved(saveAsset(root, {
    kind: 'resources',
    name,
    files: [{ relPath: `${name}.md`, content: fm }],
    source: 'create',
  }))
}

export function update(root: string, name: string, content: string | null, opts?: {
  type?: string
  description?: string
}): SaveAssetResult {
  ensureBaseline(root)
  const filePath = path.join(dir(root), `${name}.md`)
  if (!fs.existsSync(filePath)) throw new Error(`资源不存在: ${name}`)
  const raw = fs.readFileSync(filePath, 'utf-8')
  const { fields, body } = parseFrontmatter(raw)
  if (opts?.type) fields.type = opts.type
  if (opts?.description) fields.description = opts.description
  const updated = buildFrontmatter(fields, content === null ? normalizeBody(body) : content)
  return assertSaved(saveAsset(root, {
    kind: 'resources',
    name,
    files: [{ relPath: `${name}.md`, content: updated }],
    source: 'update',
  }))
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

// 保留原正文时也需归一，否则每次更新会累积空行
function normalizeBody(body: string): string {
  return body.replace(/^\n+/, '').replace(/\n+$/, '')
}

function buildFrontmatter(fields: Record<string, string>, body: string): string {
  let fm = '---\n'
  for (const [key, val] of Object.entries(fields)) {
    fm += `${key}: ${val}\n`
  }
  fm += `---\n\n${body}\n`
  return fm
}
