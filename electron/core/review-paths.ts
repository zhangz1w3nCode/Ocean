import * as fs from 'node:fs'
import * as path from 'node:path'

// 六类资产类型：统一由 .ocean/.git 托管（tasks/codebases 等运行期目录不在其中）
export type AssetKind = 'nodes' | 'resources' | 'agents' | 'knowledges' | 'skills' | 'workflows'

export const ASSET_KINDS: readonly AssetKind[] = ['nodes', 'resources', 'agents', 'knowledges', 'skills', 'workflows']

// 目录型资产：线上是 .ocean/<kind>/<name>/ 目录；其余是单文件 .ocean/<kind>/<name>.md
export const DIR_KINDS: readonly AssetKind[] = ['skills', 'workflows']

export const isAssetKind = (v: string): v is AssetKind => (ASSET_KINDS as readonly string[]).includes(v)

export const isDirKind = (k: AssetKind): boolean => (DIR_KINDS as readonly string[]).includes(k)

// 归一化资产名：去 .md、去空白，拒绝绝对路径/反斜杠/空段/./..（与知识现有规则一致）
export function normalizeAssetName(name: string): string | null {
  const n = String(name ?? '').replace(/\.md$/i, '').trim()
  if (!n || n.startsWith('/') || n.includes('\\')) return null
  if (n.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return null
  return n
}

export const reviewQueueRoot = (root: string): string => path.join(root, '.ocean', 'reviewQueue')

export const reviewQueueEntryDir = (root: string, kind: AssetKind, name: string, ts: string): string =>
  path.join(reviewQueueRoot(root), kind, name, ts)

export const liveAssetPath = (root: string, kind: AssetKind, name: string): string =>
  isDirKind(kind) ? path.join(root, '.ocean', kind, name) : path.join(root, '.ocean', kind, `${name}.md`)

// 快照写入基准目录：目录型资产落在 <kind>/<name>/，单文件资产落在 <kind>/（知识快照带子目录层级）
export const liveAssetBaseDir = (root: string, kind: AssetKind, name: string): string =>
  isDirKind(kind) ? path.join(root, '.ocean', kind, name) : path.join(root, '.ocean', kind)

// 毫秒时间戳目录：同毫秒内自增避让。函数同时把目录建好（占用该时间戳），
// 否则两次连续调用会返回同一个值——队列靠目录存在性保证 timestamp 唯一。
export function nextTimestamp(dir: string, now: number = Date.now()): string {
  let n = now
  while (fs.existsSync(path.join(dir, String(n)))) n += 1
  fs.mkdirSync(path.join(dir, String(n)), { recursive: true })
  return String(n)
}