import * as fs from 'node:fs'
import * as path from 'node:path'
import { assetDir } from './paths'
import { type SaveAssetResult, assertSaved, saveAsset } from './asset-write'
import { alignToBranchHead, isManaged } from './review-git'

export function baseDir(root: string): string {
  return assetDir(root, 'skills')
}

export function list(root: string): string[] {
  const d = baseDir(root)
  if (!fs.existsSync(d)) return []
  return fs.readdirSync(d, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => e.name)
    .sort()
}

export function read(root: string, name: string): string {
  const filePath = path.join(baseDir(root), name, 'SKILL.md')
  return fs.readFileSync(filePath, 'utf-8')
}

// 托管开启时先对齐 HEAD：读到的编辑基线必须等于托管分支最新（D3）
function ensureBaseline(root: string): void {
  if (!isManaged(root)) return
  const aligned = alignToBranchHead(root)
  if (!aligned.success) throw new Error(aligned.error || '无法对齐托管分支 HEAD')
}

export function create(root: string, name: string, content: string, description: string): SaveAssetResult {
  if (!description || !description.trim()) {
    throw new Error('技能描述为必填项（与 GUI ApplyModal.tsx:148 验证一致）')
  }
  const skillDir = path.join(baseDir(root), name)
  if (fs.existsSync(skillDir)) throw new Error(`技能目录已存在: ${name}`)

  const skillMd = `---\nname: ${name}\ndescription: ${description}\n---\n${content}\n`
  const res = assertSaved(saveAsset(root, {
    kind: 'skills',
    name,
    files: [{ relPath: 'SKILL.md', content: skillMd }],
    source: 'create',
  }))

  // 未托管时保持旧行为：建目录并补齐空的脚本/引用/示例目录
  if (!res.queued) {
    fs.mkdirSync(skillDir, { recursive: true })
    for (const subDir of ['scripts', 'references', 'examples']) {
      fs.mkdirSync(path.join(skillDir, subDir), { recursive: true })
    }
  }
  return res
}

export function update(root: string, name: string, content: string | null, opts?: {
  description?: string
}): SaveAssetResult {
  ensureBaseline(root)
  const filePath = path.join(baseDir(root), name, 'SKILL.md')
  if (!fs.existsSync(filePath)) throw new Error(`技能不存在: ${name}`)
  const raw = fs.readFileSync(filePath, 'utf-8')
  const { fields, body } = parseFrontmatter(raw)
  if (opts?.description) fields.description = opts.description
  const updated = buildFrontmatter(fields, content === null ? normalizeBody(body) : content)
  return assertSaved(saveAsset(root, {
    kind: 'skills',
    name,
    files: [{ relPath: 'SKILL.md', content: updated }],
    source: 'update',
  }))
}

export function del(root: string, name: string): void {
  const skillDir = path.join(baseDir(root), name)
  if (fs.existsSync(skillDir)) fs.rmSync(skillDir, { recursive: true, force: true })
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
  fm += `---\n${body}\n`
  return fm
}
