import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  type AssetKind,
  decodeSnapshotTextBuffer,
  isAssetKind,
  isDirKind,
  isSnapshotRelPath,
  isSnapshotTextFile,
  liveAssetBaseDir,
  normalizeAssetName,
  reviewQueueEntryDir,
} from './review-paths'
import {
  ABSENT_ASSET_REF,
  commitPaths,
  headAssetFiles,
  headAssetRef,
  headAssetTreeFiles,
  listGitTreePaths,
  managedStateDetail,
  readHeadAssetBytes,
  revertAssetWorktreeToHead,
  runGit,
} from './review-git'
import { type QueueFile, newerPendingTimestamp, readEntry, removeEntry, setEntryStatus } from './review-queue'
import { setFrontmatterFields } from './review-frontmatter'
import { type DiffFileResult, diffReviewFiles } from './review-diff'
import {
  type ReviewSource,
  approvalCommitMessage,
  legacySourceMessage,
  normalizeReviewSource,
  selfApproveOverrideMessage,
  selfApproveRejectedMessage,
} from './review-approver'
import { generateKnowledgeIndex } from './knowledge-index'
import { assetNameIndex, scanAssets } from './asset-scan'
import {
  type AssetReference,
  type IgnoredReferenceLink,
  type ReferenceDiagnostic,
  type UnresolvedReferenceLink,
  hasDeclaredReferenceField,
  rewriteReferenceFiles,
  validateReferenceFiles,
} from './reference'

export interface ApproveResult {
  success: boolean
  hash?: string
  message?: string
  error?: string
  // 审批人（--by 原样串）；GUI 旧路径没有审批人时不返回
  approver?: string
  // 快照来源；缺省/非法 = legacy（不返回该字段）
  source?: ReviewSource
  // 本次通过时快照没有来源（legacy），CLI 需要给 warning 并写 Source: legacy:unknown
  legacySource?: boolean
  // 本次通过走了 --allow-self-approve 自批逃生口（提交里有 Self-approved: true）
  selfApproved?: boolean
  // 需要提示给用户的警告（legacy / 自批逃生口）；CLI 文本输出逐条打印
  warnings?: string[]
  // HEAD 树里快照之外「不会被删」的文本文件（如快照域之外的 instance 段）：通过时一律保留，
  // 在这里如实回报。工作区未跟踪的手工文件不在 HEAD，一律当作没看到（不删、也不列入）
  skippedPruneFiles?: string[]
  // 本次通过实际删除的线上（HEAD）文本文件（不在快照内 = 作者在草稿里删掉了）。
  // 删除会给用户造成不可逆的数据变化，必须在结果里可见（P1-T3-1）
  deletedFiles?: string[]
  // 本次通过使用了 --force（显式逃生口），结果里必须标明是强制的
  forced?: boolean
  // --force 实际放过的拦截项（基线过期 / 越序），空数组不输出
  forcedOverrides?: string[]
  // reference 声明与正文解析集合不一致时的结构化明细
  referenceError?: {
    message: string
    missing: AssetReference[]
    extra: AssetReference[]
    diagnostics: ReferenceDiagnostic[]
  }
  referenceIgnored?: IgnoredReferenceLink[]
  referenceUnresolved?: UnresolvedReferenceLink[]
}

export interface RejectResult {
  success: boolean
  error?: string
}

export interface CommitEntry {
  hash: string
  date: string
  message: string
  kind: AssetKind
  name: string
  // 提交 trailer 解析出来的审批人（Reviewed-by），没有则 undefined
  approver?: string
  // 提交 trailer 解析出来的来源（Source），没有则 undefined（展示层回落 legacy）
  source?: string
  // 提交 trailer 解析出来的自批逃生口标记
  selfApproved?: boolean
}

export interface ReviewDetailFile {
  path: string
  liveContent: string | null
  snapshotContent: string
  // 快照内容不是合法 UTF-8 时置 true（正常链路不会出现：二进制不进快照）
  binary?: boolean
}

interface AtomicWriteOps {
  writeFileSync: (file: string, data: string, encoding: 'utf-8') => void
  renameSync: (oldPath: string, newPath: string) => void
  existsSync: (file: string) => boolean
  unlinkSync: (file: string) => void
}

const DEFAULT_ATOMIC_WRITE_OPS: AtomicWriteOps = {
  writeFileSync: (file, data, encoding) => fs.writeFileSync(file, data, encoding),
  renameSync: (oldPath, newPath) => fs.renameSync(oldPath, newPath),
  existsSync: (file) => fs.existsSync(file),
  unlinkSync: (file) => fs.unlinkSync(file),
}

/** 同目录 tmp + rename；测试可注入 rename 失败，原目标文件始终保持完整。 */
export function atomicWriteTextFileSync(
  target: string,
  content: string,
  ops: AtomicWriteOps = DEFAULT_ATOMIC_WRITE_OPS,
): void {
  const tmpPath = `${target}.${process.pid}.${Date.now()}.tmp`
  try {
    ops.writeFileSync(tmpPath, content, 'utf-8')
    ops.renameSync(tmpPath, target)
  } catch (e) {
    try {
      if (ops.existsSync(tmpPath)) ops.unlinkSync(tmpPath)
    } catch {
      // 清理失败不覆盖原始写入错误
    }
    throw e
  }
}

function defaultCommitMessage(kind: AssetKind, name: string, ts: string): string {
  return `chore(${kind}): ${name} ${ts}`
}

// 基线标识的人类可读形式（错误文案用）：短 SHA 足够定位，absent 要说清楚是「线上还没有」
function baseRefLabel(ref: string): string {
  return ref === ABSENT_ASSET_REF ? 'HEAD 中尚不存在该资产' : `HEAD:${ref.slice(0, 8)}`
}

/**
 * 基线校验：快照入队时基于的线上内容是否已被越过。
 *
 * 只比对「该资产在 HEAD 里的标识」（单文件 blob、目录型 tree），而不是整个 commit：
 * 其它资产、INDEX.md 重算导致的 HEAD 前进不应该秒杀一条本来正确的快照。
 *
 * 三处共用这一份判定，口径必须一致：审核通过时的拦截（approveEntry）、单条详情（getEntryDetail
 * 的 stale）、审核列表批量标注（review-queue 的 markStale）。
 */
function checkBaseRef(
  root: string,
  entry: { kind: AssetKind; name: string; baseRef?: string },
): { stale: boolean; error?: string; message?: string } {
  // 旧条目（没有 baseRef）走原逻辑：不做基线校验，不得因此报错
  if (entry.baseRef === undefined) return { stale: false }
  const current = headAssetRef(root, entry.kind, entry.name)
  if (current.error) return { stale: false, error: current.error }
  if (current.ref === entry.baseRef) return { stale: false }
  return {
    stale: true,
    message: `该待审快照入队时基于 ${baseRefLabel(entry.baseRef)}，线上当前已是 ${baseRefLabel(String(current.ref))}，通过它会把线上内容回退到旧版本。请基于最新线上内容重新编辑后再提交审核；确认要以该旧快照为准时可用 CLI 的 --force 强制通过`,
  }
}

// 通过后线上文件即「已通过」：统一写 reviewStatus / reviewedAt / approver（六类资产完全一致，无知识专属逻辑）。
// 导出给 review-sync（一键同步资产）复用：审核标记的字段集只有这一份实现，sync 不得自己拼字段。
// approver 缺省（GUI 旧路径 / sync）时不写该字段——「没有就跳过」，不新建并行记录。
export function approvedContent(content: string, at: string, approver?: string): string {
  return setFrontmatterFields(content, {
    reviewStatus: 'approved',
    reviewedAt: at,
    ...(approver ? { approver } : {}),
  })
}

// 快照之外的「线上」文件按 HEAD 树分类（相对资产根）：
// - 文本 + 快照域内（isSnapshotRelPath）： deletable（都在 HEAD 里 = 已跟踪，通过时全部可删）；
// - 文本 + 快照域之外（如 skills/<n>/…/instance/…）： preserved（永不删，返回值里回报）；
// - 非文本（二进制 / 非法 UTF-8）： binary（不删、不进候选，单独列出）。
// 工作区里未跟踪的手工文件（不在 HEAD）不是候选：不删、也不列为 preserved（当作没看到）。
function classifyHeadFilesOutsideSnapshot(
  root: string,
  kind: AssetKind,
  name: string,
  snapshotRelPaths: Set<string>,
): { deletable: string[]; preserved: string[]; binary: string[] } {
  const deletable: string[] = []
  const preserved: string[] = []
  const binary: string[] = []
  for (const relPath of headAssetTreeFiles(root, kind, name)) {
    if (snapshotRelPaths.has(relPath)) continue
    const buf = readHeadAssetBytes(root, kind, name, relPath)
    // 来自 HEAD 树的文件正常应能读到字节；读不到按不可判处理，绝不当成可删
    const text = buf === null ? null : decodeSnapshotTextBuffer(relPath, buf)
    if (text === null) {
      if (isDirKind(kind)) binary.push(relPath)
      continue
    }
    // 与入队同一份谓词：enqueue 不会写进快照的路径，prune 一律不删
    if (!isSnapshotRelPath(relPath)) preserved.push(relPath)
    else deletable.push(relPath)
  }
  return { deletable: deletable.sort(), preserved: preserved.sort(), binary: binary.sort() }
}

// 空目录清理：只删空目录（有内容一律保留），资产根目录本身不删
function removeEmptyLiveDirs(kind: AssetKind, liveBase: string): void {
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name === '.review.json' || item.name === '.git') continue
      if (kind === 'workflows' && item.name === 'instance') continue
      if (item.isDirectory()) walk(path.join(dir, item.name))
    }
    if (dir === liveBase) return
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir)
    } catch {
      // 清理失败不影响入库（目录还在，但没有文件）
    }
  }
  walk(liveBase)
}

// 目录型资产：通过 = 线上（HEAD）与该快照全量一致。快照里没有的「文本文件」从线上删掉
// （= 编辑器草稿里删掉的），但运行期目录（instance/）、快照域之外的路径与二进制文件永不删。
// 删除候选全部来自 HEAD 树（= 已跟踪）：工作区未跟踪的手工文件不在 HEAD，不删也不提示。
// unlink 容忍磁盘上本来就没有那个文件（ENOENT 不算失败）。
function pruneLiveToSnapshot(
  root: string,
  kind: AssetKind,
  name: string,
  liveBase: string,
  snapshotRelPaths: Set<string>,
): { deleted: string[]; preserved: string[] } {
  const { deletable, preserved } = classifyHeadFilesOutsideSnapshot(root, kind, name, snapshotRelPaths)
  for (const relPath of deletable) {
    try {
      fs.unlinkSync(path.join(liveBase, ...relPath.split('/')))
    } catch (e: any) {
      if (e?.code !== 'ENOENT') throw e
    }
  }
  if (deletable.length > 0) removeEmptyLiveDirs(kind, liveBase)
  return { deleted: deletable, preserved }
}

// 通过：先重解析校验 reference → 快照写 approved → 按相对路径落盘（目录型资产与快照对齐）
// → 该资产一条提交 → 删快照
// TODO(eval-strength): 若后续要把 review approve 接入资产后验强度，自动记分钩子应放在这里
// （成功落盘 + 提交之后），记 agree +1；本切片不接入，避免审核动作产生隐式副作用。
export function approveEntry(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
  opts?: { message?: string; force?: boolean; by?: string; allowSelfApprove?: boolean },
): ApproveResult {
  const managed = managedStateDetail(root)
  if (managed.state === 'none') return { success: false, error: '尚未开启资产托管' }
  if (managed.state === 'error') {
    return { success: false, error: `资产托管仓库不可用，审核通过已中止: ${managed.error}` }
  }
  const norm = normalizeAssetName(name)
  if (!norm) return { success: false, error: `非法资产名: ${name}` }
  const entry = readEntry(root, kind, norm, ts)
  if (!entry) return { success: false, error: '待审条目不存在' }
  if (entry.status !== 'pending') return { success: false, error: '该条目已被处理' }

  // 审批人与来源（写盘前最前面判定，自批必须零副作用拒绝）：
  // - by：CLI 已保证必填且格式合法；GUI 旧路径不传，则不加 Reviewed-by / 不做自批判定。
  // - provenance：快照 metadata 里的 { kind, ref, actor }；缺省/非法 = legacy。
  const approver = typeof opts?.by === 'string' && opts.by.trim() ? opts.by.trim() : undefined
  const source = normalizeReviewSource(entry.provenance)
  const selfApprove = !!source && !!approver && source.actor === approver
  if (selfApprove && opts?.allowSelfApprove !== true) {
    return { success: false, error: selfApproveRejectedMessage }
  }
  const selfApproved = selfApprove && opts?.allowSelfApprove === true
  const legacySource = source === null
  const warnings: string[] = []
  if (legacySource) warnings.push(legacySourceMessage)
  if (selfApproved) warnings.push(selfApproveOverrideMessage)

  // 写盘前最后一处闸门：重新解析快照正文（工作流还含 flow.json），声明集合必须与实际集合一致。
  // 必须在 revertAssetWorktreeToHead 之前执行，校验失败时不能先破坏工作区手改。
  let referenceIgnored: IgnoredReferenceLink[] = []
  let referenceUnresolved: UnresolvedReferenceLink[] = []
  if (entry.primaryRelPath) {
    const names = assetNameIndex(scanAssets(root))

    // 旧待审快照兼容：主 md 完全没有 reference 字段时视为“尚未生成”，先按正文生成再校验。
    // 只有字段已存在但与正文不一致时才拒绝，避免上线前的历史条目被卡死。
    const primary = entry.files.find((file) => file.relPath === entry.primaryRelPath)
    if (primary && !hasDeclaredReferenceField(primary.content)) {
      const generated = rewriteReferenceFiles({
        kind,
        name: norm,
        files: entry.files,
        knownSkills: names.skills,
        knownWorkflows: names.workflows,
      })
      if (generated.error) {
        const message = `待审快照的 reference 自动生成失败: ${generated.error}`
        return {
          success: false,
          error: message,
          referenceError: {
            message: generated.error,
            missing: generated.missing,
            extra: generated.extra,
            diagnostics: generated.diagnostics,
          },
          ...(generated.ignored.length > 0 ? { referenceIgnored: generated.ignored } : {}),
          ...(generated.unresolved.length > 0 ? { referenceUnresolved: generated.unresolved } : {}),
        }
      }
      const generatedPrimary = generated.files.find((file) => file.relPath === entry.primaryRelPath)
      if (!generatedPrimary) {
        return { success: false, error: 'reference 自动生成后找不到待审快照主 Markdown' }
      }
      const queuePath = path.join(
        reviewQueueEntryDir(root, kind, norm, ts),
        ...generatedPrimary.relPath.split('/'),
      )
      try {
        atomicWriteTextFileSync(queuePath, generatedPrimary.content)
      } catch (e: any) {
        return { success: false, error: `写回待审快照 reference 失败: ${e?.message ?? String(e)}` }
      }
      entry.files = generated.files
    }

    const validation = validateReferenceFiles({
      kind,
      name: norm,
      files: entry.files,
      knownSkills: names.skills,
      knownWorkflows: names.workflows,
    })
    referenceIgnored = validation.ignored
    referenceUnresolved = validation.unresolved
    if (!validation.valid) {
      const message = `待审快照的 reference 声明与正文解析结果不一致，已拒绝通过: ${validation.error || '校验失败'}`
      return {
        success: false,
        error: message,
        referenceError: {
          message: validation.error || '校验失败',
          missing: validation.missing,
          extra: validation.extra,
          diagnostics: validation.diagnostics,
        },
        ...(validation.ignored.length > 0 ? { referenceIgnored: validation.ignored } : {}),
        ...(validation.unresolved.length > 0 ? { referenceUnresolved: validation.unresolved } : {}),
      }
    }
  }

  // 越序 / 基线拦截（两条都保留）：
  // - 越序：同资产还有更新的待审快照（两条都未通过时拦住，P2-6）
  // - 基线：快照入队时基于的线上内容已被越过。先过新、后过旧时旧快照已是唯一 pending，
  //   越序检查失效，必须靠基线比对拦住（P1：旧快照曾能静默把线上换回旧版本）
  const force = opts?.force === true
  const newer = newerPendingTimestamp(root, kind, norm, ts)
  const base = checkBaseRef(root, entry)
  if (!force) {
    if (newer) {
      return {
        success: false,
        error: `同资产存在更新的待审快照 ${newer}，现在通过 ${ts} 会把线上内容回退到旧版本。请先通过较新的快照；确认要以旧快照为准时可用 CLI 的 --force 强制通过`,
      }
    }
    if (base.error) {
      return { success: false, error: `无法确认线上当前版本，已中止通过: ${base.error}` }
    }
    if (base.stale) return { success: false, error: base.message || '快照基线已落后于线上，已中止通过' }
  }
  // --force 是显式逃生口：放行，但把实际放过的拦截项如实回报，不能静默强制
  const forcedOverrides: string[] = []
  if (force) {
    if (newer) forcedOverrides.push(`同资产存在更新的待审快照 ${newer}`)
    if (base.error) forcedOverrides.push(`无法读取线上当前版本（${base.error}），未做基线校验`)
    else if (base.stale) forcedOverrides.push(base.message || '快照基线已落后于线上')
  }

  const at = new Date().toISOString()
  const baseMessage = (opts?.message || '').trim() || defaultCommitMessage(kind, norm, ts)
  // 提交信息追加审批 trailer（Reviewed-by / Source / 可选 Self-approved）：审计信息必须随资产一起提交
  const message = approvalCommitMessage(baseMessage, { by: approver, source, selfApproved })
  const relPaths: string[] = []
  const liveBase = liveAssetBaseDir(root, kind, norm)
  const dirKind = isDirKind(kind)
  const repoBase = dirKind ? `${kind}/${norm}` : kind
  const snapshotRelPaths = new Set(entry.files.map((file) => file.relPath))
  const skippedPruneFiles: string[] = []
  const deletedFiles: string[] = []

  // 1) 先把工作区已跟踪的手动变更整体回退到 HEAD（重置 index + 工作区）：
  //    工作区变干净，后续写入的快照就是该资产范围的新线上；
  //    untracked / ignored 文件（reviewQueue、手工未跟踪文件等）不受 reset --hard 影响。
  const reverted = revertAssetWorktreeToHead(root)
  if (!reverted.success) {
    return { success: false, error: `回退工作区手动变更失败: ${reverted.error || 'git reset 失败'}` }
  }

  try {
    for (const file of entry.files) {
      const content = file.relPath === entry.primaryRelPath
        ? approvedContent(file.content, at, approver)
        : file.content
      const target = path.join(liveBase, ...file.relPath.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content, 'utf-8')
      // 提交范围精确到本次写入的文件：未跟踪的遗留文件不在这份名单里，
      // 于是不会被 `git add -A <资产目录>` 顺手提交成「已审核内容」
      relPaths.push(`${repoBase}/${file.relPath}`)
    }
    // 目录型资产：快照是资产全量镜像，HEAD 里多出来的快照域内文本文件即已删除（删除也进暂存区）
    if (dirKind) {
      const pruned = pruneLiveToSnapshot(root, kind, norm, liveBase, snapshotRelPaths)
      relPaths.push(...pruned.deleted.map((relPath) => `${repoBase}/${relPath}`))
      deletedFiles.push(...pruned.deleted)
      skippedPruneFiles.push(...pruned.preserved)
    }
    // 知识通过后按「线上（HEAD）全部知识」重算全局索引（设计：INDEX.md 的再生成放在审核通过时）。
    // 只在 INDEX.md 已在 HEAD 里时重算，避免凭空创建用户没启用的索引文件；工作区未提交的手工 INDEX 当作没看到。
    if (kind === 'knowledges' && norm.toLowerCase() !== 'index') {
      if (headAssetFiles(root, 'knowledges', 'INDEX').length > 0) {
        const indexPath = path.join(root, '.ocean', 'knowledges', 'INDEX.md')
        const entries = collectLiveKnowledgeEntries(root, entry.files)
        fs.mkdirSync(path.dirname(indexPath), { recursive: true })
        fs.writeFileSync(indexPath, generateKnowledgeIndex(entries), 'utf-8')
        relPaths.push('knowledges/INDEX.md')
      }
    }
  } catch (e: any) {
    // 落盘失败时保留快照，便于重新通过；已写入的部分文件按设计不回收
    return { success: false, error: `写入线上文件失败: ${e?.message ?? String(e)}` }
  }

  const commit = commitPaths(root, relPaths, message)
  if (!commit.success) {
    // 提交失败保留快照（线上文件已是新内容但未提交，设置页展示未提交变更）
    return { success: false, error: commit.error || '提交失败' }
  }

  removeEntry(root, kind, norm, ts)
  return {
    success: true,
    hash: commit.hash,
    message,
    ...(approver ? { approver } : {}),
    ...(source ? { source } : {}),
    ...(legacySource ? { legacySource: true } : {}),
    ...(selfApproved ? { selfApproved: true } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(deletedFiles.length > 0 ? { deletedFiles } : {}),
    ...(skippedPruneFiles.length > 0 ? { skippedPruneFiles } : {}),
    ...(force ? { forced: true } : {}),
    ...(forcedOverrides.length > 0 ? { forcedOverrides } : {}),
    ...(referenceIgnored.length > 0 ? { referenceIgnored } : {}),
    ...(referenceUnresolved.length > 0 ? { referenceUnresolved } : {}),
  }
}

// 知识文件相对 knowledges/ 的路径 → 索引条目（排除 INDEX.md、. 开头、快照域外）；不合格返回 null
function knowledgeIndexEntryOf(relPath: string): { name: string; category?: string } | null {
  if (!isSnapshotRelPath(relPath)) return null
  const segs = relPath.split('/')
  if (segs.some((seg) => seg.startsWith('.'))) return null
  if (!relPath.toLowerCase().endsWith('.md')) return null
  const base = segs[segs.length - 1]
  if (base.toLowerCase() === 'index.md') return null
  const dir = segs.slice(0, -1).join('/')
  return { name: base.replace(/\.md$/i, ''), ...(dir ? { category: dir } : {}) }
}

// 线上（HEAD 树）全部知识（排除 INDEX.md、. 开头），供 INDEX.md 重算使用；不再看 status。
// overlay = 本次通过写入的快照文件（新知识还不在 HEAD 里）：通过后的树以它为权威，索引必须包含它。
function collectLiveKnowledgeEntries(
  root: string,
  overlay: readonly QueueFile[] = [],
): Array<{ name: string; category?: string }> {
  const byRel = new Map<string, { name: string; category?: string }>()
  const tree = listGitTreePaths(root, 'HEAD', 'knowledges')
  for (const repoPath of tree.paths || []) {
    if (!repoPath.startsWith('knowledges/')) continue
    const relPath = repoPath.slice('knowledges/'.length)
    const entry = knowledgeIndexEntryOf(relPath)
    if (entry) byRel.set(relPath, entry)
  }
  for (const file of overlay) {
    const entry = knowledgeIndexEntryOf(file.relPath)
    if (entry) byRel.set(file.relPath, entry)
    else byRel.delete(file.relPath)
  }
  return [...byRel.values()]
}

// 审核详情：快照内容与线上（HEAD）当前内容逐文件配对，供审核页 diff。
// 线上（HEAD）存在但不在快照内的二进制文件单独列出（标注「二进制文件（不参与 diff）」）：
// 它们不进快照、不参与 diff，也不会在通过时被改写（P1-1）。
// deletedFiles：快照之外、HEAD 里快照域内的文本文件——**通过就会被删掉**。审核页必须在点「通过」之前
// 把它们列出来（P1-T3-1：删除可以发生，但不能静默）。
// 注意：这里的「会删」是按当前线上（HEAD）算出的假设结果。条目 stale（基线已落后）时现在通过会被拒绝，
// 删除只在 --force 强过时发生 —— 所以本函数一并给出 stale，调用方不得把「会删」当成「点通过就删」。
// skippedPruneFiles：HEAD 里快照之外的文本文件里「不会被删」的部分（如 skills/<n>/…/instance/…）——
// 通过时保留，审核页用一行说明告知用户。工作区未跟踪的手工文件不在 HEAD，当作没看到（不列）。
export function getEntryDetail(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
): {
  success: boolean
  error?: string
  files?: ReviewDetailFile[]
  binaryFiles?: string[]
  deletedFiles?: string[]
  skippedPruneFiles?: string[]
  // 快照基线已落后于线上（与通过时的拦截同一份判定，也与 review list --json 的 stale 同源）：
  // true 时该条目现在通过会被拒绝，deletedFiles 只在 --force 强过时才会真的发生
  stale: boolean
} {
  const norm = normalizeAssetName(name)
  // 失败分支的 stale 恒为 false：读不到条目时不给「已过时」结论（与 review-queue 的 markStale
  // 同一取舍：读不到就不误报，真正的拦截在通过时）
  if (!norm) return { success: false, error: `非法资产名: ${name}`, stale: false }
  const entry = readEntry(root, kind, norm, ts)
  if (!entry) return { success: false, error: '待审条目不存在', stale: false }

  const snapshotRelPaths = new Set(entry.files.map((f) => f.relPath))
  const files = entry.files.map((file) => {
    const headBuf = readHeadAssetBytes(root, kind, norm, file.relPath)
    const liveContent = headBuf === null ? null : decodeSnapshotTextBuffer(file.relPath, headBuf)
    return {
      path: file.relPath,
      liveContent,
      snapshotContent: file.content,
      // 与写入门禁/快照收集同一判定：HEAD 有该文件时用其内容判文本；不在 HEAD（新文件）按扩展名规则
      binary: headBuf === null
        ? !isSnapshotTextFile(file.relPath, null)
        : liveContent === null,
    }
  })

  // 与通过时的 prune 完全同一份判定（同一个函数）：deletedFiles 会在通过时被删除，
  // skippedPruneFiles 会被保留（HEAD 里快照域之外的路径）；binaryFiles 单独列出
  const outside = classifyHeadFilesOutsideSnapshot(root, kind, norm, snapshotRelPaths)

  // 删除清单是按当前线上（HEAD）算的；这条快照能不能通过是另一件事（基线闸）
  const stale = checkBaseRef(root, entry).stale

  return {
    success: true,
    stale,
    files,
    binaryFiles: outside.binary,
    ...(outside.deletable.length > 0 ? { deletedFiles: outside.deletable } : {}),
    ...(outside.preserved.length > 0 ? { skippedPruneFiles: outside.preserved } : {}),
  }
}

export type ReviewEntryDiffFile = DiffFileResult

export interface ReviewEntryDiffResult {
  success: boolean
  error?: string
  // 有条目被剥过审核字段时的提示（与 diff 正文分开，由调用方单独一行输出）
  note?: string
  files: ReviewEntryDiffFile[]
  // 本次通过会从线上删除的文件（集合差异，diff 正文表达不出来）：与审核详情同一份判定
  deletedFiles?: string[]
  // 该条目基线已落后于线上（与通过时的拦截、review list 的 stale 同一份判定）：
  // true 时通过会被拒绝，deletedFiles 只描述「--force 强过会发生什么」，文本输出必须带上限定语
  stale: boolean
}

// 待审快照 vs 线上已通过版本的逐文件 diff（CLI `ocean review diff` / `show --diff` 的数据源）。
// 取数在 getEntryDetail（线上内容 + 快照内容），比较在 review-diff 的纯函数里，桌面端与本函数同一口径。
export function reviewEntryDiff(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
  opts?: { context?: number },
): ReviewEntryDiffResult {
  const detail = getEntryDetail(root, kind, name, ts)
  if (!detail.success) return { success: false, error: detail.error, files: [], stale: false }
  const res = diffReviewFiles(
    (detail.files ?? []).map((file) => ({
      relPath: file.path,
      before: file.liveContent,
      after: file.snapshotContent,
      binary: file.binary,
    })),
    opts,
  )
  return {
    success: true,
    stale: detail.stale,
    files: res.files,
    ...(res.note ? { note: res.note } : {}),
    ...(detail.deletedFiles && detail.deletedFiles.length > 0 ? { deletedFiles: detail.deletedFiles } : {}),
  }
}

// 拒绝：原因必填，只改队列快照，不产生 git 动作
// TODO(eval-strength): 若后续要把 review reject 接入资产后验强度，自动记分钩子应放在这里
// （setEntryStatus 成功之后），记 disagree -1；本切片不接入，避免审核动作产生隐式副作用。
export function rejectEntry(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
  reason: string,
): RejectResult {
  const managed = managedStateDetail(root)
  if (managed.state === 'error') {
    return { success: false, error: `资产托管仓库不可用，审核拒绝已中止: ${managed.error}` }
  }
  const trimmed = String(reason ?? '').trim()
  if (!trimmed) return { success: false, error: '拒绝原因不能为空' }
  const norm = normalizeAssetName(name)
  if (!norm) return { success: false, error: `非法资产名: ${name}` }
  const entry = readEntry(root, kind, norm, ts)
  if (!entry) return { success: false, error: '待审条目不存在' }
  if (entry.status !== 'pending') return { success: false, error: '该条目已被处理' }

  const ok = setEntryStatus(root, kind, norm, ts, 'rejected', {
    reason: trimmed,
    at: new Date().toISOString(),
  })
  return ok ? { success: true } : { success: false, error: '写入拒绝状态失败' }
}

// 已通过列表不单独存历史：读 git log，按六类路径过滤，每条 commit 一张卡
export function listApproved(root: string, limit: number = 200): CommitEntry[] {
  if (managedStateDetail(root).state !== 'managed') return []
  const n = Math.max(1, limit)
  const res = runGit(root, [
    '-c', 'core.quotepath=false',
    'log',
    '--name-status',
    `-n${n}`,
    '--format=%x1e%h%x09%cI%x09%s',
  ])
  if (res.status !== 0) return []

  // 审批 trailer（Reviewed-by / Source / Self-approved）在提交正文里；单独一次 git log 按短哈希取正文，
  // 避免把正文换行混进上一条 --name-status 的逐行解析，也避免每条提交再跑一次 git。
  const bodyByHash = new Map<string, string>()
  const bodies = runGit(root, ['-c', 'core.quotepath=false', 'log', `-n${n}`, '--format=%x1e%h%x1f%B'])
  if (bodies.status === 0) {
    for (const record of String(bodies.stdout || '').split('\x1e')) {
      const sep = record.indexOf('\x1f')
      if (sep < 0) continue
      const hash = record.slice(0, sep).trim()
      const body = record.slice(sep + 1)
      if (hash) bodyByHash.set(hash, body)
    }
  }

  const trailerValue = (body: string, key: string): string | undefined => {
    const re = new RegExp(`^${key}:\\s*(.+)$`, 'm')
    const m = body.match(re)
    return m ? m[1].trim() : undefined
  }

  const out: CommitEntry[] = []
  for (const block of String(res.stdout || '').split('\x1e')) {
    const lines = block.split('\n').filter((l) => l.trim())
    if (lines.length === 0) continue
    const [hash, date, ...subjectParts] = lines[0].split('\t')
    const message = subjectParts.join('\t')
    const body = bodyByHash.get(hash) ?? ''
    for (const line of lines.slice(1)) {
      // name-status 行：状态 + 制表符 + 路径（重命名时有两列）
      const cols = line.split('\t')
      if (cols.length < 2) continue
      const filePath = cols[cols.length - 1].trim()
      const asset = toAsset(filePath)
      if (!asset) continue
      const approver = trailerValue(body, 'Reviewed-by')
      const source = trailerValue(body, 'Source')
      const selfApproved = trailerValue(body, 'Self-approved') === 'true'
      out.push({
        hash,
        date,
        message,
        kind: asset.kind,
        name: asset.name,
        ...(approver ? { approver } : {}),
        ...(source ? { source } : {}),
        ...(selfApproved ? { selfApproved: true } : {}),
      })
      break
    }
  }
  return out
}

function toAsset(filePath: string): { kind: AssetKind; name: string } | null {
  const segs = filePath.split('/').filter(Boolean)
  if (segs.length < 2) return null
  const kind = segs[0]
  if (!isAssetKind(kind)) return null
  if (kind === 'skills' || kind === 'workflows') {
    return { kind, name: segs[1] }
  }
  const rel = segs.slice(1).join('/').replace(/\.md$/i, '')
  return { kind, name: rel }
}
