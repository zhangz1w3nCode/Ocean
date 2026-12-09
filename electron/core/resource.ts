import * as fs from 'node:fs'
import * as path from 'node:path'
import { assetDir } from './paths'
import { type SaveAssetResult, assertSaved, saveAsset } from './asset-write'
import { alignToBranchHead, isManaged } from './review-git'
import { patchFrontmatter, renderBodyBlock } from './frontmatter-patch'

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
  // 正文段落与 update 侧共用 renderBodyBlock（尾换行归一，create/update 逐字节一致）
  fm += `---\n\n${renderBodyBlock(content)}`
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
  // 字段级补丁：嵌套映射、块标量、注释、键序都按原文保留（content === null 时正文也逐字节不变）
  const patch: Record<string, string | undefined> = {}
  if (opts?.type) patch.type = opts.type
  if (opts?.description) patch.description = opts.description
  const updated = patchFrontmatter(raw, patch, content === null ? undefined : { body: content })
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
