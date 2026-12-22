import * as fs from 'node:fs'
import * as path from 'node:path'
import { normalizeAssetNameForKind, readSnapshotTextFile } from './review-paths'
import { isManaged, runGit } from './review-git'

/**
 * 工作流编辑草稿（与桌面端「编辑会话」同一模型：编辑期只改草稿，save 才提交一次）。
 *
 * 存储：<project>/.ocean/reviewDraft/workflows/<name>.json
 * 该目录不在六类资产白名单内（.ocean/.gitignore 只放行 assets 六类），永不进 git。
 *
 * 草稿内容：{ name, baseCommit, flow, updatedAt }
 * - baseCommit：派生草稿时托管分支 HEAD（= 该草稿基于哪次「已通过」版本），仅用于提示；
 * - flow：与 meta-data/flow.json 同构的整张图。
 */

export interface WorkflowDraft {
  name: string
  baseCommit: string
  flow: any
  updatedAt: string
}

// 草稿根目录：reviewDraft 不在资产白名单，不会被 git 跟踪
export const workflowDraftRoot = (root: string): string =>
  path.join(root, '.ocean', 'reviewDraft', 'workflows')

// 非法工作流名直接抛错（草稿路径接受与线上资产相同的命名规则：工作流不支持子目录）
export function requireWorkflowName(name: string): string {
  const normalized = normalizeAssetNameForKind('workflows', name)
  if (!normalized) throw new Error(`非法工作流名: ${name}（工作流名不能包含 /）`)
  return normalized
}

export const workflowDraftPath = (root: string, name: string): string =>
  path.join(workflowDraftRoot(root), `${requireWorkflowName(name)}.json`)

// 草稿里的局部节点文件目录：.ocean/reviewDraft/workflows/<name>/nodes/*.md
// 与 <name>.json 同目录树（reviewDraft 不在资产白名单，永不进 git）。
// 局部节点也走审核（P1-B）：编辑期写这里，`workflow save` 时并入同一条快照。
export const workflowDraftLocalNodesDir = (root: string, name: string): string =>
  path.join(workflowDraftRoot(root), requireWorkflowName(name), 'nodes')

// 清掉草稿里的局部节点文件（save/discard/del 之后不留孤儿目录）
export function clearDraftLocalNodes(root: string, name: string): void {
  const dir = workflowDraftLocalNodesDir(root, name)
  fs.rmSync(dir, { recursive: true, force: true })
  // nodes/ 删掉后 <name>/ 可能成为空目录，一并收拾（非空/不存在则忽略）
  try {
    fs.rmdirSync(path.dirname(dir))
  } catch {
    // 还有其它内容（或本来就不存在）：保留
  }
}

// 从线上 nodes/ 播种草稿（编辑会话派生草稿时调一次）。
//
// 为什么必须有：`workflow save` 用 replaceScopes(['nodes']) 让 nodes/ 以本次载荷为权威，
// 而载荷只来自草稿目录 —— 草稿里缺哪个节点，通过时就被当成「用户删掉了」从线上 prune 掉。
// 派生草稿只读 flow.json 时，上一轮已通过、这一轮没碰过的节点文件会整批消失（数据丢失）。
//
// 规则（保守）：
// - 草稿已存在同名文件时**不覆盖**（草稿优先，正在编辑的版本不能被线上旧内容回滚）；
// - 只搬 nodes/ 的直接 `.md` 子文件（与 listNodeDirFiles / collectLocalNodeFiles 同一范围）；
// - 只搬文本文件：判定与 isSnapshotTextFile 同一份规则（readSnapshotTextFile 单次读取，
//   扩展名已知二进制或内容不是合法 UTF-8 一律不搬），子目录（含 instance/）不搬；
// - `.review.json` / `.git` 等点开头元数据一律不搬（草稿不在资产白名单，不进 git）。
//
// 返回实际播种的文件数（便于测试/诊断）。
export function seedDraftLocalNodes(root: string, name: string, liveNodesDir: string): number {
  if (!fs.existsSync(liveNodesDir)) return 0
  const targetDir = workflowDraftLocalNodesDir(root, name)
  let seeded = 0
  for (const item of fs.readdirSync(liveNodesDir, { withFileTypes: true })) {
    if (!item.isFile()) continue
    if (item.name.startsWith('.')) continue
    if (!item.name.toLowerCase().endsWith('.md')) continue
    const target = path.join(targetDir, item.name)
    if (fs.existsSync(target)) continue
    const content = readSnapshotTextFile(item.name, path.join(liveNodesDir, item.name))
    if (content === null) continue
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(target, content, 'utf-8')
    seeded += 1
  }
  return seeded
}

// 工作流 rename 时草稿节点目录跟着改名（失败不阻断重命名本身）
export function renameDraftLocalNodes(root: string, oldName: string, newName: string): void {
  const from = workflowDraftLocalNodesDir(root, oldName)
  if (!fs.existsSync(from)) return
  const to = workflowDraftLocalNodesDir(root, newName)
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.renameSync(from, to)
  try {
    fs.rmdirSync(path.dirname(from))
  } catch {
    // 旧目录里还有其它内容：保留
  }
}

// 托管分支 HEAD（未托管 / 无提交时为空串）——草稿的基线标记
export function workflowHeadCommit(root: string): string {
  if (!isManaged(root)) return ''
  const res = runGit(root, ['rev-parse', 'HEAD'])
  if (res.status !== 0) return ''
  return String(res.stdout || '').trim()
}

export function readDraft(root: string, name: string): WorkflowDraft | null {
  const file = workflowDraftPath(root, name)
  if (!fs.existsSync(file)) return null
  let raw: any
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch (e: any) {
    throw new Error(`工作流草稿无法解析: ${file}（${e?.message ?? String(e)}）`)
  }
  if (!raw || !Array.isArray(raw.flow?.nodes) || !Array.isArray(raw.flow?.edges)) {
    throw new Error(`工作流草稿格式非法（缺少 flow.nodes / flow.edges）: ${file}`)
  }
  return {
    name: requireWorkflowName(raw.name || name),
    baseCommit: typeof raw.baseCommit === 'string' ? raw.baseCommit : '',
    flow: raw.flow,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  }
}

export function writeDraft(root: string, draft: WorkflowDraft): string {
  const file = workflowDraftPath(root, draft.name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    name: requireWorkflowName(draft.name),
    baseCommit: draft.baseCommit || '',
    flow: draft.flow,
    updatedAt: draft.updatedAt || new Date().toISOString(),
  }, null, 2) + '\n', 'utf-8')
  return file
}

// 删除草稿；不存在返回 false（不做静默成功）
export function deleteDraft(root: string, name: string): boolean {
  const file = workflowDraftPath(root, name)
  if (!fs.existsSync(file)) return false
  fs.unlinkSync(file)
  return true
}

// 现有草稿名（用于 list 标记与 draft-only 工作流展示）
export function listDraftNames(root: string): string[] {
  const dir = workflowDraftRoot(root)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort()
}

// 重命名草稿文件并同步 flow.name（工作流 rename 时保持草稿跟着走）
export function renameDraft(root: string, oldName: string, newName: string): boolean {
  const from = workflowDraftPath(root, oldName)
  if (!fs.existsSync(from)) return false
  const draft = readDraft(root, oldName)
  if (!draft) return false
  deleteDraft(root, oldName)
  draft.name = requireWorkflowName(newName)
  draft.flow.name = draft.name
  draft.updatedAt = new Date().toISOString()
  writeDraft(root, draft)
  return true
}