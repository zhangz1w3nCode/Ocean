/**
 * ocean reference init —— 存量资产 reference 一次性补齐并进入审核队列。
 *
 * 与 saveAsset 的区别只有两点（其余规则完全复用）：
 * - body/资产文件来自 `.ocean/` 磁盘当前内容（asset-scan），不缓存、不写线上；
 * - 只把「reference 与正文不一致或缺失」的资产写成**待审快照**入队，不直接落盘。
 *
 * 每个资产的判定顺序（保证幂等）：
 * 1. 已有 pending 条目 → 跳过 pending-exists（绝不覆盖已有待审）；
 * 2. 正文重算出的 reference 与线上主 md 已声明的一致 → 跳过 up-to-date；
 * 3. 否则用 rewriteReferenceFiles 生成只改 frontmatter reference 的快照，enqueue 入队；
 * 4. 解析/读取/入队失败 → 记录 failed 与原因，不阻断其它资产。
 *
 * 连续执行两次：第一次入队的资产在第二次都会命中 pending-exists，因此不会新增队列条目。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  type AssetScanIssue,
  type AssetDiskFile,
  assetNameIndex,
  scanAssets,
  walkAssetFiles,
} from './asset-scan'
import {
  diffReferenceSets,
  readDeclaredReferences,
  rewriteReferenceFiles,
} from './reference'
import { type QueueFile, enqueue, listQueue } from './review-queue'
import { managedStateDetail } from './review-git'
import {
  type AssetKind,
  isDirKind,
  isSnapshotRelPath,
  isSnapshotTextFile,
  readSnapshotTextFile,
} from './review-paths'

export type ReferenceInitAction = 'up-to-date' | 'queued' | 'pending-exists' | 'failed'

export interface ReferenceInitResultItem {
  kind: AssetKind
  name: string
  action: ReferenceInitAction
  // 仅 failed 时填写：解析/读取/入队失败的具体文案
  reason?: string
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

// 目录型资产：按 `kind/<name>/...` 归组磁盘文件，供快照整体复用；单文件资产不需要。
function groupDirAssetFiles(files: readonly AssetDiskFile[]): Map<string, AssetDiskFile[]> {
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

// 读取某资产当前的快照文件（磁盘线上内容）。主文档用 scanAssets 已读到的内容覆盖，
// 保证「比较/重算」与「入队快照」用的是同一份正文。
function readAssetFiles(
  kind: AssetKind,
  name: string,
  primaryRelPath: string,
  primaryContent: string,
  dirFiles: Map<string, AssetDiskFile[]>,
): QueueFile[] {
  if (!isDirKind(kind)) {
    return [{ relPath: primaryRelPath, content: primaryContent }]
  }
  const prefix = `${kind}/${name}/`
  const out: QueueFile[] = []
  for (const file of dirFiles.get(`${kind}/${name}`) ?? []) {
    if (!file.relPath.startsWith(prefix) || file.symlink) continue
    const relPath = file.relPath.slice(prefix.length)
    if (!isSnapshotRelPath(relPath)) continue
    if (!isSnapshotTextFile(relPath, file.abs)) continue
    const content = readSnapshotTextFile(relPath, file.abs)
    if (content === null) continue
    out.push({ relPath, content })
  }
  // 主文档始终以 scanAssets 的读取结果为准（它已经通过同一套文本/范围判定）
  const primaryRel = kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md'
  const existing = out.findIndex((file) => file.relPath === primaryRel)
  if (existing >= 0) out[existing] = { relPath: primaryRel, content: primaryContent }
  else out.push({ relPath: primaryRel, content: primaryContent })
  out.sort((a, b) => a.relPath.localeCompare(b.relPath))
  return out
}

// 主文档相对路径 → 快照内相对路径（单文件 = <name>.md，目录型 = SKILL.md / WORKFLOW.md）
function primarySnapshotRelPath(kind: AssetKind, name: string): string {
  if (isDirKind(kind)) return kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md'
  return `${name}.md`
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

  const scan = scanAssets(root)
  const names = assetNameIndex(scan)
  // 磁盘扫描一次，目录型资产按 kind/name 归组，避免逐资产重复 walk。
  const dirFiles = groupDirAssetFiles(walkAssetFiles(root))

  // 已有待审条目：先入队、后审核；存在即跳过，绝不覆盖。
  const pendingKeys = new Set(listQueue(root, 'pending').map((entry) => `${entry.kind}/${entry.name}`))

  const results: ReferenceInitResultItem[] = []
  // flow.json 读取失败会出现在 scan.issues；对应资产无法完整重算，记 failed。
  const flowIssue = new Map<string, string>()
  for (const issue of scan.issues) {
    const owner = issueAssetKey(issue)
    if (owner && issue.path.endsWith('/meta-data/flow.json')) {
      flowIssue.set(`${owner.kind}/${owner.name}`, issue.error)
    }
  }

  for (const asset of scan.assets) {
    const key = `${asset.kind}/${asset.name}`
    if (pendingKeys.has(key)) {
      results.push({ kind: asset.kind, name: asset.name, action: 'pending-exists' })
      continue
    }
    const flowError = flowIssue.get(key)
    if (flowError) {
      results.push({ kind: asset.kind, name: asset.name, action: 'failed', reason: `读取 meta-data/flow.json 失败: ${flowError}` })
      continue
    }

    try {
      const primaryRelPath = primarySnapshotRelPath(asset.kind, asset.name)
      const files = readAssetFiles(asset.kind, asset.name, primaryRelPath, asset.content, dirFiles)
      const rewritten = rewriteReferenceFiles({
        kind: asset.kind,
        name: asset.name,
        files,
        knownSkills: names.skills,
        knownWorkflows: names.workflows,
      })
      if (rewritten.error) {
        results.push({ kind: asset.kind, name: asset.name, action: 'failed', reason: rewritten.error })
        continue
      }

      // 畸形 [[ 在普通保存链路里只是 warning（保留可解析部分继续保存）；
      // 存量补齐要求「按正文完整重算」，存在畸形链接时不能静默丢引用，按单项失败处理。
      const malformed = rewritten.diagnostics.find((diagnostic) => diagnostic.code === 'malformed-wikilink')
      if (malformed) {
        results.push({ kind: asset.kind, name: asset.name, action: 'failed', reason: malformed.message })
        continue
      }

      // 与线上主 md 已声明集合比较（type+name；relation 不参与一致性，与 saveAsset 同一口径）。
      // 重复/非法 reference 字段无法可靠判断“已一致”，按读取失败处理，避免把坏数据当缺失覆盖。
      const declared = readDeclaredReferences(asset.content)
      if (declared.error) {
        results.push({ kind: asset.kind, name: asset.name, action: 'failed', reason: declared.error })
        continue
      }
      const diff = diffReferenceSets(rewritten.references, declared.references)
      const upToDate = diff.missing.length === 0 && diff.extra.length === 0
      if (upToDate) {
        results.push({ kind: asset.kind, name: asset.name, action: 'up-to-date' })
        continue
      }

      const queued = enqueue(root, {
        kind: asset.kind,
        name: asset.name,
        files: rewritten.files,
        source: 'update',
      })
      if (!queued.queued) {
        results.push({ kind: asset.kind, name: asset.name, action: 'failed', reason: queued.error || '入队失败' })
        continue
      }
      results.push({
        kind: asset.kind,
        name: asset.name,
        action: 'queued',
        ...(queued.timestamp ? { timestamp: queued.timestamp } : {}),
      })
    } catch (e: any) {
      results.push({ kind: asset.kind, name: asset.name, action: 'failed', reason: e?.message ?? String(e) })
    }
  }

  // 主文档读取失败的资产不在 scan.assets 里：从 scan.issues 里补一条 failed，保证不静默丢失。
  const handledKeys = new Set(results.map((item) => `${item.kind}/${item.name}`))
  for (const issue of scan.issues) {
    if (issue.path.endsWith('/meta-data/flow.json')) continue
    const owner = issueAssetKey(issue)
    if (!owner) continue
    const key = `${owner.kind}/${owner.name}`
    if (handledKeys.has(key)) continue
    handledKeys.add(key)
    results.push({ kind: owner.kind, name: owner.name, action: 'failed', reason: `读取 ${issue.path} 失败: ${issue.error}` })
  }

  results.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  const counts = countResults(results)
  return { success: true, total: results.length, results, counts }
}
