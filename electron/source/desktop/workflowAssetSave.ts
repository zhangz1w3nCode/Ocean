/**
 * 桌面端「一次保存整份工作流资产」：IPC 载荷 → 写入文件集（可单测，launch.cjs 只做转调）。
 *
 * 局部节点（`nodes/<name>.md`）必须与 `WORKFLOW.md`、`meta-data/flow.json` 进**同一条**快照（P1-B）：
 * 历史实现里 IPC 只收 md/flow.json，局部节点在入队之后由 `save-local-node` 直写线上，后果是
 * ① 用户改过的局部节点在审核通过时被快照里的旧内容回退；
 * ② 同一次保存里新建的局部节点在通过时被当成「草稿里删掉的文件」删除，git 里查无此文件。
 *
 * 载荷契约（向后兼容）：
 *   { md?: string, flowJson?: string, localNodes?: { name: string, content: string }[] }
 * - md/flowJson：与旧版一致，只带这两个字段时行为不变（不裁剪 nodes/）；
 * - localNodes：本次保存的**全部**局部节点（空数组 = 该工作流没有局部节点）：
 *   给了这个字段才把 `nodes/` 交给调用方代表（replaceScopes），于是
 *   「编辑器里删掉的局部节点」不进快照、通过时随 prune 一起从线上删除。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { type SaveAssetResult, reviewManagedState } from '../../core/asset-write'
import type { QueueFile } from '../../core/review-queue'
import { saveAssetFromDesktop } from './assetSave'

export interface WorkflowAssetPayload {
  md?: unknown
  flowJson?: unknown
  localNodes?: unknown
}

export interface WorkflowAssetFiles {
  files?: QueueFile[]
  replaceScopes?: string[]
  error?: string
}

// 局部节点名：单个路径段（不允许 / \ .. —— 渲染进程传来的值同样不可信）
function localNodeRelPath(name: unknown): string | null {
  const raw = String(name ?? '').trim().replace(/\.md$/i, '')
  if (!raw || raw === '.' || raw === '..') return null
  if (raw.includes('/') || raw.includes('\\')) return null
  return `nodes/${raw}.md`
}

// 载荷 → 文件集 + 裁剪范围；localNodes 非法时返回错误（宁可不写，也不猜路径）
export function buildWorkflowAssetFiles(payload: WorkflowAssetPayload | null | undefined): WorkflowAssetFiles {
  const data = payload || {}
  const files: QueueFile[] = []
  if (typeof data.md === 'string') files.push({ relPath: 'WORKFLOW.md', content: data.md })
  if (typeof data.flowJson === 'string') files.push({ relPath: 'meta-data/flow.json', content: data.flowJson })

  const withLocalNodes = Array.isArray(data.localNodes)
  if (withLocalNodes) {
    for (const item of data.localNodes as unknown[]) {
      const entry = (item || {}) as { name?: unknown; content?: unknown }
      const relPath = localNodeRelPath(entry.name)
      if (!relPath) return { error: `非法的局部节点文件名: ${String(entry.name)}` }
      if (typeof entry.content !== 'string') return { error: `局部节点缺少内容: ${relPath}` }
      files.push({ relPath, content: entry.content })
    }
  }

  if (files.length === 0) return { error: '没有可写入的工作流文件' }
  // 只有显式给出 localNodes 时才让 nodes/ 以调用方为准（旧调用方行为不变）
  return withLocalNodes ? { files, replaceScopes: ['nodes'] } : { files }
}

// 桌面 IPC 的实际入口：一次调用 = 托管态恰好一条快照（md + flow.json + nodes/*.md）
export function saveWorkflowAssetFromDesktop(
  root: string,
  name: string,
  payload: WorkflowAssetPayload | null | undefined,
): SaveAssetResult {
  const built = buildWorkflowAssetFiles(payload)
  if (built.error) return { success: false, error: built.error }
  return saveAssetFromDesktop(root, {
    kind: 'workflows',
    name,
    files: built.files!,
    ...(built.replaceScopes ? { replaceScopes: built.replaceScopes } : {}),
  })
}

// 局部节点不能绕过审核直写线上（D6：没有直写逃生口）。
// 未托管返回 null；托管/仓库不可用返回错误文案（调用方直接返回给渲染进程）。
export function localNodeDirectWriteBlock(root: string, action: string): string | null {
  const detail = reviewManagedState(root)
  if (detail.state === 'none') return null
  if (detail.state === 'error') {
    return `资产托管仓库不可用，已拒绝${action}: ${detail.error}`
  }
  return `审核托管中${action}随工作流保存一起提交：请在工作流编辑器里保存工作流（局部节点不直写线上）`
}

// save-local-node IPC 的落盘实现（未托管才允许直接写线上）
export function writeLocalNodeDirect(
  root: string,
  targetFile: string,
  content: string,
): { success: boolean; error?: string } {
  const blocked = localNodeDirectWriteBlock(root, '保存局部节点')
  if (blocked) return { success: false, error: blocked }
  try {
    fs.mkdirSync(path.dirname(targetFile), { recursive: true })
    fs.writeFileSync(targetFile, content, 'utf-8')
    return { success: true }
  } catch (e: any) {
    return { success: false, error: String(e?.message ?? e) }
  }
}