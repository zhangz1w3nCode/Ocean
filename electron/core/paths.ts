import * as path from 'node:path'

export const ASSET_KINDS = [
  'knowledges',
  'nodes',
  'tasks',
  'workflows',
  'resources',
  'codebases',
  'skills',
  'agents',
] as const

const ASSET_KIND_SET: ReadonlySet<string> = new Set(ASSET_KINDS)

/**
 * 代码内部读写资产目录用：<root>/.ocean/<kind>
 */
export function assetDir(root: string, kind: string): string {
  if (!ASSET_KIND_SET.has(kind)) {
    throw new Error(`未知资产类型: ${kind}`)
  }
  return path.join(root, '.ocean', kind)
}

/**
 * 解析文件内的资产引用。
 * 同时接受去点（nodes/x.md）与带点（.nodes/x.md）两种写法，
 * 统一映射到 <root>/.ocean/<kind>/...；非资产路径原样拼接。
 * 另外兼容旧版桌面端生成的 .pi/agents、.claude/skills 等前缀。
 */
export function resolveAssetRef(root: string, refPath: string): string {
  // 旧版桌面端把 agents/skills 写在 .pi/ 或 .claude/ 下，迁移后资产统一在 .ocean/。
  // .pi/SYSTEM.md 这类 harness 自身配置不在此列，会落到下面的通用分支原样返回。
  const legacy = /^\.?(?:pi|claude)[/\\](agents|skills)[/\\](.+)$/i.exec(refPath)
  if (legacy) {
    return path.join(root, '.ocean', legacy[1].toLowerCase(), legacy[2])
  }

  const m = /^\.?([a-zA-Z]+)[/\\](.+)$/.exec(refPath)
  if (m && ASSET_KIND_SET.has(m[1])) {
    return path.join(root, '.ocean', m[1], m[2])
  }
  return path.join(root, refPath)
}