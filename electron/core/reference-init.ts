/**
 * ocean reference init —— 存量资产 reference 一次性补齐并进入审核队列。
 *
 * 数据来源（与 normal save「线上 = HEAD」同一口径）：
 * - 资产枚举 = **HEAD 已跟踪的资产 ∪ 磁盘上的新资产**。HEAD 有、工作区被 dirty 删除的
 *   主文档仍然会被处理（用 HEAD 底稿），不会静默缺席（R2-P2-1）。
 * - 快照底稿：HEAD 已跟踪的资产一律用 **HEAD 内容**（批量索引读入，不读工作区 dirty
 *   改动）；只有 HEAD 不存在的全新资产才用磁盘内容。
 * - 裸名解析的名称索引同样 = HEAD（tracked）∪ 磁盘（仅 HEAD 不存在的新资产）：
 *   dirty 删掉 `workflows/same/WORKFLOW.md` 后，`[[same]]` 仍按 HEAD 判为歧义而不是
 *   解析成 `skills/same`（R2-P1-1）。
 *
 * 每个资产的判定顺序（先算只读诊断，再决定动作，避免状态互相掩盖）：
 * 0. 只读解析诊断先算：正文畸形 / reference 字段重复或非法 / unresolved（歧义裸名 /
 *    未知裸名 / 非法路径）/ 名称未归一化（首尾空白）等，全部先收集；
 * 1. 已有 pending 条目 → pending-exists（绝不覆盖）；若上面收集到诊断，则附带 warning；
 * 2. 诊断命中 → failed（不静默丢引用、不把坏数据覆盖成快照）；
 * 3. 重写后的主文档（剥离 reviewStatus 等审核字段）与线上完全一致 → up-to-date；
 * 4. 否则 enqueue 入队：source 在 HEAD 存在时为 update，否则 create。
 *
 * 归一化后同名的多个原始文件（`nodes/a.md` 与 `nodes/a .md`、`skills/s/` 与 `skills/s /`）
 * 会逐条记 failed 并列出全部路径，不再让后出现的一个被静默省略（R2-P2-2），
 * 因此 total 恒等于 results.length = 处理数 + failed 数。
 *
 * 性能：目录只 walk 一次；HEAD 读取固定两次 git 调用（`ls-tree -r` + `cat-file --batch`）；
 * pending 判定只读队列目录与 `.review.json`（listPendingAssetKeys），不读快照正文。
 */
import {
  type AssetDiskFile,
  type AssetScan,
  type AssetScanIssue,
  primaryAssetOf,
  scanAssets,
  walkAssetFiles,
} from './asset-scan'
import { snapshotMatchesFiles } from './asset-write'
import { EMPTY_HEAD_ASSET_INDEX, type HeadAsset, hasHeadCommit, readHeadAssetIndex } from './head-index'
import {
  ABSENT_ASSET_REF,
  managedStateDetail,
} from './review-git'
import {
  type AssetKind,
  isDirKind,
  isSnapshotRelPath,
  isSnapshotTextFile,
  normalizeAssetNameForKind,
  readSnapshotTextFile,
} from './review-paths'
import { type QueueFile, enqueue, listPendingAssetKeys } from './review-queue'
import {
  type ReferenceFilesRewriteResult,
  type UnresolvedReferenceLink,
  readDeclaredReferences,
  rewriteReferenceFiles,
} from './reference'

export const REFERENCE_INIT_SCHEMA_VERSION = 1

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
  // 机读格式版本：成功与入口级失败都返回同一个对象形状（success / total / results / counts）。
  schemaVersion: number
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

function entryReport(success: false, extra: { error: string; notManaged?: boolean }): ReferenceInitReport {
  return {
    schemaVersion: REFERENCE_INIT_SCHEMA_VERSION,
    success,
    total: 0,
    results: [],
    counts: emptyCounts(),
    ...extra,
  }
}

type DiskPrimaryState = 'text' | 'symlink' | 'non-text' | 'read-error'

interface DiskAsset {
  kind: AssetKind
  // 磁盘上的原始主文档名（未 trim）
  rawName: string
  // 归一化名称
  name: string
  path: string
  state: DiskPrimaryState
  content?: string
  error?: string
}

// 主文档路径 → 资产的原始名称（未 trim）。目录型取路径里的原始目录段。
function rawPrimaryNameOf(kind: AssetKind, relPath: string): string {
  const segs = relPath.split('/').filter(Boolean)
  if (isDirKind(kind)) return segs[1] ?? ''
  return segs.slice(1).join('/').replace(/\.md$/i, '')
}

// scan.issues 里的路径 → 资产（只用于主文档读取失败 / flow.json 读取失败）。
function issueOwner(issue: AssetScanIssue): { kind: AssetKind; rawName: string } | null {
  const segs = issue.path.split('/').filter(Boolean)
  if (segs.length < 2) return null
  if (segs[0] === 'workflows' && segs.length >= 4 && segs[2] === 'meta-data' && segs[3] === 'flow.json') {
    return { kind: 'workflows', rawName: segs[1] }
  }
  const primary = primaryAssetOf(issue.path)
  if (!primary) return null
  return { kind: primary.kind, rawName: rawPrimaryNameOf(primary.kind, issue.path) }
}

/**
 * 磁盘主文档索引：key = `<kind>\0<rawName>`。
 * text 来自 scanAssets；symlink / non-text 来自 scan.ignored；读取失败来自 scan.issues。
 */
function buildDiskIndex(scan: AssetScan): Map<string, DiskAsset> {
  const out = new Map<string, DiskAsset>()
  const add = (asset: DiskAsset): void => {
    const key = `${asset.kind}\0${asset.rawName}`
    if (!out.has(key)) out.set(key, asset)
  }
  for (const asset of scan.assets) {
    const rawName = rawPrimaryNameOf(asset.kind, asset.path)
    // primaryAssetOf 返回的 name 保留原始写法（不清洗空白），这里必须再归一化一次：
    // 分组 key / 待审 key / 队列名都以归一化名为准（R2-P2-2）。
    const name = normalizeAssetNameForKind(asset.kind, rawName)
    if (!name) continue
    add({ kind: asset.kind, rawName, name, path: asset.path, state: 'text', content: asset.content })
  }
  for (const ignored of scan.ignored) {
    if (ignored.reason !== 'symlink' && ignored.reason !== 'non-text') continue
    const primary = primaryAssetOf(ignored.path)
    if (!primary) continue
    const rawName = rawPrimaryNameOf(primary.kind, ignored.path)
    const name = normalizeAssetNameForKind(primary.kind, rawName)
    if (!name) continue
    add({ kind: primary.kind, rawName, name, path: ignored.path, state: ignored.reason })
  }
  for (const issue of scan.issues) {
    const owner = issueOwner(issue)
    if (!owner) continue
    if (issue.path.endsWith('/meta-data/flow.json')) continue
    const name = normalizeAssetNameForKind(owner.kind, owner.rawName)
    if (!name) continue
    add({ kind: owner.kind, rawName: owner.rawName, name, path: issue.path, state: 'read-error', error: issue.error })
  }
  return out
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

function headPrimaryProblemText(kind: AssetKind, problem: NonNullable<HeadAsset['primaryProblem']>): string {
  const primary = kind === 'skills' ? 'SKILL.md' : kind === 'workflows' ? 'WORKFLOW.md' : '主文档'
  if (problem === 'symlink') return `HEAD 里的${primary}是符号链接，无法生成引用快照`
  if (problem === 'non-text') return `HEAD 里的${primary}是非文本（非 UTF-8 / 二进制），无法生成引用快照`
  return `HEAD 里缺少${primary}的 blob，无法生成引用快照`
}

function diskProblemText(disk: DiskAsset): string {
  if (disk.state === 'symlink') return `主文档是符号链接，无法生成引用快照: ${disk.path}`
  if (disk.state === 'non-text') return `主文档是非文本（非 UTF-8 / 二进制），无法生成引用快照: ${disk.path}`
  if (disk.state === 'read-error') return `读取 ${disk.path} 失败: ${disk.error ?? '未知错误'}`
  return `读取主文档失败: ${disk.path}`
}

interface AssetIdentity {
  kind: AssetKind
  rawName: string
  name: string
  head?: HeadAsset
  disk?: DiskAsset
}

function describeIdentity(identity: AssetIdentity): string {
  const where = identity.head ? `HEAD:${identity.kind}/${identity.rawName}` : `${identity.disk?.path ?? ''}`
  const disk = identity.disk && identity.head ? ` + 磁盘:${identity.disk.path}` : ''
  return `${where}${disk}`
}

/**
 * 执行 reference init。返回结构化报告；入口级错误通过 error/notManaged 表达。
 * 单项失败不抛出，只进入 results.failed，不阻断其它资产。
 */
export function referenceInit(root: string): ReferenceInitReport {
  const state = managedStateDetail(root)
  if (state.state === 'none') {
    return entryReport(false, {
      notManaged: true,
      error: '尚未开启资产托管（.ocean/.git 不存在）；请先运行 ocean review init 再补齐引用',
    })
  }
  if (state.state === 'error') {
    return entryReport(false, { error: `资产托管仓库不可用，无法补齐引用: ${state.error ?? '未知错误'}` })
  }

  // 目录只 walk 一次：既供 scanAssets，也供 HEAD 不存在的新资产复用（P2-6）。
  const diskFiles = walkAssetFiles(root)
  const scan = scanAssets(root, diskFiles)
  const dirFiles = groupDiskDirFiles(diskFiles)

  // HEAD 批量索引：固定两次 git 调用（ls-tree -r + cat-file --batch），不逐资产 git show。
  let head = EMPTY_HEAD_ASSET_INDEX
  if (hasHeadCommit(root)) {
    const read = readHeadAssetIndex(root)
    if (!read.index) {
      return entryReport(false, { error: `无法读取托管分支 HEAD: ${read.error ?? '未知错误'}` })
    }
    head = read.index
  }

  const diskIndex = buildDiskIndex(scan)

  // HEAD ∪ 磁盘：key = `<kind>/<归一化名>`，同一 key 下按原始名收集身份。
  const groups = new Map<string, Map<string, AssetIdentity>>()
  const addIdentity = (kind: AssetKind, rawName: string): void => {
    const name = normalizeAssetNameForKind(kind, rawName)
    if (!name) return
    const key = `${kind}/${name}`
    let byRaw = groups.get(key)
    if (!byRaw) {
      byRaw = new Map()
      groups.set(key, byRaw)
    }
    const existing = byRaw.get(rawName)
    if (existing) return
    byRaw.set(rawName, { kind, rawName, name })
  }
  for (const disk of diskIndex.values()) addIdentity(disk.kind, disk.rawName)
  for (const asset of head.assets) addIdentity(asset.kind, asset.rawName)

  for (const disk of diskIndex.values()) {
    const identity = groups.get(`${disk.kind}/${disk.name}`)?.get(disk.rawName)
    if (identity) identity.disk = disk
  }
  for (const asset of head.assets) {
    const identity = groups.get(`${asset.kind}/${asset.name}`)?.get(asset.rawName)
    if (identity) identity.head = asset
  }

  // 归一化冲突的 key：同一 key 下出现两个及以上不同的原始名。
  const conflictKeys = new Set<string>()
  for (const [key, byRaw] of groups) {
    if (byRaw.size > 1) conflictKeys.add(key)
  }

  // 裸名解析索引：HEAD（tracked）∪ 磁盘（仅 HEAD 不存在的新资产，且名称可安全归一化）。
  const headKeys = new Set(head.assets.map((asset) => `${asset.kind}/${asset.name}`))
  const knownNames = (kind: AssetKind): string[] => {
    const names = new Set<string>()
    for (const asset of head.assets) {
      if (asset.kind !== kind) continue
      if (conflictKeys.has(`${kind}/${asset.name}`)) continue
      names.add(asset.name)
    }
    for (const disk of diskIndex.values()) {
      if (disk.kind !== kind || disk.state !== 'text') continue
      const key = `${kind}/${disk.name}`
      if (headKeys.has(key) || conflictKeys.has(key)) continue
      names.add(disk.name)
    }
    return [...names].sort()
  }
  const knownSkills = knownNames('skills')
  const knownWorkflows = knownNames('workflows')

  // 已有待审条目：只读队列目录 / .review.json（不读快照正文），命中即跳过、绝不覆盖。
  const pendingKeys = listPendingAssetKeys(root)

  // flow.json 读取失败（磁盘侧）：仅对 HEAD 不存在的新工作流有意义。
  const flowIssue = new Map<string, string>()
  for (const issue of scan.issues) {
    if (!issue.path.endsWith('/meta-data/flow.json')) continue
    const owner = issueOwner(issue)
    if (!owner) continue
    flowIssue.set(`${owner.kind}/${normalizeAssetNameForKind(owner.kind, owner.rawName) ?? owner.rawName}`, issue.error)
  }

  const results: ReferenceInitResultItem[] = []

  for (const key of [...groups.keys()].sort()) {
    const byRaw = groups.get(key)!
    const identities = [...byRaw.values()].sort((a, b) => a.rawName.localeCompare(b.rawName))

    // 归一化冲突：逐条 failed，并列出全部冲突路径；不静默丢任何一个原始文件。
    if (identities.length > 1) {
      const all = identities.map(describeIdentity).join('；')
      for (const identity of identities) {
        results.push({
          kind: identity.kind,
          name: identity.rawName,
          action: 'failed',
          reason: `资产名归一化冲突（都归一到 '${identity.name}'）：${all}；请先重命名其中一个再补齐引用`,
        })
      }
      continue
    }

    const identity = identities[0]
    const kind = identity.kind
    const name = identity.name
    const tracked = identity.head !== undefined
    const problems: string[] = []
    if (identity.rawName !== name) {
      problems.push(
        `资产名含首尾空白（'${identity.rawName}'），请先重命名为 '${name}' 再补齐引用（否则会在磁盘上生成重复目录/文件）`,
      )
    }

    const primaryRelPath = primarySnapshotRelPath(kind, name)
    let base: QueueFile[] = []
    if (identity.head) {
      if (identity.head.primaryProblem) problems.push(headPrimaryProblemText(kind, identity.head.primaryProblem))
      base = identity.head.files
    } else if (identity.disk) {
      if (identity.disk.state === 'text') {
        base = readDiskAssetBase(kind, identity.disk.rawName, primaryRelPath, identity.disk.content ?? '', dirFiles)
      } else {
        problems.push(diskProblemText(identity.disk))
      }
    } else {
      problems.push('磁盘与 HEAD 都没有可用的主文档')
    }

    // 只读诊断：先收集全部问题，再决定 pending / failed / up-to-date / queued。
    let rewritten: ReferenceFilesRewriteResult | null = null
    if (base.some((file) => file.relPath === primaryRelPath)) {
      const result = rewriteReferenceFiles({
        kind,
        name,
        files: base,
        knownSkills,
        knownWorkflows,
      })
      rewritten = result
      if (result.error) problems.push(result.error)
      if (result.primaryPath) {
        const primaryContent = base.find((file) => file.relPath === result.primaryPath)?.content
        if (primaryContent !== undefined) {
          const declared = readDeclaredReferences(primaryContent)
          if (declared.error) problems.push(declared.error)
        }
      }
      for (const link of result.unresolved) problems.push(describeUnresolved(link))
    } else if (problems.length === 0) {
      problems.push('主文档缺失，无法生成引用快照')
    }
    if (!tracked && kind === 'workflows') {
      const flowError = flowIssue.get(key)
      if (flowError) problems.push(`读取 meta-data/flow.json 失败: ${flowError}`)
    }

    // 1) 已有 pending：绝不覆盖；但把当前正文的诊断作为 warning 附上（P2-2）。
    if (pendingKeys.has(key)) {
      results.push({
        kind,
        name,
        action: 'pending-exists',
        ...(problems.length > 0 ? { warning: problems.join('; ') } : {}),
      })
      continue
    }
    // 2) 诊断命中 → failed（P2-2 / P2-3 / P2-5）。
    if (problems.length > 0 || !rewritten) {
      results.push({ kind, name, action: 'failed', reason: problems.join('; ') || '无法生成引用快照' })
      continue
    }

    // 3) up-to-date：HEAD 存在时与 HEAD 文件逐文件比较（剥离审核字段，与 snapshotMatchesLive
    //    同一实现）；HEAD 不存在（新资产）时线上为空，只能看重写是否改动了磁盘底稿。
    const upToDate = identity.head
      ? snapshotMatchesFiles(identity.head.files, rewritten.files)
      : !rewritten.changed
    if (upToDate) {
      results.push({ kind, name, action: 'up-to-date' })
      continue
    }

    // 4) 入队（source：HEAD 存在 update，否则 create；baseRef 用批量索引的结果，不再跑 git）。
    try {
      const baseRef = identity.head ? identity.head.baseRef : ABSENT_ASSET_REF
      const queued = enqueue(root, {
        kind,
        name,
        files: rewritten.files,
        source: tracked ? 'update' : 'create',
        ...(baseRef ? { baseRef } : {}),
      })
      if (!queued.queued) {
        results.push({ kind, name, action: 'failed', reason: queued.error || '入队失败' })
        continue
      }
      results.push({
        kind,
        name,
        action: 'queued',
        ...(queued.timestamp ? { timestamp: queued.timestamp } : {}),
      })
    } catch (e: any) {
      results.push({ kind, name, action: 'failed', reason: e?.message ?? String(e) })
    }
  }

  results.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  const counts = countResults(results)
  return { schemaVersion: REFERENCE_INIT_SCHEMA_VERSION, success: true, total: results.length, results, counts }
}
