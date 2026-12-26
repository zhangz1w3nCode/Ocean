// 一键同步资产：把 `.ocean/` 下已有的资产（未跟踪的 + 有未提交改动的）采纳为「已通过」的
// 初始版本，补齐缺失的审核标记字段，一次性提交进托管分支，让工作区回到干净状态。
//
// 背景：`review init` 只做一次 `git init` + `git add -A` 的基线提交。之后用户把存档资产复制进
// `.ocean/`，界面能看到；虽然工作区脏不再拦入队（审核链路以 HEAD 为线上唯一来源），
// 这些拷进来的文件还未成为「已通过」内容，需要一次性采纳。本模块提供 owner 要的一键出口：
// plan 只读、apply 才写盘 + 提交。
//
// 边界（不得越界）：
// - 只处理六类资产目录内、`isSnapshotRelPath` 为真的文件；
// - 排除项（instance 段 / `.git` 段 / `.DS_Store` / `.review.json` / 快照域外）一律不写、不 stage、不删除，
//   只统计进 skipped 并给出原因；
// - 二进制 / 非 UTF-8 文件**不规范化但必须入库**（内容一字不改、原样 stage + commit）：
//   不写入它们等于工作区永远不干净（一键同步就白做了）；
//   它们单独报在 binaryFiles 里（「原样入库（缺失审核标记不适用于二进制）」）；
// - 不动 `.ocean/reviewQueue/`（只统计受影响的过期待审条数，不删不改）、不动 `.ocean/.gitignore`、
//   不动 `review-git.json`；
// - 只增不删：不删除任何磁盘上已存在的文件（已从磁盘消失的已跟踪文件，其删除随同步一起提交）；
// - 审核标记只走 `approvedContent()`（与 approve 同一份字段集实现，不另拼字段）；
// - 每项资产生成 reference：单项失败只记录到 referenceSkipped，不阻断其它资产与同步；
// - commit 走 review-git 的 runGit / identityArgs，提交信息中文 Angular 规范。

import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  ASSET_KINDS,
  type AssetKind,
  isAssetKind,
  isBinaryPath,
  isDirKind,
  isSnapshotRelPath,
  isSnapshotTextFile,
  normalizeAssetNameForKind,
} from './review-paths'
import { ensureBranch, findNestedRepos, getSyncGate, identityArgs, managedStateDetail, runGit } from './review-git'
import type { SyncGate, SyncGateState } from './review-git'
import { approvedContent } from './review-actions'
import { readFrontmatterField } from './review-frontmatter'
import { listQueue } from './review-queue'
import {
  assetNameIndex,
  primaryAssetOf,
  scanAssets,
  walkAssetFiles,
  type AssetScanIgnored,
} from './asset-scan'
import {
  type IgnoredReferenceLink,
  type UnresolvedReferenceLink,
  rewriteAssetReferences,
} from './reference'

// 被排除（不参与同步）的原因。桌面端与 CLI 共用同一份原因与措辞，不各自翻译。
// 注：二进制 / 非 UTF-8 不是排除项（它们原样入库），单独报在 binaryFiles 里。
export type AssetSyncSkipReason =
  | 'instance'
  | 'git-dir'
  | 'ds-store'
  | 'review-meta'
  | 'outside-snapshot'

export const ASSET_SYNC_SKIP_REASONS: readonly AssetSyncSkipReason[] = [
  'instance',
  'git-dir',
  'ds-store',
  'review-meta',
  'outside-snapshot',
]

export const ASSET_SYNC_SKIP_LABELS: Record<AssetSyncSkipReason, string> = {
  instance: 'instance 段',
  'git-dir': '.git 目录',
  'ds-store': '.DS_Store',
  'review-meta': '.review.json',
  'outside-snapshot': '快照域之外',
}

export interface AssetSyncSkippedFile {
  // 相对 .ocean/ 的路径（posix）
  path: string
  kind: AssetKind
  reason: AssetSyncSkipReason
}

// 按类型的文件计数。维度之间可重叠：
// - untracked / modified 是 git 状态（未跟踪新文件 / 已跟踪有改动，含已跟踪但已从磁盘删除）
// - normalize 是 frontmatter 状态（审核标记将被补齐的主文件，只可能是文本文件）
// - unchanged = 三者皆否（无需任何动作）
// 所以 total 可能小于 untracked + modified + normalize 之和（一个新文件同时未跟踪且待规范化）。
// 二进制 / 非 UTF-8 文件计入 total/untracked/modified（它们原样入库），只是永不进 normalize。
export interface AssetSyncKindCount {
  kind: AssetKind
  total: number
  untracked: number
  modified: number
  normalize: number
  unchanged: number
}

export interface AssetSyncNormalizeFile {
  path: string
  kind: AssetKind
  // 资产名（knowledges 可含子目录，如 project/xxx）
  name: string
  // 将补齐的字段名（reviewStatus / reviewedAt），顺序固定
  fields: string[]
}

export interface AssetSyncPlan {
  success: boolean
  error?: string
  counts: Record<AssetKind, AssetSyncKindCount>
  total: number
  // 所有将被采纳的未跟踪文件（相对 .ocean/）
  untrackedFiles: string[]
  // 所有将被一起提交的已跟踪改动文件（含已从磁盘删除的）
  modifiedFiles: string[]
  // 将写入的规范化文件清单与每个文件将补的字段
  normalizeFiles: AssetSyncNormalizeFile[]
  // 是否有需要提交的东西
  hasChanges: boolean
  // 受影响的过期待审条数：本次同步会让它们 stale（只统计，不删除、不改写队列条目）
  stalePending: number
  // 原样入库的非文本文件（二进制 / 不合法 UTF-8）：不写、不补审核标记，内容一字不改（相对 .ocean/）
  binaryFiles: string[]
  // 被排除的文件（不写、不 stage、不删除，磁盘上原样保留）
  skipped: AssetSyncSkippedFile[]
  skippedCounts: Record<AssetSyncSkipReason, number>
  // 首次同步门禁（选中分支 config.branch 的 tip 是否等于初始化提交）
  syncState: SyncGateState
  syncBranch: string
  syncInitialCommit?: string
  syncTip?: string
  syncError?: string
}

export interface AssetSyncResult {
  success: boolean
  error?: string
  // 本次是否产生了提交（无改动时为 false，不制造空提交）
  changed: boolean
  // 当前分支已完成首次同步：本次未写盘、未提交（changed 必为 false）
  alreadySynced?: boolean
  commitHash?: string
  commitMessage?: string
  // 实际写盘的规范化文件（相对 .ocean/）；字段本就齐全的文件不在内（幂等）
  normalizedFiles: string[]
  // 被采纳的新增文件（未跟踪）
  addedFiles: string[]
  // 随同步一起提交的已跟踪改动文件
  modifiedFiles: string[]
  // 本次因引用重算而改写的资产主文档（相对 .ocean/）
  referenceFiles?: string[]
  // 单条资产引用生成失败：跳过该资产，不阻断其余同步
  referenceSkipped?: { path: string; error: string }[]
  referenceIgnored?: IgnoredReferenceLink[]
  referenceUnresolved?: UnresolvedReferenceLink[]
  scanIgnored?: AssetScanIgnored[]
  counts: Record<AssetKind, AssetSyncKindCount>
  total: number
  stalePending: number
  // 原样入库的非文本文件（未规范化、字节未改）
  binaryFiles: string[]
  skipped: AssetSyncSkippedFile[]
  skippedCounts: Record<AssetSyncSkipReason, number>
  // 首次同步门禁（与 plan 同源）
  syncState: SyncGateState
  syncBranch: string
  syncInitialCommit?: string
  syncTip?: string
  syncError?: string
}

// ---------- 基础工具 ----------

const repoDir = (root: string): string => path.join(root, '.ocean')

function emptyCounts(): Record<AssetKind, AssetSyncKindCount> {
  const out = {} as Record<AssetKind, AssetSyncKindCount>
  for (const kind of ASSET_KINDS) {
    out[kind] = { kind, total: 0, untracked: 0, modified: 0, normalize: 0, unchanged: 0 }
  }
  return out
}

function emptySkipCounts(): Record<AssetSyncSkipReason, number> {
  const out = {} as Record<AssetSyncSkipReason, number>
  for (const reason of ASSET_SYNC_SKIP_REASONS) out[reason] = 0
  return out
}

function cloneCounts(counts: Record<AssetKind, AssetSyncKindCount>): Record<AssetKind, AssetSyncKindCount> {
  const out = {} as Record<AssetKind, AssetSyncKindCount>
  for (const kind of ASSET_KINDS) out[kind] = { ...counts[kind] }
  return out
}

function gitError(res: { stdout?: string | Buffer; stderr?: string | Buffer }): string {
  const stderr = typeof res.stderr === 'string' ? res.stderr : res.stderr ? String(res.stderr) : ''
  const stdout = typeof res.stdout === 'string' ? res.stdout : res.stdout ? String(res.stdout) : ''
  return `${stderr}${stdout}`.trim()
}

const uniqSorted = (items: string[]): string[] => [...new Set(items)].sort((a, b) => a.localeCompare(b))

// 资产目录内的相对路径 → 资产类型（只认六类，其余返回 null）
function assetKindOf(relPath: string): AssetKind | null {
  const kind = relPath.split('/')[0]
  return isAssetKind(kind) ? kind : null
}

// ---------- 排除项判定 ----------

// 只看路径就能判定的排除项（磁盘上已不存在的已跟踪文件也能判）
function skipByName(relPath: string): AssetSyncSkipReason | null {
  const segs = relPath.split('/')
  // 与 isSnapshotRelPath 同一口径：任何含 instance 段的路径（含 skills/<n>/**/instance/**，P1-T5-1）
  if (segs.some((seg) => seg === 'instance')) return 'instance'
  if (segs.some((seg) => seg === '.git')) return 'git-dir'
  const base = segs[segs.length - 1] ?? ''
  if (base === '.DS_Store') return 'ds-store'
  // 队列元数据（只应存在于 reviewQueue 内，出现在资产目录里同样不碰）
  if (base === '.review.json') return 'review-meta'
  if (!isSnapshotRelPath(relPath)) return 'outside-snapshot'
  return null
}

// 磁盘上的文件：只按路径判排除项（instance / .git / .DS_Store / .review.json / 快照域外）。
// 二进制 / 非 UTF-8 不在这里排除：它们要原样入库，只是在规范化阶段被跳过。
function classifySkip(relPath: string): AssetSyncSkipReason | null {
  return skipByName(relPath)
}

// 非文本（二进制 / 不合法 UTF-8）：唯一文本判定 isSnapshotTextFile / isBinaryPath
function isNonTextFile(relPath: string, absPath: string): boolean {
  if (isBinaryPath(relPath)) return true
  return !isSnapshotTextFile(relPath, absPath)
}

// ---------- 资产主文件约定 ----------

// 仓库内路径 → 所属资产 key `${kind}/${name}`（改动任何文件都算该资产被改动）
function assetKeyOfPath(relPath: string): string | null {
  const segs = relPath.split('/').filter(Boolean)
  if (segs.length < 2) return null
  const kind = segs[0]
  if (!isAssetKind(kind)) return null
  if (isDirKind(kind)) {
    if (segs.length < 3) return null
    const name = normalizeAssetNameForKind(kind, segs[1])
    return name ? `${kind}/${name}` : null
  }
  const primary = primaryAssetOf(relPath)
  if (primary) return `${primary.kind}/${primary.name}`
  // 单文件资产的目录里散落的非 .md 文件（如 notes.txt）不属于任何资产：仍会入库，只是不计入资产数
  return null
}

// ---------- git 工作区状态 ----------

interface StatusEntry {
  path: string
  code: string
  untracked: boolean
}

// 只读：六类资产目录下的未跟踪 + 已跟踪改动（-uall 展开到具体文件，--no-renames 避免双路径记录）
function readStatusEntries(root: string): { entries?: StatusEntry[]; error?: string } {
  const kinds = ASSET_KINDS.filter((kind) => fs.existsSync(path.join(repoDir(root), kind)))
  // pathspec 为空时 git status 会列出整个工作区：必须先挡住
  if (kinds.length === 0) return { entries: [] }
  const res = runGit(root, [
    '-c', 'core.quotepath=false',
    'status', '--porcelain', '-z', '-uall', '--no-renames', '--',
    ...kinds,
  ])
  if (res.status !== 0) return { error: gitError(res) || '读取工作区状态失败' }
  const entries: StatusEntry[] = []
  for (const record of String(res.stdout || '').split('\0')) {
    if (record.length < 4) continue
    // -z 记录形如 `XY <path>`（--no-renames 已排除重命名的双路径记录）
    const code = record.slice(0, 2)
    entries.push({ path: record.slice(3), code, untracked: code === '??' })
  }
  return { entries }
}

// ---------- 入口检查 ----------

// 复用现有托管检查：未托管 / 仓库不可用 / 嵌套旧 .git 一律直接返回错误
function syncBlockReason(root: string): string | null {
  const detail = managedStateDetail(root)
  if (detail.state === 'none') return '尚未开启资产托管'
  if (detail.state === 'error') {
    return `资产托管仓库不可用，同步资产已中止: ${detail.error || 'git 不可用或仓库损坏'}`
  }
  const nested = findNestedRepos(root)
  if (nested.length > 0) {
    return `检测到资产目录内的旧 git 仓库: ${nested.map((n) => `.ocean/${n}/.git`).join(', ')}；请先删除这些 .git 再同步资产`
  }
  return null
}

// 门禁信息在 plan / result 里的统一形状（桌面与 CLI 都消费这几个字段）
interface SyncGateFields {
  syncState: SyncGateState
  syncBranch: string
  syncInitialCommit?: string
  syncTip?: string
  syncError?: string
}

function gateFields(gate: SyncGate): SyncGateFields {
  return {
    syncState: gate.state,
    syncBranch: gate.branch,
    ...(gate.initialCommit ? { syncInitialCommit: gate.initialCommit } : {}),
    ...(gate.tip ? { syncTip: gate.tip } : {}),
    ...(gate.error ? { syncError: gate.error } : {}),
  }
}

function pickGateFields(obj: SyncGateFields): SyncGateFields {
  return {
    syncState: obj.syncState,
    syncBranch: obj.syncBranch,
    ...(obj.syncInitialCommit ? { syncInitialCommit: obj.syncInitialCommit } : {}),
    ...(obj.syncTip ? { syncTip: obj.syncTip } : {}),
    ...(obj.syncError ? { syncError: obj.syncError } : {}),
  }
}

function failurePlan(error: string, gate: SyncGate): AssetSyncPlan {
  return {
    success: false,
    error,
    counts: emptyCounts(),
    total: 0,
    untrackedFiles: [],
    modifiedFiles: [],
    normalizeFiles: [],
    hasChanges: false,
    stalePending: 0,
    binaryFiles: [],
    skipped: [],
    skippedCounts: emptySkipCounts(),
    ...gateFields(gate),
  }
}

function failureResult(error: string, gate: SyncGateFields): AssetSyncResult {
  return {
    success: false,
    error,
    changed: false,
    normalizedFiles: [],
    addedFiles: [],
    modifiedFiles: [],
    counts: emptyCounts(),
    total: 0,
    stalePending: 0,
    binaryFiles: [],
    skipped: [],
    skippedCounts: emptySkipCounts(),
    ...pickGateFields(gate),
  }
}

// ---------- 受影响的过期待审条目 ----------

// 待审条目里会被本次同步弄得 stale 的条数：
// - 已经 stale 的（本来就过时）
// - 资产本次会被改动的（入队时的 baseRef 与新 HEAD 不再相同）
// 旧条目（没有 baseRef）不参与基线校验（approve 也放行），因此不计入。
// 只读队列，不删除、不改写任何条目。
function countAffectedPending(root: string, touchedAssets: Set<string>): number {
  let count = 0
  for (const entry of listQueue(root, 'pending')) {
    if (entry.baseRef === undefined) continue
    if (entry.stale === true || touchedAssets.has(`${entry.kind}/${entry.name}`)) count += 1
  }
  return count
}

// ---------- 规划（纯读） ----------

export function planAssetSync(root: string): AssetSyncPlan {
  const gate = getSyncGate(root)
  const blocked = syncBlockReason(root)
  if (blocked) return failurePlan(blocked, gate)
  if (gate.state === 'error') {
    return failurePlan(`同步状态校验失败: ${gate.error || '无法校验首次同步状态'}`, gate)
  }

  const status = readStatusEntries(root)
  if (status.error) return failurePlan(status.error, gate)
  const entries = status.entries ?? []
  const statusByPath = new Map<string, StatusEntry>()
  for (const entry of entries) statusByPath.set(entry.path, entry)

  const counts = emptyCounts()
  const skipped: AssetSyncSkippedFile[] = []
  const skippedCounts = emptySkipCounts()
  const untrackedFiles: string[] = []
  const modifiedFiles: string[] = []
  const normalizeFiles: AssetSyncNormalizeFile[] = []
  const binaryFiles: string[] = []
  const livePaths = new Set<string>()
  // 规范化写入的时间戳（plan 只用于判定「字段是否有变化」与列出字段名，不落盘）
  const at = new Date().toISOString()

  for (const file of walkAssetFiles(root)) {
    const kind = file.kind
    const reason = classifySkip(file.relPath)
    if (reason) {
      skipped.push({ path: file.relPath, kind, reason })
      skippedCounts[reason] += 1
      continue
    }
    livePaths.add(file.relPath)
    const count = counts[kind]
    count.total += 1

    const entry = statusByPath.get(file.relPath)
    const gitChanged = !!entry
    if (entry?.untracked) {
      count.untracked += 1
      untrackedFiles.push(file.relPath)
    } else if (entry) {
      count.modified += 1
      modifiedFiles.push(file.relPath)
    }

    // 规范化：只对文本类主文件（二进制/非 UTF-8 原样入库，不补审核标记）；
    // reviewStatus 已是 approved 且有 reviewedAt 的不动（幂等）
    let needsNormalize = false
    const nonText = isNonTextFile(file.relPath, file.abs)
    if (nonText) binaryFiles.push(file.relPath)
    const primary = file.symlink || nonText ? null : primaryAssetOf(file.relPath)
    if (primary) {
      // 已判定为合法 UTF-8 文本，这里可以按文本读
      const raw = fs.readFileSync(file.abs, 'utf-8')
      const statusField = readFrontmatterField(raw, 'reviewStatus')
      const reviewedAt = readFrontmatterField(raw, 'reviewedAt')
      const hasReviewedAt = !!reviewedAt && reviewedAt.trim() !== ''
      if (statusField !== 'approved' || !hasReviewedAt) {
        // 与 approve 共用同一份字段集实现：字段有变化才计入（无变化不写盘）
        const next = approvedContent(raw, at)
        if (next !== raw) {
          const fields: string[] = []
          if (statusField !== 'approved') fields.push('reviewStatus')
          if (!hasReviewedAt) fields.push('reviewedAt')
          normalizeFiles.push({ path: file.relPath, kind, name: primary.name, fields })
          count.normalize += 1
          needsNormalize = true
        }
      }
    }

    if (!gitChanged && !needsNormalize) count.unchanged += 1
  }

  // 工作区里已跟踪但磁盘上已不存在的文件（删除）：不在 walk 结果里，但删除同属工作区改动，
  // 需要随同步一起提交（否则工作区永远不干净）。只提交删除，不删除磁盘上的任何文件。
  for (const entry of entries) {
    if (entry.untracked || livePaths.has(entry.path)) continue
    const kind = assetKindOf(entry.path)
    if (!kind) continue
    const reason = classifySkip(entry.path)
    if (reason) {
      // 被排除项（instance / .review.json / 域外…）：不 stage；磁盘上存在的已在上面记过，不重复记
      if (!skipped.some((item) => item.path === entry.path)) {
        skipped.push({ path: entry.path, kind, reason })
        skippedCounts[reason] += 1
      }
      continue
    }
    modifiedFiles.push(entry.path)
    counts[kind].total += 1
    counts[kind].modified += 1
  }

  const candidates = uniqSorted([
    ...untrackedFiles,
    ...modifiedFiles,
    ...normalizeFiles.map((item) => item.path),
  ])
  const touchedAssets = new Set<string>()
  for (const relPath of candidates) {
    const key = assetKeyOfPath(relPath)
    if (key) touchedAssets.add(key)
  }

  return {
    success: true,
    counts,
    total: ASSET_KINDS.reduce((sum, kind) => sum + counts[kind].total, 0),
    untrackedFiles: uniqSorted(untrackedFiles),
    modifiedFiles: uniqSorted(modifiedFiles),
    normalizeFiles: normalizeFiles.sort((a, b) => a.path.localeCompare(b.path)),
    hasChanges: candidates.length > 0,
    stalePending: countAffectedPending(root, touchedAssets),
    binaryFiles: uniqSorted(binaryFiles),
    skipped: skipped.sort((a, b) => a.path.localeCompare(b.path) || a.reason.localeCompare(b.reason)),
    skippedCounts,
    ...gateFields(gate),
  }
}

// ---------- 提交信息 ----------

const SYNC_BODY_MAX_FILES_PER_KIND = 8
const SYNC_MESSAGE_MAX_LENGTH = 2000

function buildSyncCommitMessage(plan: AssetSyncPlan, normalizedFiles: string[], referenceFiles: string[] = []): string {
  const stagePaths = uniqSorted([...plan.untrackedFiles, ...plan.modifiedFiles, ...normalizedFiles, ...referenceFiles])
  const assetKeys = new Set<string>()
  for (const relPath of stagePaths) {
    const key = assetKeyOfPath(relPath)
    if (key) assetKeys.add(key)
  }
  // N = 本次同步涉及的资产数（规范化 + 新增 + 修改都算同一份资产只计一次）
  const assetCount = assetKeys.size > 0 ? assetKeys.size : stagePaths.length
  const title = `chore(review): 同步 ${assetCount} 个资产`

  const detail: string[] = []
  for (const kind of ASSET_KINDS) {
    const files = stagePaths.filter((p) => p.startsWith(`${kind}/`))
    if (files.length === 0) continue
    const added = plan.untrackedFiles.filter((p) => p.startsWith(`${kind}/`)).length
    const normalized = normalizedFiles.filter((p) => p.startsWith(`${kind}/`)).length
    const modified = plan.modifiedFiles.filter((p) => p.startsWith(`${kind}/`)).length
    const shown = files.slice(0, SYNC_BODY_MAX_FILES_PER_KIND)
    const more = files.length - shown.length
    detail.push(
      `- ${kind}（新增 ${added}、修改 ${modified}、规范化 ${normalized}）: ${shown.join(', ')}${more > 0 ? ` 等 ${files.length} 个文件` : ''}`,
    )
  }

  let message = `${title}\n\n${detail.join('\n')}`
  if (message.length > SYNC_MESSAGE_MAX_LENGTH) {
    // 超长截断：保留尽可能多的整行，末尾标注已截断（不截断行中间，保证每条明细完整可读）
    const suffix = `\n…（已截断，本次同步共 ${stagePaths.length} 个文件）`
    const kept: string[] = []
    let size = title.length + 2 + suffix.length
    for (const line of detail) {
      if (size + line.length + 1 > SYNC_MESSAGE_MAX_LENGTH) break
      kept.push(line)
      size += line.length + 1
    }
    message = `${title}\n\n${kept.join('\n')}${suffix}`
  }
  return message
}

// ---------- 执行 ----------

export function applyAssetSync(root: string): AssetSyncResult {
  const plan = planAssetSync(root)
  const planGate = pickGateFields(plan)
  if (!plan.success) return failureResult(plan.error || '生成同步计划失败', planGate)

  const carry = {
    counts: plan.counts,
    total: plan.total,
    stalePending: plan.stalePending,
    binaryFiles: plan.binaryFiles,
    skipped: plan.skipped,
    skippedCounts: plan.skippedCounts,
    ...planGate,
  }
  const withCarry = (error: string): AssetSyncResult => ({ ...failureResult(error, planGate), ...carry })

  // 首次同步门禁：已同步（选中分支 tip != 初始化提交）时直接返回，不写盘、不提交
  if (plan.syncState === 'synced') {
    return {
      success: true,
      changed: false,
      alreadySynced: true,
      normalizedFiles: [],
      addedFiles: [],
      modifiedFiles: [],
      referenceFiles: [],
      referenceSkipped: [],
      referenceIgnored: [],
      referenceUnresolved: [],
      scanIgnored: [],
      ...carry,
    }
  }

  // 引用生成先只读规划：主文档正文/flow.json 解析失败只跳过该单项并记录。
  const scan = scanAssets(root)
  const names = assetNameIndex(scan)
  const referenceSkipped: { path: string; error: string }[] = scan.issues.map((issue) => ({ ...issue }))
  const referenceWrites: { path: string; content: string }[] = []
  const referenceIgnored: IgnoredReferenceLink[] = []
  const referenceUnresolved: UnresolvedReferenceLink[] = []
  for (const asset of scan.assets) {
    const rewritten = rewriteAssetReferences({
      kind: asset.kind,
      name: asset.name,
      content: asset.content,
      flowJson: asset.flowJson,
      knownSkills: names.skills,
      knownWorkflows: names.workflows,
    })
    if (rewritten.error) {
      referenceSkipped.push({ path: asset.path, error: rewritten.error })
      continue
    }
    referenceIgnored.push(...rewritten.ignored)
    referenceUnresolved.push(...rewritten.unresolved)
    if (rewritten.content !== asset.content) {
      referenceWrites.push({ path: asset.path, content: rewritten.content })
    }
  }

  if (!plan.hasChanges && referenceWrites.length === 0) {
    return {
      success: true,
      changed: false,
      normalizedFiles: [],
      addedFiles: [],
      modifiedFiles: [],
      referenceFiles: [],
      referenceSkipped: referenceSkipped.sort((a, b) => a.path.localeCompare(b.path)),
      referenceIgnored,
      referenceUnresolved,
      scanIgnored: scan.ignored,
      ...carry,
    }
  }

  // HEAD 必须落在配置的托管分支上：同步的提交不能掉进别的分支
  const ensured = ensureBranch(root)
  if (!ensured.success) return withCarry(ensured.error || '切换到托管分支失败')

  // 1) 引用：逐项写盘；某项失败只跳过该项，不阻断其它资产。
  const referenceFiles: string[] = []
  for (const write of referenceWrites) {
    try {
      fs.writeFileSync(path.join(repoDir(root), ...write.path.split('/')), write.content, 'utf-8')
      referenceFiles.push(write.path)
    } catch (e: any) {
      referenceSkipped.push({ path: write.path, error: e?.message ?? String(e) })
    }
  }
  referenceFiles.sort((a, b) => a.localeCompare(b))
  referenceSkipped.sort((a, b) => a.path.localeCompare(b.path) || a.error.localeCompare(b.error))

  // 2) 规范化：字段有变化才写盘（字段已齐全的文件不动 -> 幂等）
  const at = new Date().toISOString()
  const normalizedFiles: string[] = []
  try {
    for (const item of plan.normalizeFiles) {
      const abs = path.join(repoDir(root), ...item.path.split('/'))
      const raw = fs.readFileSync(abs, 'utf-8')
      const next = approvedContent(raw, at)
      if (next === raw) continue
      fs.writeFileSync(abs, next, 'utf-8')
      normalizedFiles.push(item.path)
    }
  } catch (e: any) {
    return withCarry(`写入审核标记失败: ${e?.message ?? String(e)}`)
  }
  normalizedFiles.sort((a, b) => a.localeCompare(b))

  // 3) 只 stage 纳入同步范围的路径（显式 pathspec，绝不用裸 `git add -A`：
  //    那会把 skills/**/instance/**、.review.json、.DS_Store、快照域外文件一起扫进提交）。
  //    二进制/非 UTF-8 已包含在 untrackedFiles/modifiedFiles 里：内容不改，原样入库。
  const stagePaths = uniqSorted([...plan.untrackedFiles, ...plan.modifiedFiles, ...normalizedFiles, ...referenceFiles])
  if (stagePaths.length === 0) {
    return {
      success: true,
      changed: false,
      normalizedFiles,
      addedFiles: [],
      modifiedFiles: [],
      referenceFiles,
      referenceSkipped,
      referenceIgnored,
      referenceUnresolved,
      scanIgnored: scan.ignored,
      ...carry,
    }
  }
  const pathspecs = stagePaths.map((p) => `:(literal)${p}`)
  const add = runGit(root, ['add', '-A', '--', ...pathspecs])
  if (add.status !== 0) return withCarry(gitError(add) || 'git add 失败')

  const staged = runGit(root, [
    '-c', 'core.quotepath=false',
    'diff', '--cached', '--name-only', '-z', '--',
    ...pathspecs,
  ])
  if (staged.status !== 0) return withCarry(gitError(staged) || '读取暂存区失败')
  const stagedPaths = String(staged.stdout || '').split('\0').filter(Boolean)
  if (stagedPaths.length === 0) {
    // 计划有改动但暂存区没有实际差异（内容已与 HEAD 一致）：不制造空提交
    return {
      success: true,
      changed: false,
      normalizedFiles,
      addedFiles: [],
      modifiedFiles: [],
      referenceFiles,
      referenceSkipped,
      referenceIgnored,
      referenceUnresolved,
      scanIgnored: scan.ignored,
      ...carry,
    }
  }

  // 4) 提交前自查：暂存区里不能出现被排除的路径（instance / .git / .DS_Store / .review.json / 快照域外）
  const allowed = new Set(stagePaths)
  const unexpected = stagedPaths.filter((p) => !allowed.has(p) || !isSnapshotRelPath(p) || skipByName(p) !== null)
  if (unexpected.length > 0) {
    return withCarry(`暂存区出现不属于同步范围的路径（已中止提交）: ${unexpected.slice(0, 10).join(', ')}`)
  }

  // 5) 一条总提交（path-limited：只提交本次同步的路径，不动用户先前暂存的其它内容）
  const commitMessage = buildSyncCommitMessage(plan, normalizedFiles, referenceFiles)
  const commit = runGit(root, [...identityArgs(), 'commit', '-m', commitMessage, '--', ...pathspecs])
  if (commit.status !== 0) return withCarry(gitError(commit) || 'git commit 失败')

  const hashRes = runGit(root, ['rev-parse', '--short', 'HEAD'])
  const commitHash = hashRes.status === 0 ? String(hashRes.stdout || '').trim() : undefined

  // 计数按实际写盘的规范化文件校正（plan 与实际之间若文件被改动）
  const counts = cloneCounts(plan.counts)
  for (const kind of ASSET_KINDS) {
    const planned = plan.counts[kind].normalize
    const actual = normalizedFiles.filter((p) => p.startsWith(`${kind}/`)).length
    if (planned !== actual) {
      counts[kind].normalize = actual
      counts[kind].unchanged += planned - actual
    }
  }

  return {
    success: true,
    changed: true,
    ...(commitHash ? { commitHash } : {}),
    commitMessage,
    normalizedFiles,
    addedFiles: plan.untrackedFiles,
    modifiedFiles: plan.modifiedFiles,
    referenceFiles,
    referenceSkipped,
    referenceIgnored,
    referenceUnresolved,
    scanIgnored: scan.ignored,
    ...carry,
    counts,
  }
}
