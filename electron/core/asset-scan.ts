import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  ASSET_KINDS,
  type AssetKind,
  isAssetKind,
  isDirKind,
  isSnapshotRelPath,
  isSnapshotTextFile,
  normalizeAssetNameForKind,
} from './review-paths'

export interface AssetDiskFile {
  // 相对 .ocean/ 的 POSIX 路径
  relPath: string
  kind: AssetKind
  abs: string
  // 符号链接只按链接本身处理，读取主文档时不会穿透到链接目标。
  symlink: boolean
}

export interface ScannedAsset {
  kind: AssetKind
  name: string
  // 主文档相对 .ocean/ 的 POSIX 路径，例如 nodes/a.md、skills/x/SKILL.md
  path: string
  content: string
  // 工作流 meta-data/flow.json 的原始内容；不存在时为 undefined。
  flowJson?: string
}

export interface AssetScanIssue {
  path: string
  error: string
}

export type AssetScanIgnoredReason = 'index' | 'symlink' | 'non-text' | 'outside-snapshot'

export interface AssetScanIgnored {
  path: string
  reason: AssetScanIgnoredReason
}

export interface AssetScan {
  root: string
  assets: ScannedAsset[]
  ignored: AssetScanIgnored[]
  issues: AssetScanIssue[]
}

// 资产主文件的仓库内路径 → { kind, name }；不是主文件返回 null。
// 约定：节点/资源/智能体/知识 = <kind>/<name>.md（知识可带子目录），
// 技能 = skills/<name>/SKILL.md，工作流 = workflows/<name>/WORKFLOW.md。
// 本函数从 review-sync 上提；审核同步与引用扫描必须共用这一份判定。
export function primaryAssetOf(relPath: string): { kind: AssetKind; name: string } | null {
  const segs = relPath.split('/').filter(Boolean)
  if (segs.length < 2) return null
  const kind = segs[0]
  if (!isAssetKind(kind)) return null
  if (isDirKind(kind)) {
    if (segs.length !== 3) return null
    const primary = kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md'
    if (segs[2] !== primary) return null
    const name = normalizeAssetNameForKind(kind, segs[1])
    return name ? { kind, name } : null
  }
  if (!segs[segs.length - 1].toLowerCase().endsWith('.md')) return null
  const name = segs.slice(1).join('/').replace(/\.md$/i, '')
  // 非知识类型不支持子目录（与 list()/normalizeAssetNameForKind 同一口径）
  if (!normalizeAssetNameForKind(kind, name)) return null
  return { kind, name }
}

/**
 * 六类资产目录下的全部文件（不含任何 .git 目录）。
 *
 * 从 review-sync 上提后保持原有行为：目录按名称排序；忽略目录、非文件项；
 * 符号链接保留为条目，但标记 symlink，避免后续扫描穿透到 .ocean 外部。
 */
export function walkAssetFiles(root: string): AssetDiskFile[] {
  const base = path.join(root, '.ocean')
  const out: AssetDiskFile[] = []
  const walk = (kind: AssetKind, dir: string): void => {
    let items: fs.Dirent[]
    try {
      items = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name === '.git') continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(kind, full)
        continue
      }
      if (!item.isFile() && !item.isSymbolicLink()) continue
      out.push({
        relPath: path.relative(base, full).split(path.sep).join('/'),
        kind,
        abs: full,
        symlink: item.isSymbolicLink(),
      })
    }
  }
  for (const kind of ASSET_KINDS) {
    const dir = path.join(base, kind)
    if (fs.existsSync(dir)) walk(kind, dir)
  }
  return out
}

/**
 * 全量扫描线上 .ocean/ 目录中的六类资产主文档。
 *
 * 这是引用图的读入口，读的是工作区磁盘内容而不是 git HEAD：
 * - review init / sync 针对用户刚复制或手改的资产生成 reference；
 * - 入向索引不落盘、不缓存，每次重新扫描。
 *
 * 单项读取失败只记入 issues，不阻断其它资产；符号链接不读取（避免越出 .ocean）。
 */
export function scanAssets(root: string, prewalkedFiles?: readonly AssetDiskFile[]): AssetScan {
  // 调用方已 walk 过时直接复用，避免对大目录重复遍历（P2-6）。
  const files: readonly AssetDiskFile[] = prewalkedFiles ?? walkAssetFiles(root)
  const assets: ScannedAsset[] = []
  const ignored: AssetScanIgnored[] = []
  const issues: AssetScanIssue[] = []

  for (const file of files) {
    const primary = primaryAssetOf(file.relPath)
    if (!primary) continue
    // 运行期 instance 段等不属于快照域；不能作为资产写入/图节点进入 sync。
    if (!isSnapshotRelPath(file.relPath)) {
      ignored.push({ path: file.relPath, reason: 'outside-snapshot' })
      continue
    }
    // 知识 INDEX.md 是生成索引，不是可被引用的知识资产。
    if (primary.kind === 'knowledges' && primary.name.toLowerCase() === 'index') {
      ignored.push({ path: file.relPath, reason: 'index' })
      continue
    }
    if (file.symlink) {
      ignored.push({ path: file.relPath, reason: 'symlink' })
      continue
    }
    if (!isSnapshotTextFile(file.relPath, file.abs)) {
      ignored.push({ path: file.relPath, reason: 'non-text' })
      continue
    }
    try {
      const content = fs.readFileSync(file.abs, 'utf-8')
      const asset: ScannedAsset = {
        kind: primary.kind,
        name: primary.name,
        path: file.relPath,
        content,
      }
      if (primary.kind === 'workflows') {
        const flowPath = `workflows/${primary.name}/meta-data/flow.json`
        const flowFile = files.find((candidate) => candidate.relPath === flowPath)
        if (flowFile && !flowFile.symlink) {
          try {
            asset.flowJson = fs.readFileSync(flowFile.abs, 'utf-8')
          } catch (e: any) {
            issues.push({ path: flowPath, error: e?.message ?? String(e) })
          }
        }
      }
      assets.push(asset)
    } catch (e: any) {
      issues.push({ path: file.relPath, error: e?.message ?? String(e) })
    }
  }

  assets.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  ignored.sort((a, b) => a.path.localeCompare(b.path) || a.reason.localeCompare(b.reason))
  issues.sort((a, b) => a.path.localeCompare(b.path))
  return { root, assets, ignored, issues }
}

export function assetNameIndex(scan: AssetScan): { skills: string[]; workflows: string[] } {
  return {
    skills: scan.assets.filter((asset) => asset.kind === 'skills').map((asset) => asset.name).sort(),
    workflows: scan.assets.filter((asset) => asset.kind === 'workflows').map((asset) => asset.name).sort(),
  }
}
