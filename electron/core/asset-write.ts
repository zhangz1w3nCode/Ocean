import * as fs from 'node:fs'
import * as path from 'node:path'
import { type AssetKind, isAssetKind, isDirKind, liveAssetBaseDir, liveAssetPath, normalizeAssetName } from './review-paths'
import { alignToBranchHead, isManaged } from './review-git'
import { type QueueFile, type QueueSource, enqueue } from './review-queue'

export interface SaveAssetInput {
  kind: AssetKind
  name: string
  files: QueueFile[]
  // 不传时按线上是否已存在推断（只影响审核卡展示）
  source?: QueueSource
  // 这些目录下的「直接子文件」由调用方（技能编辑器草稿）全权代表：
  // - 托管入队：线上有、files 里没有的直接子文件不进快照（= 草稿里删掉了）；
  // - 未托管直写：保存时从磁盘删掉这些文件。
  // 只动直接子文件：草稿读不到的子目录内容（如 scripts/lib/*.mjs）与其它文件按线上保留，避免误删
  replaceScopes?: string[]
}

export interface SaveAssetResult {
  success: boolean
  queued?: boolean
  timestamp?: string
  error?: string
}

// 是否已开启审核托管（未托管时写入直落盘，保持现有可用性）
export function isReviewManaged(root: string): boolean {
  return isManaged(root)
}

// 线上写入：目录型资产按快照相对路径镜像，单文件资产落在 <name>.md
// replaceScopes 存在时删掉这些目录下「线上有、files 里没有」的直接子文件（技能编辑器草稿的删除）
function pruneLiveFiles(root: string, kind: AssetKind, name: string, files: QueueFile[], scopes: string[]): void {
  const base = liveAssetBaseDir(root, kind, name)
  if (!fs.existsSync(base)) return
  const keep = new Set(files.map((file) => file.relPath))
  for (const scope of scopes) {
    const dir = path.join(base, ...scope.split('/'))
    if (!fs.existsSync(dir)) continue
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!item.isFile()) continue
      const relPath = `${scope}/${item.name}`
      if (keep.has(relPath)) continue
      if (item.name === '.review.json') continue
      fs.unlinkSync(path.join(dir, item.name))
    }
  }
}

export function writeLiveFiles(
  root: string,
  kind: AssetKind,
  name: string,
  files: QueueFile[],
  opts?: { replaceScopes?: string[] },
): void {
  const base = liveAssetBaseDir(root, kind, name)
  for (const file of files) {
    const target = path.join(base, ...file.relPath.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, file.content, 'utf-8')
  }
  if (opts?.replaceScopes?.length && isDirKind(kind)) pruneLiveFiles(root, kind, name, files, opts.replaceScopes)
}

// 校验：单文件资产只接受 <name>.md；目录型资产必须有相对路径且不允许越界
function validateFiles(kind: AssetKind, name: string, files: QueueFile[]): string | null {
  if (!Array.isArray(files) || files.length === 0) return '没有可写入的文件'
  for (const file of files) {
    const rel = String(file?.relPath ?? '')
    if (!rel || rel.startsWith('/') || rel.includes('\\')) return `非法的文件路径: ${rel}`
    const segs = rel.split('/')
    if (segs.some((s) => s === '' || s === '.' || s === '..')) return `非法的文件路径: ${rel}`
  }
  if (!isDirKind(kind)) {
    const expected = `${name}.md`
    if (files.length !== 1 || files[0].relPath !== expected) {
      return `单文件资产只接受 ${expected}`
    }
  }
  return null
}

// 目录型资产的主 Markdown（快照必须包含它，否则是"无主"快照）
const PRIMARY_FILE: Partial<Record<AssetKind, string>> = {
  skills: 'SKILL.md',
  workflows: 'WORKFLOW.md',
}

// 读取线上资产目录下的现有文件（递归）；workflows 排除运行期 instance/，忽略队列元数据
export function collectLiveAssetFiles(root: string, kind: AssetKind, name: string): QueueFile[] {
  if (!isDirKind(kind)) return []
  const base = liveAssetBaseDir(root, kind, name)
  if (!fs.existsSync(base)) return []
  const out: QueueFile[] = []
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name === '.review.json' || item.name === '.git') continue
      if (kind === 'workflows' && item.name === 'instance') continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      const relPath = path.relative(base, full).split(path.sep).join('/')
      out.push({ relPath, content: fs.readFileSync(full, 'utf-8') })
    }
  }
  walk(base)
  return out
}

// 目录型资产：线上现有文件 + 本次改动 = 一个完整快照（文件夹型资产必须整体同步）
// replaceScopes 里的目录直接子文件由 provided 全权代表：未提供的线上文件不进快照（= 已删除）
export function mergeDirSnapshot(
  root: string,
  kind: AssetKind,
  name: string,
  provided: QueueFile[],
  opts?: { replaceScopes?: string[] },
): { files?: QueueFile[]; error?: string } {
  const merged = new Map<string, QueueFile>()
  const keep = new Set(provided.map((file) => file.relPath))
  const scopes = opts?.replaceScopes || []
  const ownedByCaller = (relPath: string): boolean =>
    scopes.some((scope) => relPath.startsWith(`${scope}/`) && !relPath.slice(scope.length + 1).includes('/'))
  for (const file of collectLiveAssetFiles(root, kind, name)) {
    if (scopes.length > 0 && ownedByCaller(file.relPath) && !keep.has(file.relPath)) continue
    merged.set(file.relPath, file)
  }
  for (const file of provided) merged.set(file.relPath, file)
  const primary = PRIMARY_FILE[kind]
  if (primary && !merged.has(primary)) {
    return { error: `目录型资产快照缺少主文件 ${primary}（线上也不存在），拒绝入队` }
  }
  return { files: [...merged.values()] }
}

// 资产线上是否已存在（用于推断来源：新建 / 更新）
export function assetExistsLive(root: string, kind: AssetKind, name: string): boolean {
  return fs.existsSync(liveAssetPath(root, kind, name))
}

// 统一写入入口：未托管直写；已托管先对齐托管分支 HEAD，再进审核队列
export function saveAsset(root: string, input: SaveAssetInput): SaveAssetResult {
  const { kind, files } = input
  if (!isAssetKind(String(kind))) return { success: false, error: `未知资产类型: ${kind}` }
  const name = normalizeAssetName(input.name)
  if (!name) return { success: false, error: `非法资产名: ${input.name}` }
  const invalid = validateFiles(kind, name, files || [])
  if (invalid) return { success: false, error: invalid }

  if (!isManaged(root)) {
    try {
      writeLiveFiles(root, kind, name, files, { replaceScopes: input.replaceScopes })
      return { success: true, queued: false }
    } catch (e: any) {
      return { success: false, error: `写入失败: ${e?.message ?? String(e)}` }
    }
  }

  // D3：入队基线必须等于托管分支 HEAD，先做工作区对齐
  const aligned = alignToBranchHead(root)
  if (!aligned.success) return { success: false, error: aligned.error || '无法对齐托管分支 HEAD' }

  // 目录型资产：默认把线上现有文件合并进快照，避免"只带一个文件"的不完整快照；
  // replaceScopes 里的目录按草稿为准（草稿删掉的文件不进快照，通过时从线上删掉）
  const snapshot = isDirKind(kind)
    ? mergeDirSnapshot(root, kind, name, files, { replaceScopes: input.replaceScopes })
    : { files }
  if (snapshot.error) return { success: false, error: snapshot.error }

  const queued = enqueue(root, {
    kind,
    name,
    files: snapshot.files!,
    source: input.source || (assetExistsLive(root, kind, name) ? 'update' : 'create'),
  })
  if (!queued.queued) return { success: false, error: queued.error || '入队失败' }
  return { success: true, queued: true, timestamp: queued.timestamp }
}
// 域模块用：写入失败直接抛错（CLI 的错误出口是异常，IPC 直接返回结果对象）
export function assertSaved(res: SaveAssetResult): SaveAssetResult {
  if (!res.success) throw new Error(res.error || '资产写入失败')
  return res
}
