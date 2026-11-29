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
 */
export function resolveAssetRef(root: string, refPath: string): string {
  const m = /^\.?([a-zA-Z]+)[/\\](.+)$/.exec(refPath)
  if (m && ASSET_KIND_SET.has(m[1])) {
    return path.join(root, '.ocean', m[1], m[2])
  }
  return path.join(root, refPath)
}