import * as fs from 'node:fs'
import * as path from 'node:path'
import * as child_process from 'node:child_process'
import {
  ASSET_KINDS,
  type AssetKind,
  decodeSnapshotTextBuffer,
  isAssetKind,
  isDirKind,
  isSnapshotRelPath,
  normalizeAssetName,
} from './review-paths'
import { assetNameIndex, scanAssets, type AssetScanIgnored } from './asset-scan'
import {
  type IgnoredReferenceLink,
  type UnresolvedReferenceLink,
  rewriteAssetReferences,
} from './reference'

// 托管仓库根 = <project>/.ocean，默认托管分支
export const DEFAULT_BRANCH = 'ocean-assets'

// 白名单：* 先全忽略，!*/ 放开目录遍历，再放行六类与 eval/tasks；instance 在放行之后再次忽略。
// eval/batches、candidates、traces、codebases/、reviewQueue/、setting/、template/、agent-review-sessions/、*.json 全部落在 * 之下。
export const GITIGNORE_CONTENT = `*
!*/
!.gitignore
!nodes/**
!resources/**
!agents/**
!knowledges/**
!skills/**
!workflows/**
!eval/tasks/**
workflows/*/instance/
**/.DS_Store
`

// 历史自动生成的版本：仅当 .ocean/.gitignore 与其中某个版本逐字节一致时才自动升级，
// 避免覆盖用户自定义规则。11b1d8b 起的旧版缺少 !eval/tasks/**，会让 .ocean/eval/tasks 被 * 忽略。
export const LEGACY_GITIGNORE_CONTENTS: readonly string[] = [
  `*
!*/
!.gitignore
!nodes/**
!resources/**
!agents/**
!knowledges/**
!skills/**
!workflows/**
workflows/*/instance/
**/.DS_Store
`,
]

const EVAL_TASKS_WHITELIST_LINE = '!eval/tasks/**'

function gitignoreHasEvalTasksWhitelist(content: string): boolean {
  return content.split('\n').some((line) => line.trim() === EVAL_TASKS_WHITELIST_LINE)
}

export interface EnsureGitignoreResult {
  // 是否写入/升级了文件
  updated: boolean
  // 文件含用户自定义规则（未自动改动）
  custom?: boolean
  // 自定义文件里是否已手动放行 eval/tasks（决定是否还要提示用户手动添加）
  hasEvalTasksWhitelist?: boolean
  error?: string
}

export interface ReviewGitConfig {
  branch: string
  // 首次同步门禁：该分支上的初始化（基线）提交 hash（40 位全 SHA）；缺失时按该分支根提交兜底
  initialCommit: string
  llmCommitMessageEnabled: boolean
  llmCommitMessagePrompt: string
  llmProviderId: string
  llmModel: string
}

const DEFAULT_REVIEW_CONFIG: ReviewGitConfig = {
  branch: DEFAULT_BRANCH,
  initialCommit: '',
  llmCommitMessageEnabled: false,
  llmCommitMessagePrompt: '',
  llmProviderId: '',
  llmModel: '',
}

const CONFIG_FILE = 'review-git.json'
const LEGACY_KNOWLEDGE_CONFIG_FILE = 'knowledge-git.json'
const FULL_SHA_RE = /^[0-9a-f]{40}$/i

// 合法 40 位全 SHA 归一化为小写；其它输入（空串 / 短 SHA / 脏值）返回空串
function normalizeFullSha(value: unknown): string {
  const sha = String(value ?? '').trim()
  return FULL_SHA_RE.test(sha) ? sha.toLowerCase() : ''
}

function repoDir(root: string): string {
  return path.join(root, '.ocean')
}

// 幂等确保 .ocean/.gitignore 放行 eval/tasks：
// - 不存在 → 写当前白名单
// - 与当前白名单完全一致 → 不动
// - 与某个已知历史版本完全一致 → 升级为当前白名单（updated:true）
// - 其它（用户改过）→ 不动，返回 custom:true，绝不覆盖用户规则
export function ensureGitignore(root: string): EnsureGitignoreResult {
  const file = path.join(repoDir(root), '.gitignore')
  let content: string | null = null
  try {
    if (fs.existsSync(file)) content = fs.readFileSync(file, 'utf-8')
  } catch (e: any) {
    return { updated: false, error: `读取 .ocean/.gitignore 失败: ${e?.message ?? String(e)}` }
  }
  if (content === null) {
    try {
      fs.mkdirSync(repoDir(root), { recursive: true })
      fs.writeFileSync(file, GITIGNORE_CONTENT, 'utf-8')
      return { updated: true, hasEvalTasksWhitelist: true }
    } catch (e: any) {
      return { updated: false, error: `写入 .ocean/.gitignore 失败: ${e?.message ?? String(e)}` }
    }
  }
  if (content === GITIGNORE_CONTENT) return { updated: false, hasEvalTasksWhitelist: true }
  if (LEGACY_GITIGNORE_CONTENTS.includes(content)) {
    try {
      fs.writeFileSync(file, GITIGNORE_CONTENT, 'utf-8')
      return { updated: true, hasEvalTasksWhitelist: true }
    } catch (e: any) {
      return { updated: false, error: `升级 .ocean/.gitignore 失败: ${e?.message ?? String(e)}` }
    }
  }
  return {
    updated: false,
    custom: true,
    hasEvalTasksWhitelist: gitignoreHasEvalTasksWhitelist(content),
  }
}

function realPath(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

function errText(res: child_process.SpawnSyncReturns<string>): string {
  return `${res.stderr || ''}${res.stdout || ''}`.trim()
}

// 在 .ocean 仓库内执行 git
export function runGit(root: string, args: string[]): child_process.SpawnSyncReturns<string> {
  return child_process.spawnSync('git', ['-C', repoDir(root), ...args], { encoding: 'utf-8' })
}

// 校验并解析 git 引用 → 完整 commit SHA。短 SHA / HEAD / HEAD~2 / tag 都能落到提交（`^{commit}`）。
// 不合法时返回 git 的原始报错文本，由调用方组织成人话（不同子命令的提示口径不同）。
export function resolveCommitRef(root: string, ref: string): { sha?: string; error?: string } {
  const value = String(ref ?? '').trim()
  // 以 `-` 开头的值会被 git 当成选项（`--from --all` 之类），在这里就拦住，不给 git 解释机会
  if (!value || value.startsWith('-')) return { error: `非法的 git 引用: ${ref}` }
  const res = runGit(root, ['rev-parse', '--verify', '--quiet', `${value}^{commit}`])
  const sha = String(res.stdout || '').trim()
  if (res.status !== 0 || !/^[0-9a-f]{40}$/i.test(sha)) {
    return { error: errText(res) || `无法解析为提交: ${value}` }
  }
  return { sha }
}

// 某个 ref 下与 pathspec 匹配的文件路径（仓库相对路径，目录型资产含子目录）。
// 读的是已提交的树，不是工作区：未提交/未跟踪的文件不会出现。
export function listGitTreePaths(root: string, ref: string, pathspec: string): { paths?: string[]; error?: string } {
  // core.quotepath=false：中文/空格资产名原样输出，避免被 git 转义成 "\\350\\256..."
  const res = runGit(root, ['-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', ref, '--', pathspec])
  if (res.status !== 0) return { error: errText(res) || `读取 ${ref} 的目录树失败` }
  const paths = String(res.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean)
  return { paths }
}

// 某个 ref 下某个文件的原始字节。
// 必须走字节而不是 utf-8 字符串：二进制内容一旦被当成字符串，判文本/算行数全是错的。
// 文件不存在与读取失败分开报（把失败当「不存在」会让 diff 谎报「文件被删除」）。
export function readGitBlob(root: string, ref: string, repoPath: string): { buffer?: Buffer; error?: string } {
  const res = child_process.spawnSync('git', ['-C', repoDir(root), 'show', `${ref}:${repoPath}`], {
    maxBuffer: 64 * 1024 * 1024,
  })
  if (res.error) return { error: `读取 ${ref}:${repoPath} 失败: ${res.error.message}` }
  if (res.status !== 0) {
    const detail = (res.stderr ? res.stderr.toString('utf-8') : '').trim()
    return { error: detail || `读取 ${ref}:${repoPath} 失败` }
  }
  return { buffer: res.stdout ?? Buffer.alloc(0) }
}

// 托管状态：none = 没有 .ocean/.git；managed = 可用；error = 有 .git 但 git 不可用/仓库损坏。
// 区分 error 与 none 是关键：两者都当成「未托管」会让写入静默直落线上（P1-2）。
export type ManagedState = 'none' | 'managed' | 'error'

export interface ManagedStateDetail {
  state: ManagedState
  error?: string
}

export function managedStateDetail(root: string): ManagedStateDetail {
  if (!fs.existsSync(path.join(repoDir(root), '.git'))) return { state: 'none' }
  let res: child_process.SpawnSyncReturns<string>
  try {
    res = runGit(root, ['rev-parse', '--show-toplevel'])
  } catch (e: any) {
    return { state: 'error', error: `git 调用失败: ${e?.message ?? String(e)}` }
  }
  if (res.error || res.status !== 0 || typeof res.stdout !== 'string') {
    const detail = errText(res) || String((res.error as any)?.message || '')
    return { state: 'error', error: detail || 'git 不可用或仓库损坏（rev-parse 失败）' }
  }
  const top = String(res.stdout).trim()
  if (realPath(top) !== realPath(repoDir(root))) {
    return { state: 'error', error: `.ocean/.git 不是独立仓库根（rev-parse 返回 ${top}）` }
  }
  return { state: 'managed' }
}

// 仓库自己是否为 git 根（而不是父仓库的子目录）
export function managedState(root: string): ManagedState {
  return managedStateDetail(root).state
}

// 资产在托管分支 HEAD 中「不存在」时的基线标识（首次创建）。
// 用固定字符串而不是 null/空串：null 会与「旧条目没有这个字段」混淆，空串会被当成合法值比对上。
export const ABSENT_ASSET_REF = 'absent'

// 资产在仓库内的对象路径：单文件 <kind>/<name>.md，目录型 <kind>/<name>（tree）
function assetObjectPath(kind: AssetKind, norm: string): string {
  return isDirKind(kind) ? `${kind}/${norm}` : `${kind}/${norm}.md`
}

/**
 * 资产在托管分支 HEAD 上的基线标识：单文件取 blob SHA，目录型资产取 tree SHA；
 * 资产不在 HEAD 里（首次创建）时返回固定值 ABSENT_ASSET_REF。
 *
 * 读不到（未托管 / 仓库不可用 / 还没有基线提交 / rev-parse 其它失败）时返回 error，
 * 由调用方决定降级策略：绝不能把「读不到」当成 ABSENT_ASSET_REF，否则首次创建的快照
 * 会被误判为「基线已过期」。
 */
export function headAssetRef(root: string, kind: AssetKind, name: string): { ref?: string; error?: string } {
  const norm = normalizeAssetName(name)
  if (!norm) return { error: `非法资产名: ${name}` }
  const objectPath = assetObjectPath(kind, norm)
  // 成功路径只跑一次 git：--verify --quiet 下「资产不存在」是退出码 1 且无输出
  const res = runGit(root, ['rev-parse', '--verify', '--quiet', `HEAD:${objectPath}`])
  const out = String(res.stdout || '').trim()
  if (res.status === 0 && /^[0-9a-f]{40,64}$/i.test(out)) return { ref: out }
  // 只有失败分支才去做诊断（未托管 / 仓库不可用 / 还没有基线提交）
  const detail = managedStateDetail(root)
  if (detail.state === 'none') return { error: '尚未开启资产托管' }
  if (detail.state === 'error') return { error: detail.error || '资产托管仓库不可用' }
  // 没有提交时 rev-parse 同样是退出码 1（与「路径不存在」区分不开，必须先排掉）
  if (!hasCommits(root)) return { error: '托管分支还没有基线提交' }
  if (res.status === 1 && !out) return { ref: ABSENT_ASSET_REF }
  return { error: errText(res) || `读取 HEAD:${objectPath} 失败` }
}

/**
 * 批量版 headAssetRef：一次 git 调用算出多条资产的基线标识（审核列表一次要判很多条）。
 *
 * 每条资产各跑一次 rev-parse 会让列表多出上百毫秒的进程开销，这里用一次 `ls-tree` 拿完整批：
 * 已存在的路径给出 blob/tree SHA，不存在的路径 git 直接不输出 → 记为 ABSENT_ASSET_REF。
 * pathspec 用 `:(literal)` 前缀：资产名里带 * ? [ 时不会被当成 glob 误匹配其它文件。
 *
 * 返回的 Map key 是 `${kind}/${name}`。读不到仓库时返回 error，refs 为 undefined。
 */
export function headAssetRefs(
  root: string,
  assets: Array<{ kind: AssetKind; name: string }>,
): { refs?: Map<string, string>; error?: string } {
  const wanted = new Map<string, string>()
  for (const asset of assets) {
    const norm = normalizeAssetName(asset.name)
    if (!norm) continue
    wanted.set(`${asset.kind}/${norm}`, assetObjectPath(asset.kind, norm))
  }
  if (wanted.size === 0) return { refs: new Map() }
  const paths = [...new Set(wanted.values())]
  // -z：路径按 NUL 分隔，避免中文/空格/引号被转义后再解回来
  const res = runGit(root, [
    '-c', 'core.quotepath=false',
    'ls-tree', '-z', 'HEAD', '--',
    ...paths.map((p) => `:(literal)${p}`),
  ])
  if (res.status !== 0) {
    // 失败分支才做诊断（成功路径只跑一次 git：列表里条目多时差别很大）
    const detail = managedStateDetail(root)
    if (detail.state === 'none') return { error: '尚未开启资产托管' }
    if (detail.state === 'error') return { error: detail.error || '资产托管仓库不可用' }
    if (!hasCommits(root)) return { error: '托管分支还没有基线提交' }
    return { error: errText(res) || '读取 HEAD 目录树失败' }
  }
  const shaByPath = new Map<string, string>()
  for (const record of String(res.stdout || '').split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    // <mode> <type> <sha>\t<path>
    const sha = record.slice(0, tab).split(' ')[2]
    if (sha) shaByPath.set(record.slice(tab + 1), sha)
  }
  const refs = new Map<string, string>()
  for (const [key, repoPath] of wanted) refs.set(key, shaByPath.get(repoPath) || ABSENT_ASSET_REF)
  return { refs }
}

export function isManaged(root: string): boolean {
  return managedState(root) === 'managed'
}

// ---------- 托管分支 HEAD 上的资产内容（「线上 / 已通过」的唯一来源） ----------

// 资产在 HEAD 树里的对象路径：目录型 <kind>/<name>，单文件 <kind>/<name>.md
function headAssetScope(kind: AssetKind, norm: string): string {
  return isDirKind(kind) ? `${kind}/${norm}` : `${kind}/${norm}.md`
}

// 仓库内路径 → 资产内相对路径：目录型去掉 <kind>/<name>/，单文件去掉 <kind>/
function headAssetRelative(kind: AssetKind, norm: string, repoPath: string): string | null {
  if (isDirKind(kind)) {
    const prefix = `${kind}/${norm}/`
    return repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : null
  }
  const prefix = `${kind}/`
  return repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : null
}

// 队列元数据 / 垃圾文件：永不属于资产内容（与同步 / 入队过滤同一口径）
const ASSET_META_BASENAMES = new Set(['.review.json', '.git', '.DS_Store'])

// relPath 安全校验：资产内相对路径（不含越界、不含元数据文件）
function isSafeAssetRelPath(relPath: string): boolean {
  const p = String(relPath ?? '')
  if (!p || p.startsWith('/') || p.includes('\\')) return false
  const segs = p.split('/')
  if (segs.some((seg) => seg === '' || seg === '.' || seg === '..')) return false
  if (segs.includes('.git')) return false
  const base = segs[segs.length - 1]
  if (ASSET_META_BASENAMES.has(base)) return false
  return true
}

// HEAD 树里该资产范围内的全部文件（仓库内路径），不含 .review.json / .git / .DS_Store。
// 读的是已提交的树：工作区的未提交改动 / 未跟踪文件不会出现；无 HEAD 提交 / 资产不在 HEAD → []。
function headAssetRepoPathsAll(root: string, kind: AssetKind, name: string): string[] {
  if (!isAssetKind(String(kind))) return []
  const norm = normalizeAssetName(name)
  if (!norm) return []
  const scope = headAssetScope(kind, norm)
  // -z + core.quotepath=false：中文/空格/引号路径原样输出，不被转义
  const res = runGit(root, [
    '-c', 'core.quotepath=false',
    'ls-tree', '-r', '-z', 'HEAD', '--', `:(literal)${scope}`,
  ])
  if (res.status !== 0) return []
  const out: string[] = []
  for (const record of String(res.stdout || '').split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    // <mode> <type> <sha>\t<path>
    const meta = record.slice(0, tab).split(' ')
    if (meta[1] !== 'blob') continue
    const repoPath = record.slice(tab + 1)
    const relPath = headAssetRelative(kind, norm, repoPath)
    if (!relPath || !isSafeAssetRelPath(relPath)) continue
    out.push(repoPath)
  }
  return [...new Set(out)].sort()
}

/**
 * HEAD 树里该资产范围内的全部文件（**相对资产根**的 relPath）。
 * 只含快照域内的路径（isSnapshotRelPath）+ 排除 .review.json / .git / .DS_Store。
 * 无 HEAD 提交 / 资产不在 HEAD → 返回 []，不抛错。
 */
export function headAssetFiles(root: string, kind: AssetKind, name: string): string[] {
  if (!isAssetKind(String(kind))) return []
  const norm = normalizeAssetName(name)
  if (!norm) return []
  return headAssetRepoPathsAll(root, kind, norm)
    .map((repoPath) => headAssetRelative(kind, norm, repoPath))
    .filter((p): p is string => !!p && isSnapshotRelPath(p))
    .sort()
}

/**
 * HEAD 树里该资产范围内的**全部**文件（相对资产根），包括快照域之外的路径（如 instance 段）与二进制文件。
 * 用于审核链路判断「HEAD 里有哪些文件」：删除候选过滤 isSnapshotRelPath + 文本，
 * 快照域外的文本文件列 preserved（不删），非文本列 binary（不删、不进删除候选）。
 */
export function headAssetTreeFiles(root: string, kind: AssetKind, name: string): string[] {
  if (!isAssetKind(String(kind))) return []
  const norm = normalizeAssetName(name)
  if (!norm) return []
  return headAssetRepoPathsAll(root, kind, norm)
    .map((repoPath) => headAssetRelative(kind, norm, repoPath))
    .filter((p): p is string => !!p)
    .sort()
}

/**
 * HEAD 里该资产某文件的原始字节。
 * 不是合法资产路径 / 不在 HEAD / 读取失败 → null（不抛错）。
 */
export function readHeadAssetBytes(root: string, kind: AssetKind, name: string, relPath: string): Buffer | null {
  if (!isAssetKind(String(kind))) return null
  const norm = normalizeAssetName(name)
  if (!norm) return null
  const rel = String(relPath ?? '')
  if (!isSafeAssetRelPath(rel)) return null
  // 单文件资产只有主文件本身，不接受同目录下其它相对路径
  if (!isDirKind(kind) && rel !== `${norm}.md`) return null
  const repoPath = isDirKind(kind) ? `${kind}/${norm}/${rel}` : `${kind}/${rel}`
  const blob = readGitBlob(root, 'HEAD', repoPath)
  if (blob.error || blob.buffer === undefined) return null
  return blob.buffer
}

/**
 * HEAD 里该资产某文件的文本内容（readGitBlob + decodeTextBuffer，与 isSnapshotTextFile 同一把尺子）。
 * 文件不在 HEAD 或不是合法 UTF-8 文本（含已知二进制扩展名）→ null。
 */
export function readHeadAssetText(root: string, kind: AssetKind, name: string, relPath: string): string | null {
  const buffer = readHeadAssetBytes(root, kind, name, relPath)
  if (buffer === null) return null
  return decodeSnapshotTextBuffer(String(relPath ?? ''), buffer)
}

/**
 * 更新类操作用的「现有内容」底稿：托管态优先读 HEAD（已通过版本），
 * HEAD 不存在时回退磁盘（支持拷进 .ocean 但还没通过审核的新资产继续 update）。
 * 两处都没有返回 null。
 */
export function readAssetTextForUpdate(
  root: string,
  kind: AssetKind,
  name: string,
  relPath: string,
  diskPath: string,
): string | null {
  const headText = readHeadAssetText(root, kind, name, relPath)
  if (headText !== null) return headText
  if (fs.existsSync(diskPath)) return fs.readFileSync(diskPath, 'utf-8')
  return null
}

/**
 * 托管态写操作（入队 / 通过）的前置步骤：把工作区 + 暂存区里所有已跟踪文件回退到分支 HEAD
 * （等价 `git reset --hard HEAD`），让工作区变干净后再继续原逻辑，用户不感知。
 *
 * - 未托管（没有 .ocean/.git）/ 仓库不可用（error）：不做事，返回 success
 *   （托管状态检查由调用方负责，本函数不重复报错）；
 * - 还没有 HEAD 提交：跳过，不报致命错误；
 * - untracked 与 ignored 文件（reviewQueue / review-git.json / workflowDrafts / workflows 下的 instance）原样保留；
 * - git 失败时返回 git 原文，由调用方中止操作。
 */
export function revertAssetWorktreeToHead(root: string): { success: boolean; error?: string } {
  if (managedStateDetail(root).state !== 'managed') return { success: true }
  if (!hasCommits(root)) return { success: true }
  const res = runGit(root, ['reset', '--hard', 'HEAD'])
  if (res.status !== 0) return { success: false, error: errText(res) || 'git reset --hard HEAD 失败' }
  return { success: true }
}

// 写路径的统一前置检查：未托管（可直接落盘）返回 null；托管可用返回 null；异常返回错误文案
function managedBlockReason(root: string, action: string): string | null {
  const detail = managedStateDetail(root)
  if (detail.state === 'managed') return null
  if (detail.state === 'none') return '尚未开启资产托管'
  return `资产托管仓库不可用（${action}已中止，不会直写线上）: ${detail.error}`
}

// 提交身份：优先用 git 全局配置，缺失时回退内置身份（与知识库旧实现一致）。
// 导出给 review-sync 复用：同步提交与审核通过提交用同一套身份回退，不另起一份。
export function identityArgs(): string[] {
  const args: string[] = []
  try {
    const email = child_process.spawnSync('git', ['config', 'user.email'], { encoding: 'utf-8' })
    if (email.status !== 0 || !String(email.stdout || '').trim()) args.push('-c', 'user.email=ocean@local')
    const name = child_process.spawnSync('git', ['config', 'user.name'], { encoding: 'utf-8' })
    if (name.status !== 0 || !String(name.stdout || '').trim()) args.push('-c', 'user.name=Ocean')
  } catch {
    args.push('-c', 'user.email=ocean@local', '-c', 'user.name=Ocean')
  }
  return args
}

function hasCommits(root: string): boolean {
  return runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).status === 0
}

function branchExists(root: string, branch: string): boolean {
  return runGit(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0
}

function currentBranch(root: string): string | null {
  const res = runGit(root, ['symbolic-ref', '--short', '-q', 'HEAD'])
  if (res.status !== 0 || typeof res.stdout !== 'string') return null
  const branch = res.stdout.trim()
  return branch || null
}

export function readReviewConfig(root: string): ReviewGitConfig {
  const configPath = path.join(repoDir(root), CONFIG_FILE)
  if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Partial<ReviewGitConfig>
      return {
        ...DEFAULT_REVIEW_CONFIG,
        ...raw,
        branch: String(raw.branch || DEFAULT_BRANCH),
        initialCommit: normalizeFullSha(raw.initialCommit),
      }
    } catch {
      return { ...DEFAULT_REVIEW_CONFIG }
    }
  }
  // 旧的 knowledge-git.json 只作为一次性迁移来源：这里只读取值，不落盘。
  // 读配置必须保持只读（状态查询、CLI status 都走这里），迁移结果在 init 时持久化。
  const legacyPath = path.join(repoDir(root), LEGACY_KNOWLEDGE_CONFIG_FILE)
  const migrated = { ...DEFAULT_REVIEW_CONFIG }
  if (fs.existsSync(legacyPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(legacyPath, 'utf-8')) as Partial<ReviewGitConfig>
      migrated.llmCommitMessageEnabled = !!raw.llmCommitMessageEnabled
      migrated.llmCommitMessagePrompt = raw.llmCommitMessagePrompt || ''
      migrated.llmProviderId = raw.llmProviderId || ''
      migrated.llmModel = raw.llmModel || ''
    } catch {
      // 旧配置损坏时忽略，使用默认值
    }
  }
  return migrated
}

// 磁盘上已有的 initialCommit：只读配置文件本身（不走旧 knowledge-git.json 迁移，那里没有该字段）
function readPersistedInitialCommit(root: string): string {
  const configPath = path.join(repoDir(root), CONFIG_FILE)
  if (!fs.existsSync(configPath)) return ''
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Partial<ReviewGitConfig>
    return normalizeFullSha(raw.initialCommit)
  } catch {
    return ''
  }
}

export function writeReviewConfig(root: string, config: ReviewGitConfig): { success: boolean; error?: string } {
  const branch = String(config?.branch ?? '').trim() || DEFAULT_BRANCH
  // 分支名在这里统一校验：init（git init -b）/ ensureBranch（checkout -b）/ IPC 都走这一个入口
  if (!isValidBranchName(branch)) return { success: false, error: `非法的分支名: ${config?.branch}` }
  // 防抹掉：渲染层整对象回写（save-review-config）时可能不带/带空 initialCommit，
  // 非法或缺失时保留磁盘上已有的初始提交 hash，绝不写空
  const initialCommit = normalizeFullSha(config?.initialCommit) || readPersistedInitialCommit(root)
  const normalized: ReviewGitConfig = {
    branch,
    initialCommit,
    llmCommitMessageEnabled: !!config?.llmCommitMessageEnabled,
    llmCommitMessagePrompt: typeof config?.llmCommitMessagePrompt === 'string' ? config.llmCommitMessagePrompt : '',
    llmProviderId: typeof config?.llmProviderId === 'string' ? config.llmProviderId : '',
    llmModel: typeof config?.llmModel === 'string' ? config.llmModel : '',
  }
  try {
    fs.mkdirSync(repoDir(root), { recursive: true })
    fs.writeFileSync(
      path.join(repoDir(root), CONFIG_FILE),
      JSON.stringify({ ...DEFAULT_REVIEW_CONFIG, ...normalized }, null, 2) + '\n',
      'utf-8',
    )
    return { success: true }
  } catch (e: any) {
    return { success: false, error: `写入 ${CONFIG_FILE} 失败: ${e?.message ?? String(e)}` }
  }
}

// 分支名只允许安全字符，避免注入与非法 ref
export function isValidBranchName(branch: string): boolean {
  const b = String(branch || '').trim()
  if (!b || b.startsWith('-') || b.startsWith('.') || b.endsWith('/') || b.endsWith('.')) return false
  if (b.includes('..') || b.includes('//')) return false
  return /^[A-Za-z0-9._/-]+$/.test(b)
}

// ---------- 首次同步门禁（桌面 + CLI 唯一的判定实现） ----------

// unmanaged = 没有 .ocean/.git；first = 选中分支的 tip == 初始化提交（可首次同步）；
// synced = tip != 初始化提交（已完成首次同步，不再重复提交）；error = 仓库不可用 / 校验失败
export type SyncGateState = 'unmanaged' | 'first' | 'synced' | 'error'

export interface SyncGate {
  state: SyncGateState
  // 设置里选中的分支（config.branch），不是碰巧 checkout 的 HEAD
  branch: string
  // 有效的初始化提交 hash（记录值，缺失时回退该分支根提交）
  initialCommit?: string
  // refs/heads/<branch> 的 tip；分支还没提交过时为 undefined
  tip?: string
  error?: string
}

// 分支 tip（明确按 refs/heads/<branch> 解析，不用 HEAD）
function branchTip(root: string, branch: string): { sha?: string; missing?: boolean; error?: string } {
  let res: child_process.SpawnSyncReturns<string>
  try {
    res = runGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`])
  } catch (e: any) {
    return { error: `git 调用失败: ${e?.message ?? String(e)}` }
  }
  if (res.error) return { error: String((res.error as any)?.message || res.error) }
  const out = String(res.stdout || '').trim()
  if (res.status === 0) {
    const sha = normalizeFullSha(out)
    if (sha) return { sha }
    return { error: out || `无法解析分支 ${branch} 的提交` }
  }
  // --verify --quiet 下引用不存在 = 退出码 1 且无输出（分支还没提交过）
  if (res.status === 1 && !out && !errText(res)) return { missing: true }
  return { error: errText(res) || `读取分支 ${branch} 失败` }
}

// 该分支的根提交（老项目 review-git.json 里没有 initialCommit 时兜底；只读，不写盘）
function branchRootCommit(root: string, branch: string): { sha?: string; error?: string } {
  let res: child_process.SpawnSyncReturns<string>
  try {
    res = runGit(root, ['rev-list', '--max-parents=0', `refs/heads/${branch}`])
  } catch (e: any) {
    return { error: `git 调用失败: ${e?.message ?? String(e)}` }
  }
  if (res.error) return { error: String((res.error as any)?.message || res.error) }
  if (res.status !== 0) return { error: errText(res) || `读取分支 ${branch} 的根提交失败` }
  const first = String(res.stdout || '').split('\n').map((line) => line.trim()).find(Boolean)
  const sha = normalizeFullSha(first)
  if (!sha) return { error: `无法解析分支 ${branch} 的根提交` }
  return { sha }
}

/**
 * 首次同步门禁：取设置中选中的分支 config.branch，判断 refs/heads/<branch> 的 tip
 * 是否等于初始化提交 hash：相等（或分支还没提交过）→ first；不等 → synced。
 * 未托管 → unmanaged；仓库不可用 / git 失败 / 根提交读不到 → error（带原文）。
 */
export function getSyncGate(root: string): SyncGate {
  const config = readReviewConfig(root)
  const branch = config.branch
  const detail = managedStateDetail(root)
  if (detail.state === 'none') return { state: 'unmanaged', branch }
  if (detail.state === 'error') return { state: 'error', branch, error: detail.error || '资产托管仓库不可用' }
  if (!isValidBranchName(branch)) return { state: 'error', branch, error: `非法的分支名: ${branch}` }

  const recorded = normalizeFullSha(config.initialCommit)
  const tipRes = branchTip(root, branch)
  if (tipRes.error) return { state: 'error', branch, error: tipRes.error }
  if (tipRes.missing || !tipRes.sha) {
    // 分支不存在（还没在该分支上提交过）：视为第一次
    return { state: 'first', branch, ...(recorded ? { initialCommit: recorded } : {}) }
  }
  const tip = tipRes.sha
  let initialCommit = recorded
  if (!initialCommit) {
    // 老项目兜底：没有记录时用该分支根提交判定（只读，不写盘）
    const rootRes = branchRootCommit(root, branch)
    if (rootRes.error || !rootRes.sha) {
      return { state: 'error', branch, tip, error: rootRes.error || `无法读取分支 ${branch} 的根提交` }
    }
    initialCommit = rootRes.sha
  }
  return {
    state: tip === initialCommit ? 'first' : 'synced',
    branch,
    initialCommit,
    tip,
  }
}

export function gitStatus(root: string): {
  managed: boolean
  branch: string | null
  hasCommits: boolean
  uncommitted: number
  // 仓库存在但 git 不可用/损坏时的错误（此时 managed=false 但不能当「未托管」处理）
  error?: string
  // 首次同步门禁（选中分支 config.branch 的判定）
  syncState: SyncGateState
  syncBranch: string
  syncError?: string
} {
  const detail = managedStateDetail(root)
  const gate = getSyncGate(root)
  const sync = {
    syncState: gate.state,
    syncBranch: gate.branch,
    ...(gate.state === 'error' ? { syncError: gate.error || '首次同步状态校验失败' } : {}),
  }
  if (detail.state === 'none') {
    return { managed: false, branch: null, hasCommits: false, uncommitted: 0, ...sync }
  }
  if (detail.state === 'error') {
    return { managed: false, branch: null, hasCommits: false, uncommitted: 0, error: detail.error, ...sync }
  }
  const porcelain = runGit(root, ['status', '--porcelain'])
  const uncommitted = porcelain.status === 0
    ? String(porcelain.stdout || '').split('\n').filter((l) => l.trim()).length
    : 0
  return {
    managed: true,
    branch: currentBranch(root),
    hasCommits: hasCommits(root),
    uncommitted,
    ...sync,
  }
}

// 资产目录内嵌套的 .git（历史遗留：.ocean/knowledges/.git，或 vendored 依赖自带的仓库）。
// 存在时 git 会把该目录记成 gitlink，基线里拿不到文件内容，后续通过审核也无法提交，
// 因此开启托管前必须让用户先处理掉。递归扫描六类目录（跳过 workflows/*/instance 与 node_modules）。
// 导出给 review-sync 复用：托管后再丢进来的嵌套 .git 同样不可同步。
export function findNestedRepos(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string, rel: string): void => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      // instance 是运行期目录（不入库），node_modules 是依赖目录（不应被当作嵌套仓库扫描）
      if (item.name === 'instance' || item.name === 'node_modules') continue
      if (!item.isDirectory()) continue
      const full = path.join(dir, item.name)
      const nextRel = `${rel}/${item.name}`
      if (fs.existsSync(path.join(full, '.git'))) {
        found.push(nextRel)
        continue
      }
      walk(full, nextRel)
    }
  }
  for (const kind of ASSET_KINDS) {
    const assetRoot = path.join(repoDir(root), kind)
    if (!fs.existsSync(assetRoot)) continue
    if (fs.existsSync(path.join(assetRoot, '.git'))) {
      found.push(kind)
      continue
    }
    walk(assetRoot, kind)
  }
  return found
}

// 旧知识库仓库位置：.ocean/knowledges/.git（D2 迁移时要下线）
export function hasLegacyKnowledgeRepo(root: string): boolean {
  return fs.existsSync(path.join(repoDir(root), 'knowledges', '.git'))
}

// 删除旧知识库仓库（只删 .git，知识文件原样保留），删完即可正常初始化托管
export function removeLegacyKnowledgeRepo(root: string): { success: boolean; error?: string } {
  const gitDir = path.join(repoDir(root), 'knowledges', '.git')
  try {
    if (fs.existsSync(gitDir)) fs.rmSync(gitDir, { recursive: true, force: true })
    return { success: true }
  } catch (e: any) {
    return { success: false, error: `删除 .ocean/knowledges/.git 失败: ${e?.message ?? String(e)}` }
  }
}

// 开启托管：git init（默认 ocean-assets）+ 白名单 .gitignore + 现有内容基线提交。
// 基线提交前按正文生成 reference；单项失败跳过并写入返回报告，不阻断 init。
export function initReviewGit(root: string): {
  success: boolean
  alreadyManaged?: boolean
  branch?: string
  hasCommits?: boolean
  initialCommit?: string
  referenceFiles?: string[]
  referenceSkipped?: { path: string; error: string }[]
  referenceIgnored?: IgnoredReferenceLink[]
  referenceUnresolved?: UnresolvedReferenceLink[]
  scanIgnored?: AssetScanIgnored[]
  // .ocean/.gitignore 的幂等校验结果（是否升级 / 是否用户自定义）
  gitignore?: EnsureGitignoreResult
  error?: string
} {
  const config = readReviewConfig(root)
  if (isManaged(root)) {
    const ensured = ensureBranch(root)
    if (!ensured.success) return { success: false, error: ensured.error }
    // 已托管仓库不再走 init，但白名单可能落后：这里补一次幂等升级（自定义规则不动）
    const gitignore = ensureGitignore(root)
    // 不覆盖已有的 initialCommit；旧项目缺失且有提交时顺手回填（取选中分支的根提交）
    let latest = readReviewConfig(root)
    if (!normalizeFullSha(latest.initialCommit) && hasCommits(root)) {
      const rootRes = branchRootCommit(root, latest.branch)
      if (rootRes.sha) {
        const written = writeReviewConfig(root, { ...latest, initialCommit: rootRes.sha })
        if (!written.success) return { success: false, error: written.error }
        latest = readReviewConfig(root)
      }
    }
    const initialCommit = normalizeFullSha(latest.initialCommit)
    return {
      success: true,
      alreadyManaged: true,
      branch: latest.branch,
      hasCommits: hasCommits(root),
      referenceFiles: [],
      referenceSkipped: [],
      referenceIgnored: [],
      referenceUnresolved: [],
      scanIgnored: [],
      gitignore,
      ...(initialCommit ? { initialCommit } : {}),
    }
  }
  // 有 .git 但 git 不可用/仓库损坏：不能当「未托管」重新 init，否则会盖掉已有基线
  const stateDetail = managedStateDetail(root)
  if (stateDetail.state === 'error') {
    return { success: false, error: `资产托管仓库不可用，无法初始化: ${stateDetail.error}` }
  }
  const nested = findNestedRepos(root)
  if (nested.length > 0) {
    return {
      success: false,
      error: `检测到资产目录内的旧 git 仓库: ${nested.map((n) => `.ocean/${n}/.git`).join(', ')}；请先删除这些 .git 再开启资产托管`,
    }
  }
  // 分支名在这里就拒绝（发到 git init -b 前）
  if (!isValidBranchName(config.branch)) {
    return { success: false, error: `非法的分支名: ${config.branch}` }
  }
  let gitignore: EnsureGitignoreResult
  try {
    fs.mkdirSync(repoDir(root), { recursive: true })
    // 与已托管路径共用同一套幂等逻辑：不存在则写、旧版升级、自定义不动
    gitignore = ensureGitignore(root)
    if (gitignore.error) return { success: false, error: gitignore.error }
    // 初始化时把配置（含旧 knowledge-git.json 的一次性迁移结果）落盘
    const written = writeReviewConfig(root, config)
    if (!written.success) return { success: false, error: written.error }
  } catch (e: any) {
    return { success: false, error: `写入 .gitignore 失败: ${e?.message ?? String(e)}` }
  }

  let init = runGit(root, ['init', '-b', config.branch])
  if (init.status !== 0) {
    // 老版本 git 不支持 init -b，回退后手动设置 HEAD
    init = runGit(root, ['init'])
    if (init.status === 0) runGit(root, ['symbolic-ref', 'HEAD', `refs/heads/${config.branch}`])
  }
  if (init.status !== 0) return { success: false, error: errText(init) || 'git init 失败' }

  // 基线提交之前生成引用：单项解析/写盘失败只记录并跳过，不阻断 init。
  const scan = scanAssets(root)
  const names = assetNameIndex(scan)
  const referenceFiles: string[] = []
  const referenceSkipped: { path: string; error: string }[] = scan.issues.map((issue) => ({ ...issue }))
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
    if (rewritten.content === asset.content) continue
    try {
      fs.writeFileSync(path.join(root, '.ocean', ...asset.path.split('/')), rewritten.content, 'utf-8')
      referenceFiles.push(asset.path)
    } catch (e: any) {
      referenceSkipped.push({ path: asset.path, error: e?.message ?? String(e) })
    }
  }
  referenceFiles.sort((a, b) => a.localeCompare(b))
  referenceSkipped.sort((a, b) => a.path.localeCompare(b.path) || a.error.localeCompare(b.error))

  const add = runGit(root, ['add', '-A'])
  if (add.status !== 0) return { success: false, error: errText(add) || 'git add 失败' }

  const staged = runGit(root, ['diff', '--cached', '--quiet'])
  if (staged.status !== 0) {
    // -c 是 git 全局选项，必须放在子命令之前，否则与 -m 冲突
    const commit = runGit(root, [...identityArgs(), 'commit', '-m', 'chore(review): 资产托管基线'])
    if (commit.status !== 0) return { success: false, error: errText(commit) || '基线提交失败' }
  }
  // 首次同步门禁的基准：把基线提交 hash 记进 review-git.json（initialCommit）
  let initialCommit = ''
  const head = runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  if (head.status === 0) initialCommit = normalizeFullSha(String(head.stdout || ''))
  if (initialCommit) {
    const persisted = readReviewConfig(root)
    const written = writeReviewConfig(root, { ...persisted, initialCommit })
    if (!written.success) return { success: false, error: written.error }
  }
  return {
    success: true,
    branch: config.branch,
    hasCommits: hasCommits(root),
    referenceFiles,
    referenceSkipped,
    referenceIgnored,
    referenceUnresolved,
    scanIgnored: scan.ignored,
    gitignore,
    ...(initialCommit ? { initialCommit } : {}),
  }
}

// 切换托管分支：不存在则 checkout -b（保留历史，不重建仓库），已存在则 checkout
export function setBranch(root: string, branch: string): { success: boolean; error?: string } {
  const target = String(branch || '').trim()
  if (!isValidBranchName(target)) return { success: false, error: `非法的分支名: ${branch}` }
  const blocked = managedBlockReason(root, '切换分支')
  if (blocked) return { success: false, error: blocked }
  const current = currentBranch(root)
  if (current !== target) {
    const res = branchExists(root, target)
      ? runGit(root, ['checkout', target])
      : runGit(root, ['checkout', '-b', target])
    if (res.status !== 0) return { success: false, error: errText(res) || `切换到 ${target} 失败` }
  }
  const config = readReviewConfig(root)
  const written = writeReviewConfig(root, { ...config, branch: target })
  if (!written.success) return { success: false, error: written.error }
  return { success: true }
}

// 保证 HEAD 落在配置的托管分支上（分支不存在则从当前 HEAD 切出，完整保留历史）
export function ensureBranch(root: string): { success: boolean; changed?: boolean; error?: string } {
  const blocked = managedBlockReason(root, '切换托管分支')
  if (blocked) return { success: false, error: blocked }
  const config = readReviewConfig(root)
  if (!isValidBranchName(config.branch)) return { success: false, error: `非法的分支名: ${config.branch}` }
  if (currentBranch(root) === config.branch) return { success: true, changed: false }
  const res = branchExists(root, config.branch)
    ? runGit(root, ['checkout', config.branch])
    : runGit(root, ['checkout', '-b', config.branch])
  if (res.status !== 0) return { success: false, error: errText(res) || `切换到 ${config.branch} 分支失败` }
  return { success: true, changed: true }
}

// 统一成仓库内相对路径（接受 .ocean/ 前缀与绝对路径）；越界返回 null
function toRepoRelPath(root: string, p: string): string | null {
  let rel = String(p ?? '')
  if (!rel) return null
  if (path.isAbsolute(rel)) {
    const abs = path.resolve(rel)
    // macOS tmpdir 存在 /var → /private/var 的符号链接差异，两种形态都认
    const bases = [path.resolve(repoDir(root)), realPath(repoDir(root))]
    const base = bases.find((b) => abs === b || abs.startsWith(b + path.sep))
    if (!base) return null
    rel = path.relative(base, abs)
  }
  rel = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  if (rel.startsWith('.ocean/')) rel = rel.slice('.ocean/'.length)
  return rel || null
}

// 只提交指定路径；无变更返回 noChanges（不制造空提交）
export function commitPaths(
  root: string,
  relPaths: string[],
  message: string,
): { success: boolean; hash?: string; error?: string; noChanges?: boolean } {
  const blocked = managedBlockReason(root, '提交')
  if (blocked) return { success: false, error: blocked }
  const paths = relPaths.map((p) => toRepoRelPath(root, p)).filter((p): p is string => !!p)
  if (paths.length === 0) return { success: false, error: '没有可提交的路径' }

  const add = runGit(root, ['add', '-A', '--', ...paths])
  if (add.status !== 0) return { success: false, error: errText(add) || 'git add 失败' }

  // 无变更判断与提交都限定到这些路径：一条通过只能有该资产的改动进提交
  const staged = runGit(root, ['diff', '--cached', '--quiet', '--', ...paths])
  if (staged.status === 0) return { success: true, noChanges: true }

  const commit = runGit(root, [...identityArgs(), 'commit', '-m', message, '--', ...paths])
  if (commit.status !== 0) return { success: false, error: errText(commit) || 'git commit 失败' }

  const hash = runGit(root, ['rev-parse', '--short', 'HEAD'])
  return {
    success: true,
    hash: hash.status === 0 ? String(hash.stdout || '').trim() : undefined,
  }
}

// ---------- 单个资产的变更历史 ----------

export interface AssetCommit {
  hash: string
  date: string
  message: string
}

export interface AssetCommitDiffFile {
  // 资产内相对路径（单文件资产即文件名；目录型资产如 scripts/x.mjs）
  path: string
  before: string
  after: string
}

// 资产在仓库内的 pathspec：单文件 <kind>/<name>.md，目录型 <kind>/<name>/
function assetPathspec(kind: AssetKind, norm: string): string {
  return isDirKind(kind) ? `${kind}/${norm}/` : `${kind}/${norm}.md`
}

// 仓库路径 → 资产内相对路径
function toAssetRelative(kind: AssetKind, norm: string, repoPath: string): string {
  const prefix = isDirKind(kind) ? `${kind}/${norm}/` : `${kind}/`
  return repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : repoPath
}

// 该资产在托管分支上的提交历史（按时间倒序）
export function assetHistory(root: string, kind: AssetKind, name: string, limit: number = 50): AssetCommit[] {
  if (!isManaged(root)) return []
  if (!(ASSET_KINDS as readonly string[]).includes(kind)) return []
  const norm = normalizeAssetName(name)
  if (!norm) return []
  const pathspec = assetPathspec(kind, norm)
  const args = [
    '-c', 'core.quotepath=false',
    'log',
    '--follow',
    '--name-status',
    `-n${Math.max(1, limit)}`,
    '--format=%x1e%H%x09%cI%x09%s',
    '--',
    pathspec,
  ]
  // --follow 只能跟单个 pathspec；某些 git 版本对目录 pathspec 会报错，失败时退回不带 --follow
  let res = runGit(root, args)
  if (res.status !== 0) {
    res = runGit(root, args.filter((a) => a !== '--follow'))
  }
  if (res.status !== 0) return []

  const out: AssetCommit[] = []
  for (const block of String(res.stdout || '').split('\x1e')) {
    const lines = block.split('\n').filter((l) => l.trim())
    if (lines.length === 0) continue
    const [hash, date, ...subjectParts] = lines[0].split('\t')
    if (!hash) continue
    // 只保留确实触及该资产路径的提交（目录型资产一次提交多文件只算一条）
    const touches = lines.slice(1).some((line) => {
      const cols = line.split('\t')
      const p = cols[cols.length - 1] || ''
      return isDirKind(kind) ? p.startsWith(`${kind}/${norm}/`) || p === `${kind}/${norm}` : p === `${kind}/${norm}.md`
    })
    if (!touches) continue
    out.push({ hash, date, message: subjectParts.join('\t') })
  }
  return out
}

// 该资产在某次提交里的逐文件变更（before/after 全文，交给 diff 组件）
export function assetCommitDiff(
  root: string,
  kind: AssetKind,
  name: string,
  hash: string,
): { success: boolean; error?: string; files?: AssetCommitDiffFile[] } {
  if (!isManaged(root)) return { success: false, error: '尚未开启资产托管' }
  const norm = normalizeAssetName(name)
  if (!norm) return { success: false, error: `非法资产名: ${name}` }
  const rev = String(hash || '').trim()
  if (!/^[0-9a-f]{4,40}$/i.test(rev)) return { success: false, error: `非法的提交 hash: ${hash}` }

  const pathspec = assetPathspec(kind, norm)
  const listed = runGit(root, ['-c', 'core.quotepath=false', 'show', '--name-status', '--format=', rev, '--', pathspec])
  if (listed.status !== 0) return { success: false, error: errText(listed) || '读取提交失败' }

  const files: AssetCommitDiffFile[] = []
  for (const line of String(listed.stdout || '').split('\n')) {
    const cols = line.split('\t').map((c) => c.trim()).filter(Boolean)
    if (cols.length < 2) continue
    const repoPath = cols[cols.length - 1]
    const before = runGit(root, ['show', `${rev}^:${repoPath}`])
    const after = runGit(root, ['show', `${rev}:${repoPath}`])
    files.push({
      path: toAssetRelative(kind, norm, repoPath),
      before: before.status === 0 ? String(before.stdout || '') : '',
      after: after.status === 0 ? String(after.stdout || '') : '',
    })
  }
  return { success: true, files }
}
