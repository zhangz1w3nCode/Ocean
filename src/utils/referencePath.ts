import type { ReferenceCategory } from '../types'

/**
 * 可插入文档的资产类型，与引用选择器的七类 UI 分类一一对应。
 * 注意：reference frontmatter 只索引六类托管资产（nodes/resources/agents/skills/workflows/knowledges）；
 * codebases 可以插入正文，但不属于该索引，也没有 reference.type。
 */
export type ReferenceKind = ReferenceCategory

/**
 * 生成插入到文档里的引用路径。
 *
 * 资产目录统一在 `.ocean/` 下，引用写法去点（`nodes/x.md` 而非 `.nodes/x.md`），
 * `.ocean/` 前缀由主进程侧 `resolveAssetRef` 在读取时追加。
 * - 技能/工作流是目录型资产，具体项为 `skills/<name>` / `workflows/<name>`；
 * - 节点/资源/智能体/知识是文件型引用，带 `.md`；
 * - codebases 是目录引用，带尾斜杠；库引用是 `<kind>/`。
 */
export function buildReferencePath(kind: ReferenceKind, name: string, isLibrary: boolean): string {
  if (isLibrary) return `${kind}/`
  if (kind === 'codebases') return `${kind}/${name}/`
  return `${kind}/${name}.md`
}

/** 目录型资产引用：只保留 kind 前缀和资产名，供正文类型判定使用。 */
export function buildAssetDirRef(kind: 'skills' | 'workflows', name: string): string {
  return `${kind}/${name}`
}
