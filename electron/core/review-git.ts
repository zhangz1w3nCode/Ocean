import * as fs from 'node:fs'
import * as path from 'node:path'
import * as child_process from 'node:child_process'
import { ASSET_KINDS, type AssetKind, isDirKind, normalizeAssetName } from './review-paths'

// 托管仓库根 = <project>/.ocean，默认托管分支
export const DEFAULT_BRANCH = 'ocean-assets'

// 白名单：* 先全忽略，!*/ 放开目录遍历，再放行六类；instance 在放行之后再次忽略。
// tasks/、codebases/、reviewQueue/、setting/、template/、agent-review-sessions/、*.json 全部落在 * 之下。
export const GITIGNORE_CONTENT = `*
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
`

export interface ReviewGitConfig {
  branch: string
  llmCommitMessageEnabled: boolean
  llmCommitMessagePrompt: string
  llmProviderId: string
  llmModel: string
}

const DEFAULT_REVIEW_CONFIG: ReviewGitConfig = {
  branch: DEFAULT_BRANCH,
  llmCommitMessageEnabled: false,
  llmCommitMessagePrompt: '',
  llmProviderId: '',
  llmModel: '',
}

const CONFIG_FILE = 'review-git.json'
const LEGACY_KNOWLEDGE_CONFIG_FILE = 'knowledge-git.json'

function repoDir(root: string): string {
  return path.join(root, '.ocean')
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

// 仓库自己是否为 git 根（而不是父仓库的子目录）
export function isManaged(root: string): boolean {
  try {
    if (!fs.existsSync(path.join(repoDir(root), '.git'))) return false
    const res = runGit(root, ['rev-parse', '--show-toplevel'])
    if (res.status !== 0 || typeof res.stdout !== 'string') return false
    return realPath(res.stdout.trim()) === realPath(repoDir(root))
  } catch {
    return false
  }
}

// 提交身份：优先用 git 全局配置，缺失时回退内置身份（与知识库旧实现一致）
function identityArgs(): string[] {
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
      return { ...DEFAULT_REVIEW_CONFIG, ...raw, branch: String(raw.branch || DEFAULT_BRANCH) }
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

export function writeReviewConfig(root: string, config: ReviewGitConfig): boolean {
  try {
    fs.mkdirSync(repoDir(root), { recursive: true })
    fs.writeFileSync(
      path.join(repoDir(root), CONFIG_FILE),
      JSON.stringify({ ...DEFAULT_REVIEW_CONFIG, ...config }, null, 2) + '\n',
      'utf-8',
    )
    return true
  } catch {
    return false
  }
}

// 分支名只允许安全字符，避免注入与非法 ref
export function isValidBranchName(branch: string): boolean {
  const b = String(branch || '').trim()
  if (!b || b.startsWith('-') || b.startsWith('.') || b.endsWith('/') || b.endsWith('.')) return false
  if (b.includes('..') || b.includes('//')) return false
  return /^[A-Za-z0-9._/-]+$/.test(b)
}

export function gitStatus(root: string): {
  managed: boolean
  branch: string | null
  hasCommits: boolean
  uncommitted: number
} {
  if (!isManaged(root)) return { managed: false, branch: null, hasCommits: false, uncommitted: 0 }
  const porcelain = runGit(root, ['status', '--porcelain'])
  const uncommitted = porcelain.status === 0
    ? String(porcelain.stdout || '').split('\n').filter((l) => l.trim()).length
    : 0
  return {
    managed: true,
    branch: currentBranch(root),
    hasCommits: hasCommits(root),
    uncommitted,
  }
}

// 资产目录内嵌套的 .git（历史遗留：.ocean/knowledges/.git）。存在时 git 会把该目录记成 gitlink，
// 基线里拿不到文件内容，后续通过审核也无法提交，因此开启托管前必须让用户先处理掉。
function findNestedRepos(root: string): string[] {
  const found: string[] = []
  for (const kind of ASSET_KINDS) {
    const assetRoot = path.join(repoDir(root), kind)
    if (!fs.existsSync(assetRoot)) continue
    if (fs.existsSync(path.join(assetRoot, '.git'))) {
      found.push(kind)
      continue
    }
    // 目录型资产：<kind>/<name>/.git
    for (const item of fs.readdirSync(assetRoot, { withFileTypes: true })) {
      if (item.isDirectory() && fs.existsSync(path.join(assetRoot, item.name, '.git'))) {
        found.push(`${kind}/${item.name}`)
      }
    }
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

// 开启托管：git init（默认 ocean-assets）+ 白名单 .gitignore + 现有内容基线提交
export function initReviewGit(root: string): {
  success: boolean
  alreadyManaged?: boolean
  branch?: string
  hasCommits?: boolean
  error?: string
} {
  const config = readReviewConfig(root)
  if (isManaged(root)) {
    const ensured = ensureBranch(root)
    if (!ensured.success) return { success: false, error: ensured.error }
    return {
      success: true,
      alreadyManaged: true,
      branch: config.branch,
      hasCommits: hasCommits(root),
    }
  }
  const nested = findNestedRepos(root)
  if (nested.length > 0) {
    return {
      success: false,
      error: `检测到资产目录内的旧 git 仓库: ${nested.map((n) => `.ocean/${n}/.git`).join(', ')}；请先删除这些 .git 再开启资产托管`,
    }
  }
  try {
    fs.mkdirSync(repoDir(root), { recursive: true })
    fs.writeFileSync(path.join(repoDir(root), '.gitignore'), GITIGNORE_CONTENT, 'utf-8')
    // 初始化时把配置（含旧 knowledge-git.json 的一次性迁移结果）落盘
    writeReviewConfig(root, config)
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

  const add = runGit(root, ['add', '-A'])
  if (add.status !== 0) return { success: false, error: errText(add) || 'git add 失败' }

  const staged = runGit(root, ['diff', '--cached', '--quiet'])
  if (staged.status !== 0) {
    // -c 是 git 全局选项，必须放在子命令之前，否则与 -m 冲突
    const commit = runGit(root, [...identityArgs(), 'commit', '-m', 'chore(review): 资产托管基线'])
    if (commit.status !== 0) return { success: false, error: errText(commit) || '基线提交失败' }
  }
  return { success: true, branch: config.branch, hasCommits: hasCommits(root) }
}

// 切换托管分支：不存在则 checkout -b（保留历史，不重建仓库），已存在则 checkout
export function setBranch(root: string, branch: string): { success: boolean; error?: string } {
  const target = String(branch || '').trim()
  if (!isValidBranchName(target)) return { success: false, error: `非法的分支名: ${branch}` }
  if (!isManaged(root)) return { success: false, error: '尚未开启资产托管' }
  const current = currentBranch(root)
  if (current !== target) {
    const res = branchExists(root, target)
      ? runGit(root, ['checkout', target])
      : runGit(root, ['checkout', '-b', target])
    if (res.status !== 0) return { success: false, error: errText(res) || `切换到 ${target} 失败` }
  }
  const config = readReviewConfig(root)
  writeReviewConfig(root, { ...config, branch: target })
  return { success: true }
}

// 保证 HEAD 落在配置的托管分支上（分支不存在则从当前 HEAD 切出，完整保留历史）
export function ensureBranch(root: string): { success: boolean; changed?: boolean; error?: string } {
  if (!isManaged(root)) return { success: false, error: '尚未开启资产托管' }
  const config = readReviewConfig(root)
  if (currentBranch(root) === config.branch) return { success: true, changed: false }
  const res = branchExists(root, config.branch)
    ? runGit(root, ['checkout', config.branch])
    : runGit(root, ['checkout', '-b', config.branch])
  if (res.status !== 0) return { success: false, error: errText(res) || `切换到 ${config.branch} 分支失败` }
  return { success: true, changed: true }
}

// 白名单内的资产目录（只对齐这些路径，reviewQueue 等运行期目录不能被 reset/clean 波及）
function assetPathspecs(root: string): string[] {
  return ASSET_KINDS.filter((kind) => fs.existsSync(path.join(repoDir(root), kind)))
}

// 工作区对齐托管分支 HEAD：恢复被改动的受跟踪文件、清理资产目录内未跟踪文件
export function alignToBranchHead(root: string): { success: boolean; error?: string } {
  if (!isManaged(root)) return { success: true }
  const ensured = ensureBranch(root)
  if (!ensured.success) return { success: false, error: ensured.error }
  if (!hasCommits(root)) {
    return { success: false, error: '托管分支还没有基线提交，请重新执行托管初始化' }
  }

  const paths = assetPathspecs(root)
  if (paths.length === 0) return { success: true }

  // checkout 的 pathspec 必须至少匹配一个跟踪文件：空目录/未跟踪目录会让 git 直接报错
  const trackedPaths = paths.filter((p) => {
    const res = runGit(root, ['ls-files', '-z', '--', p])
    return res.status === 0 && String(res.stdout || '').length > 0
  })
  if (trackedPaths.length > 0) {
    // 必须显式以 HEAD 为源：git checkout -- <path> 是从索引恢复，提交失败留下的 staged 改动清不掉
    const restore = runGit(root, ['checkout', 'HEAD', '--', ...trackedPaths])
    if (restore.status !== 0) return { success: false, error: errText(restore) || '还原资产目录失败' }
  }

  const clean = runGit(root, ['clean', '-fd', '--', ...paths])
  if (clean.status !== 0) return { success: false, error: errText(clean) || '清理资产目录失败' }

  const dirty = runGit(root, ['status', '--porcelain', '--', ...paths])
  if (dirty.status !== 0) return { success: false, error: errText(dirty) || '检查工作区失败' }
  if (String(dirty.stdout || '').trim()) {
    return { success: false, error: '资产目录存在无法自动对齐的改动，请先手动处理' }
  }
  return { success: true }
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
  if (!isManaged(root)) return { success: false, error: '尚未开启资产托管' }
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
