/**
 * 托管分支 HEAD 的资产索引。
 *
 * `reference init` 需要对「HEAD 里已跟踪的全部资产」做判断，逐资产一次 `git show` /
 * `git rev-parse` 在大项目上会变成几百个 git 进程（P2-6 / R2-P2-3）。这里把 HEAD 的读取
 * 收敛成固定两次 git 调用：
 * 1. `git ls-tree -r -t -z HEAD`：一次拿到整棵树的路径、模式、对象 SHA；
 * 2. `git cat-file --batch`：一次批量取回需要的 blob 内容。
 *
 * 索引内容与 `collectLiveAssetFiles` / `readHeadAssetText` 同一口径：
 * - 只收快照域内的文本文件（isSnapshotRelPath + decodeSnapshotTextBuffer）；
 * - 已知二进制扩展名直接跳过；
 * - 目录型资产取整目录，单文件资产只有主文档；
 * - 主文档不是文本 / 是符号链接时记录 primaryProblem，由调用方按 failed 处理。
 *
 * 本模块只读 HEAD，不读工作区；HEAD 还没有提交时由调用方跳过（见 hasCommits）。
 */
import * as child_process from 'node:child_process'
import * as path from 'node:path'
import { primaryAssetOf } from './asset-scan'
import {
  type AssetKind,
  decodeSnapshotTextBuffer,
  isAssetKind,
  isBinaryPath,
  isDirKind,
  isSnapshotRelPath,
  normalizeAssetNameForKind,
} from './review-paths'

// git 里符号链接的对象模式：blob 内容是链接目标路径，不是主文档正文。
const SYMLINK_MODE = '120000'

// 资产目录里的队列元数据 / 系统垃圾：永不属于资产内容（与 headAssetFiles 过滤同口径）。
const META_BASENAMES = new Set(['.review.json', '.DS_Store'])

const MAX_GIT_BUFFER = 512 * 1024 * 1024

export interface HeadAssetFile {
  // 相对资产根（目录型 = 资产目录内相对路径；单文件 = <name>.md）
  relPath: string
  content: string
}

export interface HeadAsset {
  kind: AssetKind
  // HEAD 路径里的原始名称（未 trim），用于和磁盘名比对冲突
  rawName: string
  // 归一化名称（trim / 去 .md）
  name: string
  primaryRelPath: string
  // 主文档不可用时的原因；此时 files 为空
  primaryProblem?: 'symlink' | 'non-text' | 'missing'
  files: HeadAssetFile[]
  // 资产在 HEAD 的基线标识：目录型 = tree SHA，单文件 = blob SHA（与 headAssetRef 同值）
  baseRef?: string
}

export interface HeadAssetIndex {
  assets: HeadAsset[]
  skills: string[]
  workflows: string[]
}

export const EMPTY_HEAD_ASSET_INDEX: HeadAssetIndex = { assets: [], skills: [], workflows: [] }

interface TreeRecord {
  mode: string
  type: string
  sha: string
  repoPath: string
}

interface DirFileRecord {
  kind: AssetKind
  rawName: string
  relPath: string
  sha: string
  isPrimary: boolean
  mode: string
}

function repoDir(root: string): string {
  return path.join(root, '.ocean')
}

function gitText(root: string, args: string[]): { ok: boolean; stdout: string; error?: string } {
  const res = child_process.spawnSync('git', ['-C', repoDir(root), ...args], {
    maxBuffer: MAX_GIT_BUFFER,
    encoding: 'utf-8',
  })
  if (res.error) return { ok: false, stdout: '', error: res.error.message }
  if (res.status !== 0) {
    return { ok: false, stdout: '', error: `${res.stderr || ''}${res.stdout || ''}`.trim() || 'git 调用失败' }
  }
  return { ok: true, stdout: String(res.stdout ?? '') }
}

/**
 * 批量读取 blob：键是 SHA，值是按 UTF-8 解码前拿到的原始字节。
 * 缺失对象（理论上不会出现）直接跳过；整体失败返回 error。
 */
export function readHeadBlobs(
  root: string,
  shas: readonly string[],
): { blobs?: Map<string, Buffer>; error?: string } {
  const unique = [...new Set(shas.filter(Boolean))]
  if (unique.length === 0) return { blobs: new Map() }
  const res = child_process.spawnSync('git', ['-C', repoDir(root), 'cat-file', '--batch'], {
    input: `${unique.join('\n')}\n`,
    maxBuffer: MAX_GIT_BUFFER,
  })
  if (res.error) return { error: `读取 HEAD 内容失败: ${res.error.message}` }
  if (res.status !== 0) {
    const detail = res.stderr ? res.stderr.toString('utf-8').trim() : ''
    return { error: detail || '读取 HEAD 内容失败' }
  }
  const out = res.stdout ?? Buffer.alloc(0)
  const blobs = new Map<string, Buffer>()
  let pos = 0
  while (pos < out.length) {
    const lf = out.indexOf(0x0a, pos)
    if (lf < 0) break
    const header = out.subarray(pos, lf).toString('utf-8')
    pos = lf + 1
    if (header.endsWith(' missing')) continue
    const parts = header.split(' ')
    if (parts.length !== 3) return { error: `无法解析 cat-file 输出: ${header}` }
    const [sha, , sizeText] = parts
    const size = Number(sizeText)
    if (!Number.isFinite(size) || size < 0) return { error: `无法解析 cat-file 输出: ${header}` }
    const end = pos + size
    if (end > out.length) return { error: 'cat-file 输出被截断' }
    blobs.set(sha, out.subarray(pos, end))
    // 每个对象后面跟一个 LF
    pos = end + 1
  }
  return { blobs }
}

function parseTree(stdout: string): TreeRecord[] {
  const records: TreeRecord[] = []
  for (const record of stdout.split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const parts = record.slice(0, tab).split(' ')
    if (parts.length < 3) continue
    records.push({ mode: parts[0], type: parts[1], sha: parts[2], repoPath: record.slice(tab + 1) })
  }
  return records
}

function primaryBasename(kind: AssetKind): string {
  return kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md'
}

/**
 * 读取 HEAD 的资产索引。`HEAD` 没有提交时返回空索引（调用方把磁盘当唯一真相）；
 * 其余 git 失败返回 error，由调用方决定是否降级。
 */
export function readHeadAssetIndex(root: string): { index?: HeadAssetIndex; error?: string } {
  const tree = gitText(root, ['-c', 'core.quotepath=false', 'ls-tree', '-r', '-t', '-z', 'HEAD'])
  if (!tree.ok) return { error: `读取 HEAD 目录树失败: ${tree.error}` }
  const records = parseTree(tree.stdout)

  const dirTrees = new Map<string, string>()
  const dirPrimaries = new Map<string, DirFileRecord>()
  const dirFiles: DirFileRecord[] = []
  const singlePrimaries = new Map<string, DirFileRecord>()

  for (const record of records) {
    const segs = record.repoPath.split('/')
    const kind = segs[0]
    if (!isAssetKind(kind)) continue
    if (isDirKind(kind)) {
      if (segs.length < 2) continue
      const rawName = segs[1]
      const key = `${kind}\0${rawName}`
      if (segs.length === 2 && record.type === 'tree') {
        dirTrees.set(key, record.sha)
        continue
      }
      if (segs.length < 3 || record.type !== 'blob') continue
      if (META_BASENAMES.has(segs[segs.length - 1])) continue
      // 运行期 instance 段等不属于快照域（与 collectLiveAssetFiles 同一判定）
      if (!isSnapshotRelPath(record.repoPath)) continue
      const relPath = segs.slice(2).join('/')
      if (isBinaryPath(relPath)) continue
      const file: DirFileRecord = {
        kind,
        rawName,
        relPath,
        sha: record.sha,
        mode: record.mode,
        isPrimary: segs.length === 3 && segs[2] === primaryBasename(kind),
      }
      dirFiles.push(file)
      // 只有「原始目录名就是规范化名」才算 canonical tracked（与 headAssetRef 的
      // HEAD:<kind>/<name> 完全同一路径）；`skills/s /` 这类非规范名不会被当成 skills/s。
      if (file.isPrimary && normalizeAssetNameForKind(kind, rawName) === rawName) dirPrimaries.set(key, file)
      continue
    }
    if (record.type !== 'blob') continue
    const primary = primaryAssetOf(record.repoPath)
    if (!primary) continue
    // 知识 INDEX.md 是生成索引，不是可被引用的知识资产（与 scanAssets 同一判定）。
    if (primary.kind === 'knowledges' && primary.name.toLowerCase() === 'index') continue
    const rawName = segs.slice(1).join('/').replace(/\.md$/i, '')
    // 只认规范路径（<name>.md，扩展名大小写敏感）：`nodes/A.MD` 在 headAssetRef 眼里是
    // 「HEAD 不存在」，这里也不能把它当 tracked，否则入队 baseRef 与通过时的基线校验
    // 会指向两个不同对象，条目永远无法通过。
    if (record.repoPath !== `${kind}/${primary.name}.md`) continue
    singlePrimaries.set(`${kind}\0${rawName}`, {
      kind,
      rawName,
      relPath: `${primary.name}.md`,
      sha: record.sha,
      mode: record.mode,
      isPrimary: true,
    })
  }

  const needed = new Set<string>()
  for (const file of dirFiles) needed.add(file.sha)
  for (const primary of singlePrimaries.values()) needed.add(primary.sha)
  const batch = readHeadBlobs(root, [...needed])
  if (!batch.blobs) return { error: batch.error }

  const assets: HeadAsset[] = []

  for (const primary of singlePrimaries.values()) {
    const name = normalizeAssetNameForKind(primary.kind, primary.rawName)
    if (!name) continue
    const relPath = `${name}.md`
    const buf = batch.blobs.get(primary.sha)
    let primaryProblem: HeadAsset['primaryProblem']
    let content: string | null = null
    if (primary.mode === SYMLINK_MODE) primaryProblem = 'symlink'
    else if (!buf) primaryProblem = 'missing'
    else {
      content = decodeSnapshotTextBuffer(relPath, buf)
      if (content === null) primaryProblem = 'non-text'
    }
    assets.push({
      kind: primary.kind,
      rawName: primary.rawName,
      name,
      primaryRelPath: relPath,
      ...(primaryProblem ? { primaryProblem } : {}),
      files: content === null ? [] : [{ relPath, content }],
      baseRef: primary.sha,
    })
  }

  for (const [key, primary] of dirPrimaries) {
    const name = normalizeAssetNameForKind(primary.kind, primary.rawName)
    if (!name) continue
    const files: HeadAssetFile[] = []
    for (const file of dirFiles) {
      if (file.kind !== primary.kind || file.rawName !== primary.rawName) continue
      const buf = batch.blobs.get(file.sha)
      if (!buf) continue
      const content = decodeSnapshotTextBuffer(file.relPath, buf)
      if (content === null) continue
      files.push({ relPath: file.relPath, content })
    }
    files.sort((a, b) => a.relPath.localeCompare(b.relPath))
    let primaryProblem: HeadAsset['primaryProblem']
    if (primary.mode === SYMLINK_MODE) primaryProblem = 'symlink'
    else if (!batch.blobs.get(primary.sha)) primaryProblem = 'missing'
    else if (!files.some((file) => file.relPath === primaryBasename(primary.kind))) primaryProblem = 'non-text'
    const baseRef = dirTrees.get(key) || primary.sha
    assets.push({
      kind: primary.kind,
      rawName: primary.rawName,
      name,
      primaryRelPath: primaryBasename(primary.kind),
      ...(primaryProblem ? { primaryProblem } : {}),
      files: primaryProblem ? [] : files,
      baseRef,
    })
  }

  const namesOf = (kind: AssetKind): string[] =>
    [...new Set(assets.filter((asset) => asset.kind === kind).map((asset) => asset.name))].sort()

  return { index: { assets, skills: namesOf('skills'), workflows: namesOf('workflows') } }
}

/**
 * HEAD 是否存在提交。`ls-tree HEAD` 在空仓库上同样失败，所以调用方必须先过这一关，
 * 否则「还没有基线提交」会被误报成仓库损坏。
 */
export function hasHeadCommit(root: string): boolean {
  const res = child_process.spawnSync('git', ['-C', repoDir(root), 'rev-parse', '--verify', '--quiet', 'HEAD'])
  return res.status === 0
}
