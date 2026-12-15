import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  type AssetKind,
  isAssetKind,
  isDirKind,
  isSnapshotRelPath,
  isSnapshotTextFile,
  liveAssetBaseDir,
  normalizeAssetName,
} from './review-paths'
import { commitPaths, managedStateDetail, runGit, ABSENT_ASSET_REF, headAssetRef } from './review-git'
import { newerPendingTimestamp, readEntry, removeEntry, setEntryStatus } from './review-queue'
import { setFrontmatterFields } from './review-frontmatter'
import { type DiffFileResult, diffReviewFiles } from './review-diff'
import { generateKnowledgeIndex } from './knowledge-index'

export interface ApproveResult {
  success: boolean
  hash?: string
  message?: string
  error?: string
  // 快照之外「不会被删」的线上文本文件（git 未跟踪的手写文件、快照域之外的路径）：通过时一律保留，
  // 在这里如实回报，否则用户会以为它们随通过一起被清理掉了（与 skippedBinaryFiles 同一类提示）
  skippedPruneFiles?: string[]
  // 本次通过实际删除的线上文件（已跟踪、不在快照内 = 作者在草稿里删掉了）。
  // 删除会给用户造成不可逆的数据变化，必须在结果里可见（P1-T3-1）
  deletedFiles?: string[]
  // 本次通过使用了 --force（显式逃生口），结果里必须标明是强制的
  forced?: boolean
  // --force 实际放过的拦截项（基线过期 / 越序），空数组不输出
  forcedOverrides?: string[]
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
}

export interface ReviewDetailFile {
  path: string
  liveContent: string | null
  snapshotContent: string
  // 快照内容不是合法 UTF-8 时置 true（正常链路不会出现：二进制不进快照）
  binary?: boolean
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

// 通过后线上文件即「已通过」：统一写 reviewStatus/ reviewedAt（六类资产完全一致，无知识专属逻辑）。
// 导出给 review-sync（一键同步资产）复用：审核标记的字段集只有这一份实现，sync 不得自己拼字段。
export function approvedContent(content: string, at: string): string {
  return setFrontmatterFields(content, { reviewStatus: 'approved', reviewedAt: at })
}

// 线上目录里「不在快照内」的文本文件（相对资产根的路径）：通过时的删除候选。
// 跳过运行期目录（workflows 的 instance/）、队列元数据与 .git；二进制/非文本文件永不进候选。
// 本函数只负责「线上有、快照里没有的文本文件」；能不能删由 classifyLiveFilesOutsideSnapshot
// 再做两道闸（快照域谓词 + git 是否已跟踪）。
function listLiveTextFilesOutsideSnapshot(
  kind: AssetKind,
  liveBase: string,
  snapshotRelPaths: Set<string>,
): string[] {
  if (!fs.existsSync(liveBase)) return []
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name === '.review.json' || item.name === '.git') continue
      if (kind === 'workflows' && item.name === 'instance') continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      const relPath = path.relative(liveBase, full).split(path.sep).join('/')
      if (snapshotRelPaths.has(relPath)) continue
      // 唯一判定：扩展名不是已知二进制且内容合法 UTF-8 才算文本；
      // 扩展名是文本但内容不是合法 UTF-8（GBK 的 .md）同样按二进制处理（不删、也不进快照）
      if (!isSnapshotTextFile(relPath, full)) continue
      out.push(relPath)
    }
  }
  walk(liveBase)
  return out.sort()
}

// 托管分支已跟踪的仓库内路径（git ls-files 命中）。
// 读不到（仓库不可用）时返回空集：宁可不删也不误删 —— 删错不可逆，漏删可以在下一次通过时补上。
function trackedRepoPaths(root: string, repoBase: string): Set<string> {
  const res = runGit(root, ['ls-files', '-z', '--', repoBase])
  if (res.status !== 0) return new Set()
  return new Set(String(res.stdout || '').split('\0').filter(Boolean))
}

// 快照之外的线上文本文件按「能否被视为作者删除」分流：
// - 快照域之外（enqueue 永远不会写进快照的路径，如 skills/<n>/…/instance/…）：保留。
//   快照里没有它不能解释成「作者删掉了」—— 那是两条规则不一致的产物（P1-T5-1）；
// - tracked：确实进过通过流程的资产内容，用户可以删（= 编辑器草稿里删掉了）；
// - untracked：手写/遗留文件，从未进过任何快照 → 保留，由调用方提示，不静默删。
function classifyLiveFilesOutsideSnapshot(
  root: string,
  kind: AssetKind,
  liveBase: string,
  snapshotRelPaths: Set<string>,
  repoBase: string,
): { deletable: string[]; preserved: string[] } {
  const candidates = listLiveTextFilesOutsideSnapshot(kind, liveBase, snapshotRelPaths)
  if (candidates.length === 0) return { deletable: [], preserved: [] }
  const tracked = trackedRepoPaths(root, repoBase)
  const deletable: string[] = []
  const preserved: string[] = []
  for (const relPath of candidates) {
    // 与入队同一份谓词：enqueue 不会写进快照的路径，prune 一律不删
    if (!isSnapshotRelPath(relPath)) {
      preserved.push(relPath)
      continue
    }
    if (tracked.has(`${repoBase}/${relPath}`)) deletable.push(relPath)
    else preserved.push(relPath)
  }
  return { deletable, preserved: preserved.sort() }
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

// 目录型资产：通过 = 线上与该快照全量一致。快照里没有的「文本文件」从线上删掉（= 编辑器草稿里删掉的），
// 但运行期目录（instance/）、队列元数据、.git、快照域之外的路径与二进制文件永不删。
// 二进制文件本来就不进快照（P1-1），这里删它等于直接丢用户数据。
// 只删「git 已跟踪」的文件：未跟踪的手写/遗留文件不是任何一次通过写进来的，删了就是丢数据，
// 一律保留并作为 skipped 返回值回报。
function pruneLiveToSnapshot(
  root: string,
  kind: AssetKind,
  liveBase: string,
  snapshotRelPaths: Set<string>,
  repoBase: string,
): { deleted: string[]; preserved: string[] } {
  const { deletable, preserved } = classifyLiveFilesOutsideSnapshot(root, kind, liveBase, snapshotRelPaths, repoBase)
  for (const relPath of deletable) fs.unlinkSync(path.join(liveBase, ...relPath.split('/')))
  if (deletable.length > 0) removeEmptyLiveDirs(kind, liveBase)
  return { deleted: deletable, preserved }
}

// 通过：快照写 approved → 按相对路径落盘（目录型资产与快照对齐）→ 该资产一条提交 → 删快照
export function approveEntry(
  root: string,
  kind: AssetKind,
  name: string,
  ts: string,
  opts?: { message?: string; force?: boolean },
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
  const message = (opts?.message || '').trim() || defaultCommitMessage(kind, norm, ts)
  const relPaths: string[] = []
  const liveBase = liveAssetBaseDir(root, kind, norm)
  const dirKind = isDirKind(kind)
  const repoBase = dirKind ? `${kind}/${norm}` : kind
  const snapshotRelPaths = new Set(entry.files.map((file) => file.relPath))
  const skippedPruneFiles: string[] = []
  const deletedFiles: string[] = []

  try {
    for (const file of entry.files) {
      const content = file.relPath === entry.primaryRelPath
        ? approvedContent(file.content, at)
        : file.content
      const target = path.join(liveBase, ...file.relPath.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content, 'utf-8')
      // 提交范围精确到本次写入的文件：未跟踪的遗留文件不在这份名单里，
      // 于是不会被 `git add -A <资产目录>` 顺手提交成「已审核内容」
      relPaths.push(`${repoBase}/${file.relPath}`)
    }
    // 目录型资产：快照是资产全量镜像，线上多出来的已跟踪文件即已删除（删除也进暂存区）
    if (dirKind) {
      const pruned = pruneLiveToSnapshot(root, kind, liveBase, snapshotRelPaths, repoBase)
      relPaths.push(...pruned.deleted.map((relPath) => `${repoBase}/${relPath}`))
      deletedFiles.push(...pruned.deleted)
      skippedPruneFiles.push(...pruned.preserved)
    }
    // 知识通过后按「线上全部知识」重算全局索引（设计：INDEX.md 的再生成放在审核通过时）。
    // 只在 INDEX.md 已存在时重算，避免凭空创建用户没启用的索引文件。
    if (kind === 'knowledges' && norm.toLowerCase() !== 'index') {
      const indexPath = path.join(root, '.ocean', 'knowledges', 'INDEX.md')
      if (fs.existsSync(indexPath)) {
        const entries = collectLiveKnowledgeEntries(root)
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
    ...(deletedFiles.length > 0 ? { deletedFiles } : {}),
    ...(skippedPruneFiles.length > 0 ? { skippedPruneFiles } : {}),
    ...(force ? { forced: true } : {}),
    ...(forcedOverrides.length > 0 ? { forcedOverrides } : {}),
  }
}

// 线上全部知识（排除 INDEX.md），供 INDEX.md 重算使用；线上即已通过，不再看 status
function collectLiveKnowledgeEntries(root: string): Array<{ name: string; category?: string }> {
  const base = path.join(root, '.ocean', 'knowledges')
  const out: Array<{ name: string; category?: string }> = []
  if (!fs.existsSync(base)) return out
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name.startsWith('.')) continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      if (!item.name.toLowerCase().endsWith('.md')) continue
      if (item.name.toLowerCase() === 'index.md') continue
      const relDir = path.relative(base, path.dirname(full)).split(path.sep).join('/')
      out.push({
        name: item.name.replace(/\.md$/i, ''),
        category: relDir || undefined,
      })
    }
  }
  walk(base)
  return out
}

// 审核详情：快照内容与线上当前内容逐文件配对，供审核页 diff。
// 线上存在但不在快照内的二进制文件单独列出（标注「二进制文件（不参与 diff）」）：
// 它们不进快照、不参与 diff，也不会在通过时被改写（P1-1）。
// deletedFiles：快照之外、git 已跟踪的线上文本文件——**通过就会被删掉**。审核页必须在点「通过」之前
// 把它们列出来（P1-T3-1：删除可以发生，但不能静默）。
// 注意：这里的「会删」是按当前线上算出的假设结果。条目 stale（基线已落后）时现在通过会被拒绝，
// 删除只在 --force 强过时发生 —— 所以本函数一并给出 stale，调用方不得把「会删」当成「点通过就删」。
// skippedPruneFiles：快照之外的线上文本文件里「不会被删」的部分（未跟踪的手写文件，
// 与快照域之外的路径如 skills/<n>/…/instance/…）——通过时保留，审核页用一行说明告知用户。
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

  const liveBase = liveAssetBaseDir(root, kind, norm)
  const snapshotRelPaths = new Set(entry.files.map((f) => f.relPath))
  const files = entry.files.map((file) => {
    const livePath = path.join(liveBase, ...file.relPath.split('/'))
    return {
      path: file.relPath,
      liveContent: fs.existsSync(livePath) ? fs.readFileSync(livePath, 'utf-8') : null,
      snapshotContent: file.content,
      // 与写入门禁/快照收集同一判定（isSnapshotTextFile）；正常链路恒为 false
      binary: !isSnapshotTextFile(file.relPath, livePath),
    }
  })

  // 与通过时的 prune 完全同一份判定（同一个函数）：deletedFiles 会在通过时被删除，
  // skippedPruneFiles 会被保留（未跟踪 + 快照域之外）
  const outside = isDirKind(kind)
    ? classifyLiveFilesOutsideSnapshot(root, kind, liveBase, snapshotRelPaths, `${kind}/${norm}`)
    : { deletable: [] as string[], preserved: [] as string[] }

  // 删除清单是按当前线上算的；这条快照能不能通过是另一件事（基线闸）
  const stale = checkBaseRef(root, entry).stale

  return {
    success: true,
    stale,
    files,
    binaryFiles: listBinaryLiveFiles(kind, liveBase, snapshotRelPaths),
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

// 线上资产目录内被排除在 diff 之外的二进制文件（只对目录型资产有意义）
function listBinaryLiveFiles(kind: AssetKind, liveBase: string, snapshotRelPaths: Set<string>): string[] {
  if (!isDirKind(kind) || !fs.existsSync(liveBase)) return []
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name === '.review.json' || item.name === '.git') continue
      if (kind === 'workflows' && item.name === 'instance') continue
      const full = path.join(dir, item.name)
      if (item.isDirectory()) {
        walk(full)
        continue
      }
      const relPath = path.relative(liveBase, full).split(path.sep).join('/')
      if (snapshotRelPaths.has(relPath)) continue
      // 快照内文件已由写入门禁保证是文本；这里只判「快照之外的文件是否文本」（同一份判定）
      if (!isSnapshotTextFile(relPath, full)) out.push(relPath)
    }
  }
  walk(liveBase)
  return out.sort()
}

// 拒绝：原因必填，只改队列快照，不产生 git 动作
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
  const res = runGit(root, [
    '-c', 'core.quotepath=false',
    'log',
    '--name-status',
    `-n${Math.max(1, limit)}`,
    '--format=%x1e%h%x09%cI%x09%s',
  ])
  if (res.status !== 0) return []

  const out: CommitEntry[] = []
  for (const block of String(res.stdout || '').split('\x1e')) {
    const lines = block.split('\n').filter((l) => l.trim())
    if (lines.length === 0) continue
    const [hash, date, ...subjectParts] = lines[0].split('\t')
    const message = subjectParts.join('\t')
    for (const line of lines.slice(1)) {
      // name-status 行：状态 + 制表符 + 路径（重命名时有两列）
      const cols = line.split('\t')
      if (cols.length < 2) continue
      const filePath = cols[cols.length - 1].trim()
      const asset = toAsset(filePath)
      if (!asset) continue
      out.push({ hash, date, message, kind: asset.kind, name: asset.name })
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