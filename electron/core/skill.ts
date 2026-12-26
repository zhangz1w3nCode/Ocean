import * as fs from 'node:fs'
import * as path from 'node:path'
import { assetDir } from './paths'
import { type SaveAssetResult, assertSaved, saveAsset } from './asset-write'
import { readAssetTextForUpdate } from './review-git'
import { buildSkillMarkdown, patchFrontmatter } from './frontmatter-patch'
import type { ReferenceRelationOverrides } from './reference'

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

export function create(root: string, name: string, content: string, description: string, opts?: {
  relationOverrides?: ReferenceRelationOverrides
}): SaveAssetResult {
  if (!description || !description.trim()) {
    throw new Error('技能描述为必填项（与 GUI ApplyModal.tsx:148 验证一致）')
  }
  const skillDir = path.join(baseDir(root), name)
  if (fs.existsSync(skillDir)) throw new Error(`技能目录已存在: ${name}`)

  // SKILL.md 与桌面端、CLI update 共用同一个序列化器（frontmatter-patch.buildSkillMarkdown）
  const skillMd = buildSkillMarkdown(name, description, content)
  const res = assertSaved(saveAsset(root, {
    kind: 'skills',
    name,
    files: [{ relPath: 'SKILL.md', content: skillMd }],
    source: 'create',
    relationOverrides: opts?.relationOverrides,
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
  relationOverrides?: ReferenceRelationOverrides
}): SaveAssetResult {
  const filePath = path.join(baseDir(root), name, 'SKILL.md')
  // 现有内容底稿：托管态优先读 HEAD（已通过版本），HEAD 不存在时回退磁盘（拷进来还没通过的新资产）
  const raw = readAssetTextForUpdate(root, 'skills', name, 'SKILL.md', filePath)
  if (raw === null) throw new Error(`技能不存在: ${name}`)
  // 字段级补丁：嵌套映射、块标量、注释、键序都按原文保留（content === null 时正文也逐字节不变）
  const patch: Record<string, string | undefined> = {}
  if (opts?.description) patch.description = opts.description
  const updated = patchFrontmatter(raw, patch, content === null ? undefined : { body: content })
  return assertSaved(saveAsset(root, {
    kind: 'skills',
    name,
    files: [{ relPath: 'SKILL.md', content: updated }],
    source: 'update',
    relationOverrides: opts?.relationOverrides,
  }))
}

export function del(root: string, name: string): void {
  const skillDir = path.join(baseDir(root), name)
  if (fs.existsSync(skillDir)) fs.rmSync(skillDir, { recursive: true, force: true })
}

// --- frontmatter helpers removed: 字段级补丁见 frontmatter-patch.ts ---
