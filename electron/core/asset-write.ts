import * as fs from 'node:fs'
import * as path from 'node:path'
import { type AssetKind, isAssetKind, isDirKind, liveAssetPath, normalizeAssetName } from './review-paths'
import { alignToBranchHead, isManaged } from './review-git'
import { type QueueFile, type QueueSource, enqueue } from './review-queue'

export interface SaveAssetInput {
  kind: AssetKind
  name: string
  files: QueueFile[]
  // 不传时按线上是否已存在推断（只影响审核卡展示）
  source?: QueueSource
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
export function writeLiveFiles(root: string, kind: AssetKind, name: string, files: QueueFile[]): void {
  const base = isDirKind(kind)
    ? liveAssetPath(root, kind, name)
    : path.join(root, '.ocean', kind)
  for (const file of files) {
    const target = path.join(base, ...file.relPath.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, file.content, 'utf-8')
  }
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
      writeLiveFiles(root, kind, name, files)
      return { success: true, queued: false }
    } catch (e: any) {
      return { success: false, error: `写入失败: ${e?.message ?? String(e)}` }
    }
  }

  // D3：入队基线必须等于托管分支 HEAD，先做工作区对齐
  const aligned = alignToBranchHead(root)
  if (!aligned.success) return { success: false, error: aligned.error || '无法对齐托管分支 HEAD' }

  const queued = enqueue(root, {
    kind,
    name,
    files,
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
