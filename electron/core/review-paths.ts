import * as fs from 'node:fs'
import * as path from 'node:path'

// 六类资产类型：统一由 .ocean/.git 托管（tasks/codebases 等运行期目录不在其中）
export type AssetKind = 'nodes' | 'resources' | 'agents' | 'knowledges' | 'skills' | 'workflows'

export const ASSET_KINDS: readonly AssetKind[] = ['nodes', 'resources', 'agents', 'knowledges', 'skills', 'workflows']

// 目录型资产：线上是 .ocean/<kind>/<name>/ 目录；其余是单文件 .ocean/<kind>/<name>.md
export const DIR_KINDS: readonly AssetKind[] = ['skills', 'workflows']

export const isAssetKind = (v: string): v is AssetKind => (ASSET_KINDS as readonly string[]).includes(v)

export const isDirKind = (k: AssetKind): boolean => (DIR_KINDS as readonly string[]).includes(k)

// 目录型资产快照只镜像这些扩展名的文本文件。
// 二进制/未知扩展名（png/pdf/字体/zip…）不进快照：审核 diff 是纯文本的，
// 按 UTF-8 读写二进制会把文件内容不可逆地替换掉（P1-1）。
export const SNAPSHOT_TEXT_EXTENSIONS: readonly string[] = [
  'md', 'json', 'txt', 'yaml', 'yml', 'py', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'sh', 'html', 'css', 'csv',
]

export function isSnapshotTextPath(relPath: string): boolean {
  const ext = path.extname(String(relPath ?? '')).replace(/^\./, '').toLowerCase()
  return !!ext && SNAPSHOT_TEXT_EXTENSIONS.includes(ext)
}

// 读取文本文件；不是合法 UTF-8（含二进制 / 编码损坏）时返回 null，调用方按二进制处理
export function readTextFileStrict(fullPath: string): string | null {
  const buf = fs.readFileSync(fullPath)
  const text = buf.toString('utf-8')
  if (Buffer.byteLength(text, 'utf-8') !== buf.length) return null
  if (!Buffer.from(text, 'utf-8').equals(buf)) return null
  return text
}

// 归一化资产名：去 .md、去空白，拒绝绝对路径/反斜杠/空段/./..（与知识现有规则一致）
export function normalizeAssetName(name: string): string | null {
  const n = String(name ?? '').replace(/\.md$/i, '').trim()
  if (!n || n.startsWith('/') || n.includes('\\')) return null
  if (n.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return null
  return n
}

// 按资产类型校验名字：只有知识支持子目录（domain），其余类型的 `/` 会生成 list() 识别不到的资产
export function normalizeAssetNameForKind(kind: AssetKind, name: string): string | null {
  const n = normalizeAssetName(name)
  if (!n) return null
  if (kind !== 'knowledges' && n.includes('/')) return null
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

// 毫秒时间戳目录：同毫秒内自增避让。函数同时把目录建好（占用该时间戳）。
// 用非递归 mkdirSync + EEXIST 判定，桌面端与 CLI 同毫秒并发时也不会拿到同一个目录（P2-4）。
export function nextTimestamp(dir: string, now: number = Date.now()): string {
  let n = now
  for (;;) {
    try {
      fs.mkdirSync(path.join(dir, String(n)))
      return String(n)
    } catch (e: any) {
      if (e?.code === 'EEXIST') {
        n += 1
        continue
      }
      throw e
    }
  }
}