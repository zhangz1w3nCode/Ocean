/**
 * ocean reference init —— 存量资产 reference 一次性补齐并进入审核队列。
 *
 * 与正常保存链路对齐的核心原则（避免把工作区的未提交改动带进待审快照）：
 * - 已存在于托管分支 HEAD 的资产，快照以 **HEAD 内容为底稿**（托管态「线上」= HEAD），
 *   工作区的 dirty 改动一律不读 —— 与 saveAsset「线上 = HEAD」同一口径。这样 dirty
 *   worktree 里删掉的已跟踪文件不会从待审快照里消失、approve 时也就不会误删线上文件（P1）。
 * - 仅 HEAD 不存在的资产（例如刚拷进 .ocean、尚未入库的新资产）才用磁盘内容。
 * - 重算 reference 后，用 `snapshotMatchesLive` 的语义（逐文件、剥离审核字段）与线上比较：
 *   完全一致 → up-to-date 跳过；否则把「HEAD 底稿 + 重算 reference」写成待审快照入队。
 *
 * 每个资产的判定顺序（先算只读诊断，再决定动作，避免状态互相掩盖）：
 * 0. 只读解析诊断先算：正文畸形 / reference 字段重复或非法 / unresolved（歧义裸名 / 未知裸名 /
 *    非法路径）/ 名称未归一化（首尾空白）等，全部先收集；
 * 1. 已有 pending 条目 → pending-exists（绝不覆盖）；若上面收集到诊断，则附带 warning 说明当前正文问题；
 * 2. 诊断命中 → failed（不静默丢引用、不把坏数据覆盖成快照）；
 * 3. 重写后的主文档（剥离 reviewStatus 等审核字段）与线上完全一致 → up-to-date；
 * 4. 否则 enqueue 入队：source 在 HEAD 存在时为 update，否则 create。
 *
 * 主文档非文本 / symlink（`scan.ignored`）也映射为 failed，保证 total = 处理数 + failed 数。
 *
 * 连续执行两次：第一次入队的资产第二次命中 pending-exists，因此不会新增队列条目。
 */
import {
  type AssetDiskFile,
  type AssetScanIssue,
  assetNameIndex,
  primaryAssetOf,
  scanAssets,
  walkAssetFiles,
} from './asset-scan'
import { collectLiveAssetFiles, snapshotMatchesLive } from './asset-write'
import {
  ABSENT_ASSET_REF,
  headAssetRefs,
  managedStateDetail,
  readHeadAssetText,
} from './review-git'
import {
  type AssetKind,
  isDirKind,
  isSnapshotRelPath,
  isSnapshotTextFile,
  normalizeAssetNameForKind,
  readSnapshotTextFile,
} from './review-paths'
import { type QueueFile, enqueue, listQueue } from './review-queue'
import {
  type UnresolvedReferenceLink,
  readDeclaredReferences,
  rewriteReferenceFiles,
} from './reference'

export type ReferenceInitAction = 'up-to-date' | 'queued' | 'pending-exists' | 'failed'

export interface ReferenceInitResultItem {
  kind: AssetKind
  name: string
  action: ReferenceInitAction
  // 仅 failed 时填写：解析/读取/入队失败的具体文案
  reason?: string
  // pending-exists 时填写：已有待审，但当前正文存在解析诊断的提醒（不改动已有待审快照）
  warning?: string
  // 仅 queued 时填写：入队快照的时间戳目录名
  timestamp?: string
}

export interface ReferenceInitCounts {
  upToDate: number
  queued: number
  pendingExists: number
  failed: number
}

export interface ReferenceInitReport {
  success: boolean
  total: number
  results: ReferenceInitResultItem[]
  counts: ReferenceInitCounts
  // 入口级失败（未托管 / 仓库不可用）时的文案；此时 results 为空
  error?: string
  // 未托管（.ocean/.git 不存在）为前置条件错误，CLI 据此映射为 exit 2
  notManaged?: boolean
}

const emptyCounts = (): ReferenceInitCounts => ({ upToDate: 0, queued: 0, pendingExists: 0, failed: 0 })

function countResults(results: readonly ReferenceInitResultItem[]): ReferenceInitCounts {
  const counts = emptyCounts()
  for (const item of results) {
    if (item.action === 'up-to-date') counts.upToDate += 1
    else if (item.action === 'queued') counts.queued += 1
    else if (item.action === 'pending-exists') counts.pendingExists += 1
    else counts.failed += 1
  }
  return counts
}

// 目录型资产：按 `kind/<真实磁盘名>/...` 归组磁盘文件，仅供 HEAD 不存在的新资产复用。
// 用真实磁盘段做 key，避免 `skills/s /` 这类尾随空格目录被归到归一化目录而漏文件（P2-5）。
function groupDiskDirFiles(files: readonly AssetDiskFile[]): Map<string, AssetDiskFile[]> {
  const grouped = new Map<string, AssetDiskFile[]>()
  for (const file of files) {
    if (!isDirKind(file.kind)) continue
    const segs = file.relPath.split('/')
    if (segs.length < 3) continue
    const key = `${file.kind}/${segs[1]}`
    const bucket = grouped.get(key)
    if (bucket) bucket.push(file)
    else grouped.set(key, [file])
  }
  return grouped
}

// 主文档相对路径 → 快照内相对路径（单文件 = <name>.md，目录型 = SKILL.md / WORKFLOW.md）
function primarySnapshotRelPath(kind: AssetKind, name: string): string {
  if (isDirKind(kind)) return kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md'
  return `${name}.md`
}

/**
 * HEAD 不存在的「新资产」用磁盘内容构底稿：主文档用 scanAssets 已读到的正文，
 * 目录型其余文件按真实磁盘目录段归组读取（跳过 symlink 与非文本）。
 */
function readDiskAssetBase(
  kind: AssetKind,
  rawDirName: string,
  primaryRelPath: string,
  primaryContent: string,
  dirFiles: Map<string, AssetDiskFile[]>,
): QueueFile[] {
  if (!isDirKind(kind)) {
    return [{ relPath: primaryRelPath, content: primaryContent }]
  }
  const prefix = `${kind}/${rawDirName}/`
  const out: QueueFile[] = []
  for (const file of dirFiles.get(`${kind}/${rawDirName}`) ?? []) {
    if (!file.relPath.startsWith(prefix) || file.symlink) continue
    const relPath = file.relPath.slice(prefix.length)
    if (!isSnapshotRelPath(relPath)) continue
    if (!isSnapshotTextFile(relPath, file.abs)) continue
    const content = readSnapshotTextFile(relPath, file.abs)
    if (content === null) continue
    out.push({ relPath, content })
  }
  const primaryRel = kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md'
  const existing = out.findIndex((file) => file.relPath === primaryRel)
  if (existing >= 0) out[existing] = { relPath: primaryRel, content: primaryContent }
  else out.push({ relPath: primaryRel, content: primaryContent })
  out.sort((a, b) => a.relPath.localeCompare(b.relPath))
  return out
}

// HEAD 存在的资产用 HEAD 内容构底稿：目录型 = HEAD 全部快照域文本文件；单文件 = HEAD 主文档。
// 读不到（HEAD 主文档不是合法 UTF-8 文本等）返回空数组，交由 rewrite 报「没有主 Markdown」。
function readHeadAssetBase(root: string, kind: AssetKind, name: string): QueueFile[] {
  if (isDirKind(kind)) return collectLiveAssetFiles(root, kind, name)
  const relPath = `${name}.md`
  const content = readHeadAssetText(root, kind, name, relPath)
  return content === null ? [] : [{ relPath, content }]
}

function describeUnresolved(link: UnresolvedReferenceLink): string {
  const raw = link.raw.length > 120 ? `${link.raw.slice(0, 120)}…` : link.raw
  switch (link.reason) {
    case 'malformed-wikilink':
      return `无法解析的 WikiLink：${raw}`
    case 'ambiguous-bare-name':
      return `裸名歧义（技能与工作流同名）：${raw}`
    case 'unknown-bare-name':
      return `未知裸名（技能与工作流均不存在）：${raw}`
    case 'invalid-path':
      return `非法的引用路径：${raw}`
    default:
      return `无法解析的引用：${raw}`
  }
}

function issueAssetKey(issue: AssetScanIssue): { kind: AssetKind; name: string } | null {
  // 只用于把「主文档读取失败 / flow.json 读取失败」映射回资产。
  const segs = issue.path.split('/').filter(Boolean)
  if (segs.length < 2) return null
  const kind = segs[0]
  if (kind === 'knowledges') {
    if (!segs[segs.length - 1].toLowerCase().endsWith('.md')) return null
    return { kind, name: segs.slice(1).join('/').replace(/\.md$/i, '') }
  }
  if (kind === 'nodes' || kind === 'resources' || kind === 'agents') {
    if (segs.length !== 2 || !segs[1].toLowerCase().endsWith('.md')) return null
    return { kind, name: segs[1].replace(/\.md$/i, '') }
  }
  if (kind === 'workflows' && segs.length >= 4 && segs[2] === 'meta-data' && segs[3] === 'flow.json') {
    return { kind, name: segs[1] }
  }
  if (kind === 'workflows' && segs.length === 3 && segs[2] === 'WORKFLOW.md') return { kind, name: segs[1] }
  if (kind === 'skills' && segs.length === 3 && segs[2] === 'SKILL.md') return { kind, name: segs[1] }
  return null
}

function normalizeKeyName(kind: AssetKind, name: string): string {
  return normalizeAssetNameForKind(kind, name) ?? name
}

/**
 * 执行 reference init。返回结构化报告；入口级错误通过 error/notManaged 表达。
 * 单项失败不抛出，只进入 results.failed，不阻断其它资产。
 */
export function referenceInit(root: string): ReferenceInitReport {
  const state = managedStateDetail(root)
  if (state.state === 'none') {
    return {
      success: false,
      total: 0,
      results: [],
      counts: emptyCounts(),
      notManaged: true,
      error: '尚未开启资产托管（.ocean/.git 不存在）；请先运行 ocean review init 再补齐引用',
    }
  }
  if (state.state === 'error') {
    return {
      success: false,
      total: 0,
      results: [],
      counts: emptyCounts(),
      error: `资产托管仓库不可用，无法补齐引用: ${state.error ?? '未知错误'}`,
    }
  }

  // 磁盘只 walk 一次：既供 scanAssets，也供 HEAD 不存在的新资产复用（P2-6）。
  const diskFiles = walkAssetFiles(root)
  const scan = scanAssets(root, diskFiles)
  const names = assetNameIndex(scan)
  const dirFiles = groupDiskDirFiles(diskFiles)

  // 已有待审条目：先入队、后审核；存在即跳过，绝不覆盖。pending key 用归一化名字派生（P2-5）。
  const pendingKeys = new Set(
    listQueue(root, 'pending').map((entry) => `${entry.kind}/${normalizeKeyName(entry.kind, entry.name)}`),
  )

  // 批量读取基线标识（一次 git 调用）：HEAD 存在 = update / 用 HEAD 底稿，不存在 = create / 用磁盘底稿。
  const headRefQuery = headAssetRefs(
    root,
    scan.assets.map((asset) => ({ kind: asset.kind, name: normalizeKeyName(asset.kind, asset.name) })),
  )
  const headRefs = headRefQuery.refs
  const existsInHead = (kind: AssetKind, name: string): boolean => {
    if (!headRefs) return false // 读不到基线（如没有提交）时视作 HEAD 不存在：磁盘是唯一真相
    return headRefs.get(`${kind}/${name}`) !== ABSENT_ASSET_REF
  }

  const results: ReferenceInitResultItem[] = []
  const handledKeys = new Set<string>()

  // flow.json 读取失败会出现在 scan.issues（磁盘侧）；仅对 HEAD 不存在的新工作流有意义。
  const flowIssue = new Map<string, string>()
  for (const issue of scan.issues) {
    const owner = issueAssetKey(issue)
    if (owner && issue.path.endsWith('/meta-data/flow.json')) {
      flowIssue.set(`${owner.kind}/${normalizeKeyName(owner.kind, owner.name)}`, issue.error)
    }
  }

  for (const asset of scan.assets) {
    const kind = asset.kind
    const norm = normalizeAssetNameForKind(kind, asset.name)
    if (!norm) {
      results.push({ kind, name: asset.name, action: 'failed', reason: `非法的资产名: ${asset.name}` })
      continue
    }
    const key = `${kind}/${norm}`
    if (handledKeys.has(key)) continue
    handledKeys.add(key)

    // 真实磁盘名：目录型取路径里的原始目录段，单文件取 scanAssets 去掉 .md 后的原始名。
    // 归一化（trim 等）后与之不同 = 名字含首尾空白，入队会在磁盘上生成重复目录/文件，直接 failed。
    const rawPrimaryName = isDirKind(kind) ? (asset.path.split('/')[1] ?? norm) : asset.name
    const nameHasWhitespace = rawPrimaryName !== norm
    const rawDirName = isDirKind(kind) ? rawPrimaryName : norm

    const tracked = existsInHead(kind, norm)
    const primaryRelPath = primarySnapshotRelPath(kind, norm)
    const base: QueueFile[] = tracked
      ? readHeadAssetBase(root, kind, norm)
      : readDiskAssetBase(kind, rawDirName, primaryRelPath, asset.content, dirFiles)

    // 只读诊断：先收集全部问题，再决定 pending / failed / up-to-date / queued。
    const problems: string[] = []
    if (nameHasWhitespace) {
      problems.push(`资产名含首尾空白（'${rawPrimaryName}'），请先重命名为 '${norm}' 再补齐引用（否则会在磁盘上生成重复目录/文件）`)
    }

    const rewritten = rewriteReferenceFiles({
      kind,
      name: norm,
      files: base,
      knownSkills: names.skills,
      knownWorkflows: names.workflows,
    })
    if (rewritten.error) problems.push(rewritten.error)
    if (rewritten.primaryPath) {
      const primaryContent = base.find((file) => file.relPath === rewritten.primaryPath)?.content
      if (primaryContent !== undefined) {
        const declared = readDeclaredReferences(primaryContent)
        if (declared.error) problems.push(declared.error)
      }
    }
    for (const link of rewritten.unresolved) problems.push(describeUnresolved(link))
    if (!tracked && kind === 'workflows') {
      const flowError = flowIssue.get(key)
      if (flowError) problems.push(`读取 meta-data/flow.json 失败: ${flowError}`)
    }

    // 1) 已有 pending：绝不覆盖；但把当前正文的诊断作为 warning 附上（P2-2）。
    if (pendingKeys.has(key)) {
      results.push({
        kind,
        name: norm,
        action: 'pending-exists',
        ...(problems.length > 0 ? { warning: problems.join('; ') } : {}),
      })
      continue
    }
    // 2) 诊断命中 → failed（P2-2 / P2-3 / P2-5）。
    if (problems.length > 0) {
      results.push({ kind, name: norm, action: 'failed', reason: problems.join('; ') })
      continue
    }

    // 3) up-to-date：HEAD 存在时用 snapshotMatchesLive 语义（重写后主文档==线上，剥离审核字段）；
    //    HEAD 不存在（新资产）时线上为空，只能看重写是否改动了磁盘底稿。
    const upToDate = tracked
      ? snapshotMatchesLive(root, kind, norm, rewritten.files)
      : !rewritten.changed
    if (upToDate) {
      results.push({ kind, name: norm, action: 'up-to-date' })
      continue
    }

    // 4) 入队（source：HEAD 存在 update，否则 create）。
    try {
      const queued = enqueue(root, {
        kind,
        name: norm,
        files: rewritten.files,
        source: tracked ? 'update' : 'create',
      })
      if (!queued.queued) {
        results.push({ kind, name: norm, action: 'failed', reason: queued.error || '入队失败' })
        continue
      }
      results.push({
        kind,
        name: norm,
        action: 'queued',
        ...(queued.timestamp ? { timestamp: queued.timestamp } : {}),
      })
    } catch (e: any) {
      results.push({ kind, name: norm, action: 'failed', reason: e?.message ?? String(e) })
    }
  }

  // 主文档读取失败的资产不在 scan.assets 里：从 scan.issues 里补一条 failed，保证不静默丢失。
  for (const issue of scan.issues) {
    if (issue.path.endsWith('/meta-data/flow.json')) continue
    const owner = issueAssetKey(issue)
    if (!owner) continue
    const key = `${owner.kind}/${normalizeKeyName(owner.kind, owner.name)}`
    if (handledKeys.has(key)) continue
    handledKeys.add(key)
    results.push({
      kind: owner.kind,
      name: normalizeKeyName(owner.kind, owner.name),
      action: 'failed',
      reason: `读取 ${issue.path} 失败: ${issue.error}`,
    })
  }

  // 主文档是 symlink / 非文本（scan.ignored）时既不进 scan.assets 也不进 issues：单列 failed，
  // 保证 total = 处理数 + failed 数（P2-4）。index / outside-snapshot 属于生成物/运行期目录，跳过。
  for (const ignored of scan.ignored) {
    if (ignored.reason !== 'symlink' && ignored.reason !== 'non-text') continue
    const owner = primaryAssetOf(ignored.path)
    if (!owner) continue
    const norm = normalizeKeyName(owner.kind, owner.name)
    const key = `${owner.kind}/${norm}`
    if (handledKeys.has(key)) continue
    handledKeys.add(key)
    const why = ignored.reason === 'symlink' ? '符号链接' : '非文本（非 UTF-8 / 二进制）'
    results.push({
      kind: owner.kind,
      name: norm,
      action: 'failed',
      reason: `主文档是${why}，无法生成引用快照: ${ignored.path}`,
    })
  }

  results.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  const counts = countResults(results)
  return { success: true, total: results.length, results, counts }
}
