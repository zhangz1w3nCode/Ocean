import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  type AssetKind,
  decodeSnapshotTextBuffer,
  isAssetKind,
  isDirKind,
  isSnapshotTextFile,
  liveAssetBaseDir,
  liveAssetPath,
  normalizeAssetNameForKind,
} from './review-paths'
import {
  type ManagedState,
  headAssetFiles,
  headAssetTreeFiles,
  managedStateDetail,
  readHeadAssetBytes,
  readHeadAssetText,
  revertAssetWorktreeToHead,
} from './review-git'
import { type DiffFileInput, diffReviewFiles, hasVisibleDiff } from './review-diff'
import { type QueueFile, type QueueSource, enqueue } from './review-queue'
import type { ReviewSource } from './review-approver'
import { assetNameIndex, scanAssets } from './asset-scan'
import {
  type AssetReference,
  type IgnoredReferenceLink,
  type ReferenceDiagnostic,
  type ReferenceRelationOverrides,
  type UnresolvedReferenceLink,
  rewriteReferenceFiles,
  validateReferenceFiles,
} from './reference'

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
  // CLI --reference 的 relation 覆盖（按 type/name）；不传时 reference 生成行为完全不变。
  relationOverrides?: ReferenceRelationOverrides
  // 变更来源（trace|instance|manual，可带 candidate/trace/anchor 扩展）；仅托管入队时落进
  // 队列快照的 .review.json provenance，供 approve 写 Source trailer。
  provenance?: ReviewSource
}

export interface SaveAssetResult {
  success: boolean
  queued?: boolean
  timestamp?: string
  error?: string
  // 托管态下「待入队快照」与线上已通过内容完全一致（剥离审核字段后），什么都没入队：
  // 调用方（CLI）直接提示「与线上无差异，未入队」，不应再说成保存/入队成功
  unchanged?: boolean
  // 目录型资产里被丢弃的非文本文件（快照/审核 diff 只支持文本，二进制不参与写入但也不会被删除）
  // 包括：二进制扩展名（png/pdf…）与「扩展名是文本但内容不是合法 UTF-8」的文件（如 GBK 编码的 .md）
  skippedBinaryFiles?: string[]
  // reference 生成/校验失败的结构化明细（error 仍保留可直接展示的稳定文案）
  referenceError?: {
    message: string
    missing: AssetReference[]
    extra: AssetReference[]
    diagnostics: ReferenceDiagnostic[]
  }
  // 不阻断保存的诊断；歧义/未知引用另由 referenceUnresolved 返回
  referenceWarnings?: ReferenceDiagnostic[]
  referenceIgnored?: IgnoredReferenceLink[]
  referenceUnresolved?: UnresolvedReferenceLink[]
}

// 是否已开启审核托管（未托管时写入直落盘，保持现有可用性）。
// 仓库不可用（error）时按「托管」处理：宁可拦住写入，也不能当作未托管直写线上。
export function isReviewManaged(root: string): boolean {
  return reviewManagedState(root).state !== 'none'
}

// 供写路径与结构性守卫使用：区分 none / managed / error（带 git stderr）
export function reviewManagedState(root: string): { state: ManagedState; error?: string } {
  return managedStateDetail(root)
}

// 结构性操作（删除/重命名/建目录）的守卫：托管中或仓库不可用都返回错误文案，null 表示可以执行
export function structuralWriteBlock(root: string, action: string): string | null {
  const detail = managedStateDetail(root)
  if (detail.state === 'none') return null
  if (detail.state === 'error') {
    return `资产托管仓库不可用，已拒绝${action}（避免绕过审核直写线上）: ${detail.error}`
  }
  return `审核托管中暂不支持${action}`
}

// 线上写入：目录型资产按快照相对路径镜像，单文件资产落在 <name>.md
// replaceScopes 存在时删掉这些目录下「线上有、files 里没有」的文本直接子文件（技能编辑器草稿的删除）。
// 二进制/非文本文件永远不删（它们本来就不在快照里，删了就是丢用户数据）。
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
      // 唯一判定：扩展名不是已知二进制且内容是合法 UTF-8 才删（非文本文件的编辑不会被覆盖/删除）
      if (!isSnapshotTextFile(relPath, path.join(dir, item.name))) continue
      fs.unlinkSync(path.join(dir, item.name))
    }
  }
}

// 快照文件按文本写入（快照只收文本文件，见 collectLiveAssetFiles）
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

// 读取「线上」资产目录下的现有文件（递归）：托管分支 HEAD 树为准（不读工作区）。
// headAssetFiles 已过滤快照域（排除任何 instance 段）与队列元数据 / .DS_Store / .git。
// 只收「文本文件」（唯一判定 decodeSnapshotTextBuffer：扩展名不是已知二进制 + 内容合法 UTF-8）：
// 二进制不进快照，通过时也不会被写坏/删除（P1-1）；Makefile/.env/无扩展名脚本按内容收（P1-A）。
export function collectLiveAssetFiles(root: string, kind: AssetKind, name: string): QueueFile[] {
  if (!isDirKind(kind)) return []
  const out: QueueFile[] = []
  for (const relPath of headAssetFiles(root, kind, name)) {
    const content = readHeadAssetText(root, kind, name, relPath)
    if (content === null) continue
    out.push({ relPath, content })
  }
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

// 资产线上（HEAD）是否已存在（用于推断来源：新建 / 更新）
export function assetExistsLive(root: string, kind: AssetKind, name: string): boolean {
  return headAssetTreeFiles(root, kind, name).length > 0
}

// 线上（HEAD）当前内容的快照形态（键是快照内相对路径，与 enqueue 收到的 files 同一坐标系）。
// 目录型资产走 collectLiveAssetFiles（跳过 instance/、二进制）；单文件资产就一个 <name>.md
function liveSnapshotFiles(root: string, kind: AssetKind, name: string): QueueFile[] {
  if (isDirKind(kind)) return collectLiveAssetFiles(root, kind, name)
  const relPath = `${name}.md`
  const content = readHeadAssetText(root, kind, name, relPath)
  if (content === null) return []
  return [{ relPath, content }]
}

/**
 * 待入队快照与「线上已通过内容」是否逐文件相同（= 无需入队）。
 *
 * 口径与 `ocean review diff` / 审核弹窗**完全一致**：逐文件先剥离审核字段
 * （reviewStatus / reviewedAt / reviewReason）再比，复用 review-diff 的 diffReviewFiles。
 * 因此「什么都没改直接保存」「只改了 reviewStatus」都算无差异 —— 它们通过后只会产生一条
 * 只改审核字段的空提交（owner 决定：不入队）。
 *
 * 三个不能漏的边界：
 * - 文件新增/删除本身就是内容变化（空文件的新建与删除零行差异，diff 表达不出来，单独判）；
 * - 目录型资产里「线上有、快照里没有」的文本文件 = 本次保存要删掉的文件，也算变化；
 * - 二进制/非 UTF-8 文件两边都不参与（collectLiveAssetFiles 与写入门禁同一判定）。
 */
export function snapshotMatchesLive(
  root: string,
  kind: AssetKind,
  name: string,
  files: readonly QueueFile[],
): boolean {
  return snapshotMatchesFiles(liveSnapshotFiles(root, kind, name), files)
}

/**
 * 同一口径的纯内存版本：`live` 是已经读好的线上文件（例如 `reference init` 从 HEAD
 * 批量索引里取得的内容），不在这里再跑 git。`snapshotMatchesLive` 也走这一份实现，
 * 保证「init 判 up-to-date」与「正常保存判无差异」永远是同一把尺子。
 */
export function snapshotMatchesFiles(
  liveFiles: readonly QueueFile[],
  files: readonly QueueFile[],
): boolean {
  const live = new Map(liveFiles.map((file) => [file.relPath, file.content]))
  const snapshot = new Map(files.map((file) => [file.relPath, file.content]))
  const relPaths = [...new Set([...live.keys(), ...snapshot.keys()])].sort()
  const inputs: DiffFileInput[] = []
  for (const relPath of relPaths) {
    const before = live.get(relPath) ?? null
    const after = snapshot.get(relPath) ?? null
    // 一侧不存在 = 新增/删除，这是内容变化（不能交给行级 diff 去判）
    if ((before === null) !== (after === null)) return false
    inputs.push({ relPath, before, after })
  }
  return !hasVisibleDiff(diffReviewFiles(inputs).files)
}

// 统一写入入口：先从正文重算 reference；未托管直写；已托管先检查基线未被改动，再进审核队列
// 有 .ocean/.git 但 git 不可用/仓库损坏时返回失败（带 git stderr），绝不直写线上（P1-2）
export function saveAsset(root: string, input: SaveAssetInput): SaveAssetResult {
  const { kind, files } = input
  if (!isAssetKind(String(kind))) return { success: false, error: `未知资产类型: ${kind}` }
  const name = normalizeAssetNameForKind(kind, input.name)
  if (!name) {
    const hint = kind === 'knowledges' ? '' : '（除知识外的资产名不能包含 /）'
    return { success: false, error: `非法资产名: ${input.name}${hint}` }
  }
  const invalid = validateFiles(kind, name, files || [])
  if (invalid) return { success: false, error: invalid }

  const managed = managedStateDetail(root)
  if (managed.state === 'error') {
    return {
      success: false,
      error: `资产托管仓库不可用，已拒绝写入（不会直写线上）: ${managed.error}`,
    }
  }

  // 托管态下「线上」= 托管分支 HEAD：写入门禁只看 HEAD 内容，工作区的手动改动 / 未跟踪文件一律不读。
  // 未托管态没有分支，仍是直写磁盘：文本判定看目标磁盘文件。
  const isManagedWrite = managed.state === 'managed'

  // 单文件资产（<name>.md）：线上文件不是合法 UTF-8 文本时拒绝覆盖。
  // 编辑器把它读成字符串时已经是替换字符，写回去就是不可逆损坏（与目录型资产同一个判定）。
  // 这里不静默跳过：单文件资产只有一个文件，跳过等于什么都没存，必须报错才能被发现。
  if (!isDirKind(kind)) {
    const relPath = `${name}.md`
    if (isManagedWrite) {
      const headBuf = readHeadAssetBytes(root, kind, name, relPath)
      if (headBuf !== null && decodeSnapshotTextBuffer(relPath, headBuf) === null) {
        return {
          success: false,
          error: `${kind}/${name}.md 不是合法 UTF-8 文本（可能是其它编码或二进制），已拒绝覆盖，原文件保持不变`,
        }
      }
    } else {
      const livePath = liveAssetPath(root, kind, name)
      if (fs.existsSync(livePath) && !isSnapshotTextFile(path.basename(livePath), livePath)) {
        return {
          success: false,
          error: `${kind}/${name}.md 不是合法 UTF-8 文本（可能是其它编码或二进制），已拒绝覆盖，原文件保持不变`,
        }
      }
    }
  }

  // 目录型资产的调用方（技能编辑器草稿）会把目录里的文件当文本读回来再提交：
  // 二进制文件在这里被换成替换字符，若照写就是不可逆的损坏（P1-1）。
  // 判定用唯一的尺子（扩展名 + 内容）：
  // - 托管态：该文件在 HEAD 有版本时用 HEAD 内容判；不在 HEAD（新文件）按 isSnapshotTextFile(relPath, null) 的扩展名规则；
  // - 未托管态：直写磁盘，按磁盘上同名文件的既有规则判。
  // 非文本项一律丢弃，线上原文件保持不变（collectLiveAssetFiles / prune 用同一判定）；
  // 扩展名是文本但内容非法 UTF-8（GBK 的 .md）同样丢弃并计入 skippedBinaryFiles（P1-A）。
  const liveBase = liveAssetBaseDir(root, kind, name)
  const skippedBinaryFiles = isDirKind(kind)
    ? (files || [])
        .map((f) => f.relPath)
        .filter((relPath) => {
          if (!isManagedWrite) {
            return !isSnapshotTextFile(relPath, path.join(liveBase, ...relPath.split('/')))
          }
          const headBuf = readHeadAssetBytes(root, kind, name, relPath)
          if (headBuf !== null) return decodeSnapshotTextBuffer(relPath, headBuf) === null
          // 不在 HEAD 的新文件：没有内容可判，沿用既有扩展名规则
          return !isSnapshotTextFile(relPath, null)
        })
    : []
  const skippedSet = new Set(skippedBinaryFiles)
  const writableFiles = skippedBinaryFiles.length > 0
    ? (files || []).filter((f) => !skippedSet.has(f.relPath))
    : (files || [])
  const skipped = skippedBinaryFiles.length > 0 ? { skippedBinaryFiles } : {}
  const names = assetNameIndex(scanAssets(root))

  const rewriteReferences = (sourceFiles: QueueFile[]): {
    files: QueueFile[]
    warnings: ReferenceDiagnostic[]
    ignored: IgnoredReferenceLink[]
    unresolved: UnresolvedReferenceLink[]
    missingPrimary: boolean
    error?: SaveAssetResult
  } => {
    const rewritten = rewriteReferenceFiles({
      kind,
      name,
      files: sourceFiles,
      knownSkills: names.skills,
      knownWorkflows: names.workflows,
      relationOverrides: input.relationOverrides,
    })
    const warnings = rewritten.diagnostics.filter((diagnostic) => diagnostic.severity === 'warning')
    if (rewritten.error) {
      const message = `reference 生成/校验失败: ${rewritten.error}`
      return {
        files: sourceFiles,
        warnings,
        ignored: rewritten.ignored,
        unresolved: rewritten.unresolved,
        missingPrimary: rewritten.primaryPath === null,
        error: {
          success: false,
          error: message,
          ...skipped,
          referenceError: {
            message: rewritten.error,
            missing: rewritten.missing,
            extra: rewritten.extra,
            diagnostics: rewritten.diagnostics,
          },
          ...(warnings.length > 0 ? { referenceWarnings: warnings } : {}),
          ...(rewritten.ignored.length > 0 ? { referenceIgnored: rewritten.ignored } : {}),
          ...(rewritten.unresolved.length > 0 ? { referenceUnresolved: rewritten.unresolved } : {}),
        },
      }
    }
    return {
      files: rewritten.files,
      warnings,
      ignored: rewritten.ignored,
      unresolved: rewritten.unresolved,
      missingPrimary: false,
    }
  }

  const prepared = rewriteReferences(writableFiles)
  if (prepared.error && !prepared.missingPrimary) return prepared.error
  const preparedFiles = prepared.missingPrimary ? writableFiles : prepared.files

  if (!isManagedWrite) {
    try {
      // 未托管的目录型资产允许历史式的部分文件直写；没有主 Markdown 时无从解析正文，保持原行为。
      writeLiveFiles(root, kind, name, preparedFiles, { replaceScopes: input.replaceScopes })
      return {
        success: true,
        queued: false,
        ...skipped,
        ...(prepared.warnings.length > 0 ? { referenceWarnings: prepared.warnings } : {}),
        ...(prepared.ignored.length > 0 ? { referenceIgnored: prepared.ignored } : {}),
        ...(prepared.unresolved.length > 0 ? { referenceUnresolved: prepared.unresolved } : {}),
      }
    } catch (e: any) {
      return { success: false, error: `写入失败: ${e?.message ?? String(e)}` }
    }
  }

  // 目录型资产：默认把线上（HEAD）现有文件合并进快照，避免"只带一个文件"的不完整快照；
  // replaceScopes 里的目录按草稿为准（草稿删掉的文件不进快照，通过时从线上删掉）
  const snapshot = isDirKind(kind)
    ? mergeDirSnapshot(root, kind, name, preparedFiles, { replaceScopes: input.replaceScopes })
    : { files: preparedFiles }
  if (snapshot.error) return { success: false, error: snapshot.error }

  // 目录型资产可能只提交 meta-data/flow.json，主 Markdown 由 mergeDirSnapshot 从 HEAD 补齐；
  // 这种情况下在完整快照上生成一次，再对快照做统一校验。
  let snapshotReferences = prepared
  if (prepared.missingPrimary) {
    snapshotReferences = rewriteReferences(snapshot.files || [])
    if (snapshotReferences.error) return snapshotReferences.error
    snapshot.files = snapshotReferences.files
  }

  const validation = validateReferenceFiles({
    kind,
    name,
    files: snapshot.files || [],
    knownSkills: names.skills,
    knownWorkflows: names.workflows,
  })
  if (!validation.valid) {
    const message = `reference 生成/校验失败: ${validation.error || '校验失败'}`
    return {
      success: false,
      error: message,
      ...skipped,
      referenceError: {
        message: validation.error || '校验失败',
        missing: validation.missing,
        extra: validation.extra,
        diagnostics: validation.diagnostics,
      },
      ...(snapshotReferences.warnings.length > 0 ? { referenceWarnings: snapshotReferences.warnings } : {}),
      ...(validation.ignored.length > 0 ? { referenceIgnored: validation.ignored } : {}),
      ...(validation.unresolved.length > 0 ? { referenceUnresolved: validation.unresolved } : {}),
    }
  }

  // 入队前先把工作区已跟踪的手动变更回退到分支 HEAD（工作区变干净），再继续原逻辑，用户不感知。
  // 所有校验（validateFiles / 非 UTF-8 检查 / mergeDirSnapshot）都已在上面完成，失败时不会先回退；
  // 未托管态已在上面的分支直写磁盘返回，不经过这里。
  const reverted = revertAssetWorktreeToHead(root)
  if (!reverted.success) {
    return { success: false, error: `回退工作区手动变更失败: ${reverted.error || 'git reset 失败'}` }
  }

  // 无内容变更的保存不入队（owner 决定）：剥离审核字段后与线上（HEAD）已通过内容完全相同 → 不建快照。
  // 否则「打开已通过资产、什么都不改直接保存」会入队，通过后留下一条只改 reviewStatus 的提交。
  // 这里的「线上」= HEAD 树（不读工作区），与 review diff 取的是同一份内容。
  if (snapshotMatchesLive(root, kind, name, snapshot.files!)) {
    return {
      success: true,
      queued: false,
      unchanged: true,
      ...skipped,
      ...(snapshotReferences.warnings.length > 0 ? { referenceWarnings: snapshotReferences.warnings } : {}),
      ...(validation.ignored.length > 0 ? { referenceIgnored: validation.ignored } : {}),
      ...(validation.unresolved.length > 0 ? { referenceUnresolved: validation.unresolved } : {}),
    }
  }

  const queued = enqueue(root, {
    kind,
    name,
    files: snapshot.files!,
    source: input.source || (assetExistsLive(root, kind, name) ? 'update' : 'create'),
    provenance: input.provenance,
  })
  if (!queued.queued) return { success: false, error: queued.error || '入队失败' }
  return {
    success: true,
    queued: true,
    timestamp: queued.timestamp,
    ...skipped,
    ...(snapshotReferences.warnings.length > 0 ? { referenceWarnings: snapshotReferences.warnings } : {}),
    ...(validation.ignored.length > 0 ? { referenceIgnored: validation.ignored } : {}),
    ...(validation.unresolved.length > 0 ? { referenceUnresolved: validation.unresolved } : {}),
  }
}
// 域模块用：写入失败直接抛错（CLI 的错误出口是异常，IPC 直接返回结果对象）
export function assertSaved(res: SaveAssetResult): SaveAssetResult {
  if (!res.success) throw new Error(res.error || '资产写入失败')
  return res
}
