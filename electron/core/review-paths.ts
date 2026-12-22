import * as fs from 'node:fs'
import * as path from 'node:path'

// 六类资产类型：统一由 .ocean/.git 托管（tasks/codebases 等运行期目录不在其中）
export type AssetKind = 'nodes' | 'resources' | 'agents' | 'knowledges' | 'skills' | 'workflows'

export const ASSET_KINDS: readonly AssetKind[] = ['nodes', 'resources', 'agents', 'knowledges', 'skills', 'workflows']

// 目录型资产：线上是 .ocean/<kind>/<name>/ 目录；其余是单文件 .ocean/<kind>/<name>.md
export const DIR_KINDS: readonly AssetKind[] = ['skills', 'workflows']

export const isAssetKind = (v: string): v is AssetKind => (ASSET_KINDS as readonly string[]).includes(v)

export const isDirKind = (k: AssetKind): boolean => (DIR_KINDS as readonly string[]).includes(k)

// 已知二进制扩展名：即便内容恰好是合法 UTF-8，也不参与快照（审核 diff 是纯文本的，
// 按 UTF-8 写回图片/字体/压缩包会把内容不可逆地替换掉，见 P1-1）。
const KNOWN_BINARY_EXTENSIONS: readonly string[] = [
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'icns', 'tif', 'tiff', 'svgz',
  'pdf', 'zip', 'gz', 'tar', 'tgz', 'bz2', 'xz', '7z', 'rar',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp3', 'mp4', 'mov', 'avi', 'mkv', 'wav', 'flac', 'ogg', 'webm',
  'xls', 'xlsx', 'doc', 'docx', 'ppt', 'pptx', 'pages', 'numbers', 'key',
  'exe', 'dll', 'so', 'dylib', 'wasm', 'class', 'jar', 'pyc', 'node', 'bin', 'db', 'sqlite',
]

// 已知文本扩展名：只用于「文件还不存在（新建）」时的判定（没有内容可看，只能看扩展名）。
// 已存在的文件一律以内容为准，所以 Makefile / .env / 无扩展名脚本不再被白名单漏掉（P1-A）。
const KNOWN_TEXT_EXTENSIONS: readonly string[] = [
  'md', 'markdown', 'json', 'jsonc', 'txt', 'yaml', 'yml', 'py', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'sh', 'bash', 'zsh', 'fish', 'html', 'htm', 'css', 'scss', 'less', 'csv', 'tsv', 'toml', 'ini', 'conf',
  'xml', 'sql', 'go', 'rs', 'java', 'kt', 'swift', 'rb', 'php', 'c', 'h', 'cc', 'cpp', 'hpp', 'lua', 'pl', 'r',
  'gitignore', 'gitattributes', 'editorconfig', 'env', 'lock', 'srt', 'vtt',
]

const extensionOf = (relPath: string): string =>
  path.extname(String(relPath ?? '')).replace(/^\./, '').toLowerCase()

// 扩展名层面的否定判定：已知二进制（png/pdf/字体/压缩包…）一律不是文本，连内容都不用读
const deniedByExtension = (relPath: string): boolean => {
  const ext = extensionOf(relPath)
  return !!ext && KNOWN_BINARY_EXTENSIONS.includes(ext)
}

// 只按路径判「已知二进制扩展名」：内容不在工作区时（git 历史版本、快照）先用这条闸挡掉图片/字体/压缩包。
// 与 isSnapshotTextFile 的第一条规则同源，避免出现第二个扩展名清单。
export const isBinaryPath = (relPath: string): boolean => deniedByExtension(relPath)

/**
 * 「文本文件」的**唯一**判定：扩展名不是已知二进制，且内容能按 UTF-8 无损读回（不含 NUL）。
 *
 * 历史上这里有两套互相矛盾的谓词：写入门禁只看扩展名白名单，快照收集用 UTF-8 严格判定，
 * 结果是非 UTF-8 的 `.md` 在一条链路上被当二进制、在另一条链路上被当文本写坏（P1-A）。
 * 现在所有调用点（写入门禁 / 快照收集 / 通过时清理 / 审核详情 / 桌面草稿加载）都只用这一个函数。
 *
 * 规则：
 * 1. 已知二进制扩展名（png/pdf/字体/压缩包…）→ 不是文本，不读内容；
 * 2. 文件不存在（新建文件）→ 没有内容可判，按扩展名：无扩展名或已知文本扩展名才算文本；
 * 3. 文件存在 → **内容说了算**：合法 UTF-8 且无 NUL 才是文本（Makefile / .env / 无扩展名脚本因此能进快照）。
 */
export function isSnapshotTextFile(relPath: string, absolutePath?: string | null): boolean {
  if (deniedByExtension(relPath)) return false
  if (!absolutePath || !fs.existsSync(absolutePath)) {
    const ext = extensionOf(relPath)
    return !ext || KNOWN_TEXT_EXTENSIONS.includes(ext)
  }
  try {
    return readTextFileStrict(absolutePath) !== null
  } catch {
    return false
  }
}

// 内容级判定（字节版）：能按 UTF-8 无损读回才算文本。全仓唯一的那把尺子。
//
// 为什么单独暴露 Buffer 版本：git 历史版本里的内容不在工作区，读不到本地文件；
// 但仍必须用同一套规则判文本（否则 `ocean diff` 会与写入/审核链路对同一份内容给出相反结论）。
// 这不是第二个「判文本入口」——isSnapshotTextFile / readSnapshotTextFile 也只走这里。
export function decodeTextBuffer(buf: Buffer): string | null {
  // 文本文件不含 NUL：0x00 本身是合法 UTF-8（U+0000），但真实文本不会出现，出现即按二进制处理
  if (buf.includes(0)) return null
  const text = buf.toString('utf-8')
  if (Buffer.byteLength(text, 'utf-8') !== buf.length) return null
  if (!Buffer.from(text, 'utf-8').equals(buf)) return null
  return text
}

// 内容级判定（blob 字节版）：与 isSnapshotTextFile / decodeTextBuffer 同一把尺子，
// 用于不在工作区的 git blob（托管分支 HEAD 树里的文件）：已知二进制扩展名一律不是文本，
// 其余按内容能否按 UTF-8 无损读回判定。不是文本返回 null。
export function decodeSnapshotTextBuffer(relPath: string, buffer: Buffer): string | null {
  if (deniedByExtension(relPath)) return null
  return decodeTextBuffer(buffer)
}

// 内容级判定：能按 UTF-8 无损读回才算文本（读文件失败由调用方按「不是文本」处理）
function readTextFileStrict(fullPath: string): string | null {
  return decodeTextBuffer(fs.readFileSync(fullPath))
}

// 读「文本文件」的内容：与 isSnapshotTextFile 同一份规则（只读一次，不做二次判定），
// 不是文本时返回 null（调用方：不写、不删、不进快照）
export function readSnapshotTextFile(relPath: string, absolutePath: string): string | null {
  if (deniedByExtension(relPath)) return null
  try {
    return readTextFileStrict(absolutePath)
  } catch {
    return null
  }
}

/**
 * 「快照内相对路径」的**唯一**判定：入队过滤 / 读回快照 / 通过时清理（prune）三处共用这一份。
 *
 * 历史上这条规则有两个实现：enqueue 拒绝任何含 `instance` 段的路径（本意是 workflows 的
 * 运行期目录），而 approve 的 prune 只豁免 `workflows/<name>/instance/` 顶层，于是
 * `skills/<name>/…/instance/…` 下的已跟踪文件永远进不了快照、每次通过都被判成
 * 「作者在草稿里删掉了」而物理删除（P1-T5-1）。现在 prune 的删除候选必须先过这个谓词：
 * **凡是 enqueue 不会写进快照的路径，prune 一律不得删除。**
 */
export function isSnapshotRelPath(relPath: string): boolean {
  const p = String(relPath ?? '')
  if (!p || p.startsWith('/') || p.includes('\\')) return false
  const segs = p.split('/')
  if (segs.some((seg) => seg === '' || seg === '.' || seg === '..')) return false
  // 运行期目录（workflows/<name>/instance/）以及任何同名目录：只存在于线上，永不进快照
  if (segs.includes('instance')) return false
  if (segs.includes('.git')) return false
  return true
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