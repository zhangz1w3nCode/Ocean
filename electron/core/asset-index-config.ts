import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { AssetIndexSourceMode } from './asset-index'

/**
 * 当前项目的索引同步配置（机器可读、跨桌面端/CLI 共用）。
 *
 * 唯一事实来源：<project>/.ocean/setting/index.json
 * 本模块负责默认值、一次性的 general.json 迁移、跨进程读改写和原子写。
 */

export const ASSET_INDEX_CONFIG_RELATIVE_PATH = path.join('.ocean', 'setting', 'index.json')
export const ASSET_INDEX_DEFAULT_INTERVAL_MINUTES = 15
export const ASSET_INDEX_MIN_INTERVAL_MINUTES = 1
export const ASSET_INDEX_MAX_INTERVAL_MINUTES = 7 * 24 * 60

export interface AssetIndexAutoSyncConfig {
  enabled: boolean
  intervalMinutes: number
}

export interface AssetIndexLastSync {
  branch: string | null
  commit: string | null
  syncedAt: string | null
  mode: AssetIndexSourceMode | null
}

export interface AssetIndexConfig {
  enabled: boolean
  autoSync: AssetIndexAutoSyncConfig
  lastSync: AssetIndexLastSync
}

export interface AssetIndexConfigPatch {
  enabled?: boolean
  autoSync?: Partial<AssetIndexAutoSyncConfig>
  lastSync?: Partial<AssetIndexLastSync>
}

export class AssetIndexConfigError extends Error {
  code = 'invalid-index-config'

  constructor(message: string) {
    super(message)
    this.name = 'AssetIndexConfigError'
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export const defaultAssetIndexConfig = (): AssetIndexConfig => ({
  enabled: false,
  autoSync: {
    enabled: false,
    intervalMinutes: ASSET_INDEX_DEFAULT_INTERVAL_MINUTES,
  },
  lastSync: {
    branch: null,
    commit: null,
    syncedAt: null,
    mode: null,
  },
})

export const normalizeAutoSyncInterval = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ASSET_INDEX_DEFAULT_INTERVAL_MINUTES
  const minutes = Math.floor(value)
  if (minutes < ASSET_INDEX_MIN_INTERVAL_MINUTES || minutes > ASSET_INDEX_MAX_INTERVAL_MINUTES) {
    return ASSET_INDEX_DEFAULT_INTERVAL_MINUTES
  }
  return minutes
}

const normalizeSourceMode = (value: unknown): AssetIndexSourceMode | null =>
  value === 'remote-ref' || value === 'local-head' || value === 'worktree' ? value : null

const normalizeIso = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value.trim()) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

const normalizeCommit = (value: unknown): string | null =>
  typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : null

/** 宽容解析：缺失/畸形已知字段回落默认值；未知字段不进入返回的配置对象。 */
export function parseAssetIndexConfig(raw: unknown): AssetIndexConfig {
  const defaults = defaultAssetIndexConfig()
  if (!isRecord(raw)) return defaults
  const autoSync = isRecord(raw.autoSync) ? raw.autoSync : {}
  const lastSync = isRecord(raw.lastSync) ? raw.lastSync : {}
  return {
    enabled: raw.enabled === true,
    autoSync: {
      enabled: autoSync.enabled === true,
      intervalMinutes: normalizeAutoSyncInterval(autoSync.intervalMinutes),
    },
    lastSync: {
      branch: typeof lastSync.branch === 'string' && lastSync.branch.trim() ? lastSync.branch : null,
      commit: normalizeCommit(lastSync.commit),
      syncedAt: normalizeIso(lastSync.syncedAt),
      mode: normalizeSourceMode(lastSync.mode),
    },
  }
}

/**
 * 生成“六项信息齐全”的规范对象，同时保留原文件中的未知顶层/嵌套字段。
 * 已知字段始终覆盖为规范化值，避免写入非法 commit/时间后两边读到不同语义。
 */
export function mergeAssetIndexConfig(
  raw: unknown,
  patch: AssetIndexConfigPatch = {},
): Record<string, unknown> {
  const base = isRecord(raw) ? clone(raw) : {}
  const normalized = parseAssetIndexConfig(base)
  const autoBase = isRecord(base.autoSync) ? base.autoSync : {}
  const lastBase = isRecord(base.lastSync) ? base.lastSync : {}
  const nextAuto: AssetIndexAutoSyncConfig = {
    ...normalized.autoSync,
    ...(patch.autoSync ?? {}),
  }
  const nextLast: AssetIndexLastSync = {
    ...normalized.lastSync,
    ...(patch.lastSync ?? {}),
  }
  return {
    ...base,
    enabled: patch.enabled ?? normalized.enabled,
    autoSync: {
      ...autoBase,
      enabled: nextAuto.enabled === true,
      intervalMinutes: normalizeAutoSyncInterval(nextAuto.intervalMinutes),
    },
    lastSync: {
      ...lastBase,
      branch: typeof nextLast.branch === 'string' && nextLast.branch.trim() ? nextLast.branch : null,
      commit: normalizeCommit(nextLast.commit),
      syncedAt: normalizeIso(nextLast.syncedAt),
      mode: normalizeSourceMode(nextLast.mode),
    },
  }
}

export const assetIndexConfigPath = (projectRoot: string): string =>
  path.join(projectRoot, ASSET_INDEX_CONFIG_RELATIVE_PATH)

export const generalSettingsPath = (projectRoot: string): string =>
  path.join(projectRoot, '.ocean', 'setting', 'general.json')

const readJsonObject = (filePath: string): Record<string, unknown> | null => {
  if (!fs.existsSync(filePath)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
  } catch (error: any) {
    throw new AssetIndexConfigError(`无法解析 ${filePath}: ${error?.message ?? String(error)}`)
  }
  if (!isRecord(parsed)) throw new AssetIndexConfigError(`${filePath} 的根节点必须是 JSON 对象`)
  return parsed
}

const sleepSync = (ms: number): void => {
  const buffer = new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(buffer), 0, 0, ms)
}

const lockOwnerIsGone = (ownerPid: number): boolean => {
  if (!Number.isInteger(ownerPid) || ownerPid <= 0 || ownerPid === process.pid) return false
  try {
    process.kill(ownerPid, 0)
    return false
  } catch (error: any) {
    return error?.code === 'ESRCH'
  }
}

/**
 * 跨进程互斥：O_EXCL 创建锁文件。锁内只做很短的 JSON 读改写。
 * 崩溃遗留锁在 staleMs 后清理；活进程持锁时耐心等待，超时明确报错而不是覆盖。
 */
export function withFileLock<T>(
  lockPath: string,
  fn: () => T,
  options: { timeoutMs?: number; staleMs?: number } = {},
): T {
  const timeoutMs = options.timeoutMs ?? 5_000
  const staleMs = options.staleMs ?? 30_000
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const startedAt = Date.now()
  let fd: number | null = null
  while (fd === null) {
    let candidate: number | null = null
    try {
      candidate = fs.openSync(lockPath, 'wx', 0o600)
      fs.writeFileSync(candidate, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }))
      fs.fsyncSync(candidate)
      fd = candidate
    } catch (error: any) {
      if (candidate !== null) {
        try { fs.closeSync(candidate) } catch {}
        try { fs.unlinkSync(lockPath) } catch {}
      }
      if (error?.code !== 'EEXIST') throw error
      let stale = false
      try {
        const stat = fs.statSync(lockPath)
        if (Date.now() - stat.mtimeMs > staleMs) {
          let ownerPid = 0
          try {
            const owner = JSON.parse(fs.readFileSync(lockPath, 'utf-8'))
            ownerPid = Number(owner?.pid ?? 0)
          } catch {
            // 锁文件内容不完整时只按时间判断
          }
          stale = lockOwnerIsGone(ownerPid) || Date.now() - stat.mtimeMs > staleMs * 2
        }
      } catch {
        // 另一进程刚释放锁：直接重试
      }
      if (stale) {
        try { fs.unlinkSync(lockPath) } catch {}
        continue
      }
      if (Date.now() - startedAt >= timeoutMs) {
        throw new Error(`等待文件锁超时: ${lockPath}`)
      }
      sleepSync(20)
    }
  }

  try {
    return fn()
  } finally {
    try { fs.closeSync(fd) } catch {}
    try { fs.unlinkSync(lockPath) } catch {}
  }
}

/** 临时文件 + fsync + rename。rename 前不会触碰正式文件，读者只会看到完整 JSON。 */
export function atomicWriteJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  let fd: number | null = null
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600)
    fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, 'utf-8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tempPath, filePath)
    try {
      const dirFd = fs.openSync(path.dirname(filePath), 'r')
      try { fs.fsyncSync(dirFd) } catch {}
      fs.closeSync(dirFd)
    } catch {
      // 目录 fsync 在部分文件系统不可用；rename 本身已保证名称原子切换
    }
  } catch (error) {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch {}
    }
    try { fs.unlinkSync(tempPath) } catch {}
    throw error
  }
}

const removeLegacyAssetIndexEnabled = (
  general: Record<string, unknown>,
): Record<string, unknown> => {
  if (!isRecord(general.assetIndex)) return general
  const next = { ...general }
  const assetIndex = { ...general.assetIndex }
  delete assetIndex.enabled
  if (Object.keys(assetIndex).length > 0) next.assetIndex = assetIndex
  else delete next.assetIndex
  return next
}

const readOrMigrateUnlocked = (projectRoot: string): { config: AssetIndexConfig; created: boolean } => {
  const configPath = assetIndexConfigPath(projectRoot)
  const current = readJsonObject(configPath)
  if (current) return { config: parseAssetIndexConfig(current), created: false }

  const generalPath = generalSettingsPath(projectRoot)
  const general = readJsonObject(generalPath)
  const enabled = isRecord(general?.assetIndex) && typeof general.assetIndex.enabled === 'boolean'
    ? general.assetIndex.enabled
    : null
  if (enabled === null) return { config: defaultAssetIndexConfig(), created: false }

  const migrated = mergeAssetIndexConfig(null, { enabled })
  // 先落 index.json，再删 general.json 的旧字段。任一步崩溃都不会让旧开关重新覆盖新事实源。
  atomicWriteJson(configPath, migrated)
  try {
    atomicWriteJson(generalPath, removeLegacyAssetIndexEnabled(general!))
  } catch {
    // index.json 已存在后旧字段会被永久忽略；迁移不能因旧文件写失败而回滚事实源。
  }
  return { config: parseAssetIndexConfig(migrated), created: true }
}

/** 读取配置；index.json 不存在时检查并一次性迁移 general.json 的 assetIndex.enabled。 */
export function readAssetIndexConfig(projectRoot: string): AssetIndexConfig {
  const configPath = assetIndexConfigPath(projectRoot)
  if (fs.existsSync(configPath)) {
    const raw = readJsonObject(configPath)
    return parseAssetIndexConfig(raw)
  }
  return withFileLock(`${configPath}.migrate.lock`, () => readOrMigrateUnlocked(projectRoot).config)
}

/**
 * 读-改-写配置。锁覆盖“读当前文件 + 合并 patch + rename”，因此桌面端与 CLI 同时写
 * 不同字段时，后到者会基于前到者已提交的完整文件合并，不会拿旧快照互相覆盖。
 */
export function updateAssetIndexConfig(
  projectRoot: string,
  patch: AssetIndexConfigPatch,
): AssetIndexConfig {
  readAssetIndexConfig(projectRoot)
  const configPath = assetIndexConfigPath(projectRoot)
  return withFileLock(`${configPath}.lock`, () => {
    const raw = readJsonObject(configPath)
    const merged = mergeAssetIndexConfig(raw, patch)
    atomicWriteJson(configPath, merged)
    return parseAssetIndexConfig(merged)
  })
}

/** 覆盖写入时仍然保留未知字段，并保证六项信息齐全。 */
export function writeAssetIndexConfig(projectRoot: string, config: AssetIndexConfig): AssetIndexConfig {
  return updateAssetIndexConfig(projectRoot, {
    enabled: config.enabled,
    autoSync: config.autoSync,
    lastSync: config.lastSync,
  })
}

export function isAssetIndexAutoSyncDue(
  config: AssetIndexConfig,
  now: Date = new Date(),
): boolean {
  if (!config.enabled || !config.autoSync.enabled) return false
  if (!config.lastSync.syncedAt) return true
  const last = new Date(config.lastSync.syncedAt).getTime()
  if (!Number.isFinite(last)) return true
  return now.getTime() - last >= config.autoSync.intervalMinutes * 60_000
}

/** CLI 与桌面主进程必须指向同一 index.sqlite；测试可用 OCEAN_USER_DATA 固定目录。 */
export function resolveCliUserDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
): string {
  if (env.OCEAN_USER_DATA && env.OCEAN_USER_DATA.trim()) return path.resolve(env.OCEAN_USER_DATA)
  if (platform === 'darwin') return path.join(homeDir, 'Library', 'Application Support', 'Ocean')
  if (platform === 'win32') return path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Ocean')
  return path.join(env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), 'Ocean')
}
