// 技能草稿（会话内）纯函数：与工作流编辑器同模型——弹窗里所有操作只改内存草稿，
// 点「保存」才把 SKILL.md 与全部资源文件一次性交给 saveAsset（一次入队/一次落盘）。
import type { SkillResource } from '../types'
import { buildSkillMarkdown } from '../../electron/core/frontmatter-patch'

export type SkillResourceType = 'scripts' | 'references' | 'examples'

export interface SkillDraftFile {
  name: string
  content: string
}

export type SkillDraftResources = Record<SkillResourceType, SkillDraftFile[]>

export const SKILL_RESOURCE_TYPES: SkillResourceType[] = ['scripts', 'references', 'examples']

// 资产写入用的文件项（与 electron/core/asset-write.ts 的 QueueFile 同形）
export interface SkillAssetFile {
  relPath: string
  content: string
}

export interface SkillDraftInput {
  name: string
  description: string
  content: string
  resources: SkillDraftResources
  source: 'create' | 'update'
}

export const emptySkillDraftResources = (): SkillDraftResources => ({
  scripts: [],
  references: [],
  examples: [],
})

// 从读到的文件列表构造草稿（磁盘内容 → 内存副本）
export const toSkillDraftResources = (
  loaded: Partial<Record<SkillResourceType, Array<{ name: string; content?: string }>>>,
): SkillDraftResources => {
  const out = emptySkillDraftResources()
  for (const type of SKILL_RESOURCE_TYPES) {
    out[type] = (loaded[type] || []).map((file) => ({ name: file.name, content: file.content || '' }))
  }
  return out
}

// 新增/覆盖草稿里的一个文件（同名视为编辑）
export const upsertSkillDraftFile = (
  resources: SkillDraftResources,
  type: SkillResourceType,
  name: string,
  content: string,
): SkillDraftResources => {
  const list = resources[type] || []
  const exists = list.some((file) => file.name === name)
  return {
    ...resources,
    [type]: exists
      ? list.map((file) => (file.name === name ? { name, content } : file))
      : [...list, { name, content }],
  }
}

export const removeSkillDraftFile = (
  resources: SkillDraftResources,
  type: SkillResourceType,
  name: string,
): SkillDraftResources => ({
  ...resources,
  [type]: (resources[type] || []).filter((file) => file.name !== name),
})

// 草稿 → 供组件展示的资源项（复用 SkillResource 形状）
export const toSkillResources = (
  resources: SkillDraftResources,
  type: SkillResourceType,
): SkillResource[] =>
  (resources[type] || []).map((file) => ({
    name: file.name,
    path: `${type}/${file.name}`,
    type,
    content: file.content,
  }))

// SKILL.md 的序列化口径在 electron/core/frontmatter-patch（与 CLI create / update、桌面端新建 IPC 同一实现）：
// 正文段落走 renderBodyBlock，否则桌面端存一次、CLI 再存一次就会因尾换行差异产生一条空快照。
export { buildSkillMarkdown } from '../../electron/core/frontmatter-patch'

// 草稿 → 一次 saveAsset 的完整文件清单：SKILL.md + 全部脚本/参考/示例
export const buildSkillAssetFiles = (
  input: Pick<SkillDraftInput, 'name' | 'description' | 'content' | 'resources'>,
): SkillAssetFile[] => {
  const files: SkillAssetFile[] = [
    { relPath: 'SKILL.md', content: buildSkillMarkdown(input.name, input.description, input.content) },
  ]
  for (const type of SKILL_RESOURCE_TYPES) {
    for (const file of input.resources[type] || []) {
      files.push({ relPath: `${type}/${file.name}`, content: file.content })
    }
  }
  return files
}