import * as fs from 'node:fs'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { unzipSync } from 'fflate'
import {
  ASSET_INDEX_SCHEMA_VERSION,
  buildAssetIndex,
  readAssetIndexFileState,
  updateAssetIndexSourceMetadata,
  type AssetIndexBuildProgress,
  type AssetIndexBuildResult,
  type AssetIndexSourceMetadata,
  type AssetIndexSourceMode,
} from './asset-index'

const FULL_SHA_RE = /^[0-9a-f]{40}$/i
const GIT_TIMEOUT_MS = 60_000
const STATUS_TIMEOUT_MS = 3_000

export interface AssetIndexGitSource extends AssetIndexSourceMetadata {
  // remote-ref 成功；local-head 表示 fetch/远端解析失败；worktree 表示仓库不可用。
  mode: AssetIndexSourceMode
  // 仅供日志/测试观察，不写入索引；文案由 source_mode 决定。
  fetchError?: string
}

export interface AssetIndexSourceBuildOptions {
  root: string
  dbPath: string
  onProgress?: (progress: AssetIndexBuildProgress) => void
  progressInterval?: number
}

export interface AssetIndexSourceBuildResult extends AssetIndexBuildResult {
  source: AssetIndexGitSource
  skipped: boolean
  // fetch/远端解析失败且旧索引优于本次回落源：调用方应把它当同步失败，保留旧库。
  fetchFailed: boolean
}

export interface AssetIndexWorktreeState {
  repositoryAvailable: boolean
  branch: string | null
  commit: string | null
  dirtyCount: number
  error: string | null
}

interface GitResult {
  ok: boolean
  stdout: string
  stderr: string
}

const runGit = (
  repo: string,
  args: string[],
  timeout = GIT_TIMEOUT_MS,
): GitResult => {
  try {
    const stdout = execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
      maxBuffer: 16 * 1024 * 1024,
    })
    return { ok: true, stdout: String(stdout), stderr: '' }
  } catch (error: any) {
    return {
      ok: false,
      stdout: error?.stdout ? String(error.stdout) : '',
      stderr: error?.stderr ? String(error.stderr) : error?.message ? String(error.message) : String(error),
    }
  }
}

const cleanLine = (value: string): string => value.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''
const gitError = (result: GitResult): string => cleanLine(result.stderr) || cleanLine(result.stdout) || 'git command failed'
const realPath = (value: string): string => {
  try {
    return fs.realpathSync(value)
  } catch {
    return path.resolve(value)
  }
}

const isValidBranchName = (branch: string): boolean => {
  if (!branch || branch.startsWith('-') || branch.startsWith('.') || branch.endsWith('/') || branch.endsWith('.')) return false
  if (branch.includes('..') || branch.includes('//')) return false
  return /^[A-Za-z0-9._/-]+$/.test(branch)
}

const repoIsUsable = (oceanDir: string): boolean => {
  if (!fs.existsSync(oceanDir)) return false
  const top = runGit(oceanDir, ['rev-parse', '--show-toplevel'], STATUS_TIMEOUT_MS)
  return top.ok && realPath(cleanLine(top.stdout)) === realPath(oceanDir)
}

const currentBranch = (oceanDir: string): string | null => {
  const result = runGit(oceanDir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], STATUS_TIMEOUT_MS)
  const branch = cleanLine(result.stdout)
  return result.ok && branch ? branch : null
}

const currentCommit = (oceanDir: string): string | null => {
  const result = runGit(oceanDir, ['rev-parse', '--verify', 'HEAD^{commit}'], STATUS_TIMEOUT_MS)
  const sha = cleanLine(result.stdout).toLowerCase()
  return result.ok && FULL_SHA_RE.test(sha) ? sha : null
}

const parseRemoteRef = (value: string): { remote: string; branch: string } | null => {
  const ref = value.trim()
  const slash = ref.indexOf('/')
  if (slash <= 0 || slash === ref.length - 1) return null
  const remote = ref.slice(0, slash)
  const branch = ref.slice(slash + 1)
  if (!isValidBranchName(branch)) return null
  return { remote, branch }
}

const trackingTarget = (oceanDir: string): { remote: string; branch: string } | null => {
  const upstream = runGit(
    oceanDir,
    ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
    STATUS_TIMEOUT_MS,
  )
  if (upstream.ok) {
    const parsed = parseRemoteRef(upstream.stdout)
    if (parsed) return parsed
  }

  const originHead = runGit(
    oceanDir,
    ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
    STATUS_TIMEOUT_MS,
  )
  if (originHead.ok) {
    const parsed = parseRemoteRef(originHead.stdout)
    if (parsed) return parsed
  }
  return null
}

/** 只读检查 .ocean 仓库状态；供设置页展示 dirty 数量，不触发 fetch。 */
export function readAssetIndexWorktreeState(projectRoot: string): AssetIndexWorktreeState {
  const oceanDir = path.join(projectRoot, '.ocean')
  if (!repoIsUsable(oceanDir)) {
    return {
      repositoryAvailable: false,
      branch: null,
      commit: null,
      dirtyCount: 0,
      error: 'asset repository unavailable',
    }
  }
  const branch = currentBranch(oceanDir)
  const commit = currentCommit(oceanDir)
  const status = runGit(oceanDir, ['status', '--porcelain', '--untracked-files=all'], STATUS_TIMEOUT_MS)
  const dirtyCount = status.ok
    ? status.stdout.split(/\r?\n/).filter((line) => line.trim().length > 0).length
    : 0
  return {
    repositoryAvailable: true,
    branch,
    commit,
    dirtyCount,
    error: status.ok ? null : gitError(status),
  }
}

const extractArchive = (zip: Uint8Array, oceanDir: string): void => {
  const files = unzipSync(zip)
  const base = realPath(oceanDir)
  for (const [entryName, data] of Object.entries(files)) {
    const normalized = path.posix.normalize(entryName.replace(/\\/g, '/'))
    if (entryName.endsWith('/')) continue
    if (normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
      throw new Error(`unsafe git archive path: ${entryName}`)
    }
    const target = path.resolve(base, ...normalized.split('/'))
    if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
      throw new Error(`git archive path escaped snapshot: ${entryName}`)
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, data)
  }
}

const worktreeSource = (
  projectRoot: string,
  fetchError?: string,
): AssetIndexGitSource => {
  const state = readAssetIndexWorktreeState(projectRoot)
  return {
    mode: 'worktree',
    commit: state.commit,
    branch: state.branch,
    fetchedAt: null,
    ...(fetchError ? { fetchError } : {}),
  }
}

const resolveSource = (projectRoot: string): AssetIndexGitSource => {
  const oceanDir = path.join(projectRoot, '.ocean')
  if (!repoIsUsable(oceanDir)) return worktreeSource(projectRoot)

  const localHead = currentCommit(oceanDir)
  const localBranch = currentBranch(oceanDir)
  const remotes = runGit(oceanDir, ['remote'], STATUS_TIMEOUT_MS)
  const hasRemote = remotes.ok && remotes.stdout.split(/\r?\n/).some((remote) => remote.trim())
  if (!hasRemote) {
    return localHead
      ? { mode: 'local-head', commit: localHead, branch: localBranch, fetchedAt: null }
      : worktreeSource(projectRoot, 'local HEAD unavailable')
  }

  const target = trackingTarget(oceanDir)
  if (!target) {
    return localHead
      ? { mode: 'local-head', commit: localHead, branch: localBranch, fetchedAt: null, fetchError: 'no upstream or origin/HEAD' }
      : worktreeSource(projectRoot, 'no upstream or origin/HEAD')
  }

  const fetched = runGit(oceanDir, ['fetch', '--prune', target.remote, target.branch])
  if (!fetched.ok) {
    return localHead
      ? {
          mode: 'local-head',
          commit: localHead,
          branch: localBranch,
          fetchedAt: null,
          fetchError: gitError(fetched),
        }
      : worktreeSource(projectRoot, gitError(fetched))
  }

  const remoteCommit = runGit(oceanDir, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], STATUS_TIMEOUT_MS)
  const commit = cleanLine(remoteCommit.stdout).toLowerCase()
  if (!remoteCommit.ok || !FULL_SHA_RE.test(commit)) {
    return localHead
      ? {
          mode: 'local-head',
          commit: localHead,
          branch: localBranch,
          fetchedAt: null,
          fetchError: 'fetched commit could not be resolved',
        }
      : worktreeSource(projectRoot, 'fetched commit could not be resolved')
  }

  return {
    mode: 'remote-ref',
    commit,
    branch: target.branch,
    fetchedAt: new Date().toISOString(),
  }
}

const buildFromSnapshot = (
  projectRoot: string,
  dbPath: string,
  source: AssetIndexGitSource,
  options: AssetIndexSourceBuildOptions,
): AssetIndexBuildResult => {
  const oceanDir = path.join(projectRoot, '.ocean')
  const indexDir = path.dirname(dbPath)
  fs.mkdirSync(indexDir, { recursive: true })
  const snapshotRoot = fs.mkdtempSync(path.join(indexDir, 'snapshot-'))
  const snapshotOcean = path.join(snapshotRoot, '.ocean')
  const zipPath = path.join(snapshotRoot, 'source.zip')
  fs.mkdirSync(snapshotOcean, { recursive: true })
  try {
    const archived = runGit(oceanDir, ['archive', '--format=zip', `--output=${zipPath}`, source.commit!])
    if (!archived.ok) throw new Error(`git archive failed: ${gitError(archived)}`)
    extractArchive(fs.readFileSync(zipPath), snapshotOcean)
    return buildAssetIndex({
      root: snapshotRoot,
      dbPath,
      source,
      onProgress: options.onProgress,
      progressInterval: options.progressInterval,
    })
  } finally {
    try {
      fs.rmSync(snapshotRoot, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      // 清理失败不能掩盖构建结果
    }
  }
}

/**
 * Git 数据源构建入口：fetch 目标分支 → 解析 commit → 同 commit 幂等跳过
 * → git archive 到 userData 缓存快照 → scanAssets/建库/原子替换。
 */
export function buildAssetIndexFromSource(
  options: AssetIndexSourceBuildOptions,
): AssetIndexSourceBuildResult {
  const startedAt = Date.now()
  const source = resolveSource(options.root)
  const current = readAssetIndexFileState(options.dbPath)

  if (
    current &&
    current.schemaVersion === ASSET_INDEX_SCHEMA_VERSION &&
    current.sourceMode === 'remote-ref' &&
    source.mode !== 'remote-ref' &&
    source.fetchError
  ) {
    return {
      dbPath: options.dbPath,
      assetCount: current.assetCount,
      edgeCount: current.edgeCount,
      dbSizeBytes: current.sizeBytes,
      durationMs: Date.now() - startedAt,
      source,
      skipped: true,
      fetchFailed: true,
    }
  }

  if (
    current &&
    current.schemaVersion === ASSET_INDEX_SCHEMA_VERSION &&
    current.sourceMode &&
    current.sourceMode !== 'worktree' &&
    source.mode !== 'worktree' &&
    source.commit &&
    current.sourceCommit === source.commit
  ) {
    // 同一提交不重建；但远端 fetch 失败导致模式变化时必须落盘，界面才能显示回落。
    if (current.sourceMode !== source.mode || current.sourceBranch !== source.branch) {
      updateAssetIndexSourceMetadata(options.dbPath, source)
    }
    return {
      dbPath: options.dbPath,
      assetCount: current.assetCount,
      edgeCount: current.edgeCount,
      dbSizeBytes: current.sizeBytes,
      durationMs: Date.now() - startedAt,
      source,
      skipped: true,
      fetchFailed: false,
    }
  }

  const result = source.mode === 'worktree'
    ? buildAssetIndex({
        root: options.root,
        dbPath: options.dbPath,
        source,
        onProgress: options.onProgress,
        progressInterval: options.progressInterval,
      })
    : buildFromSnapshot(options.root, options.dbPath, source, options)

  return { ...result, source, skipped: false, fetchFailed: false }
}
