import * as fs from 'node:fs'
import * as path from 'node:path'
import { assetDir } from './paths'
import { type SaveAssetResult, assertSaved, saveAsset } from './asset-write'
import { readAssetTextForUpdate } from './review-git'
import { patchFrontmatter, renderBodyBlock } from './frontmatter-patch'
import type { ReferenceRelationOverrides } from './reference'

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

export function create(root: string, name: string, content: string, opts?: {
  type?: string
  description?: string
  relationOverrides?: ReferenceRelationOverrides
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
    relationOverrides: opts?.relationOverrides,
  }))
}

export function update(root: string, name: string, content: string | null, opts?: {
  type?: string
  description?: string
  relationOverrides?: ReferenceRelationOverrides
}): SaveAssetResult {
  const filePath = path.join(dir(root), `${name}.md`)
  // 现有内容底稿：托管态优先读 HEAD（已通过版本），HEAD 不存在时回退磁盘（拷进来还没通过的新资产）
  const raw = readAssetTextForUpdate(root, 'resources', name, `${name}.md`, filePath)
  if (raw === null) throw new Error(`资源不存在: ${name}`)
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
    relationOverrides: opts?.relationOverrides,
  }))
}

export function del(root: string, name: string): void {
  const filePath = path.join(dir(root), `${name}.md`)
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
}
