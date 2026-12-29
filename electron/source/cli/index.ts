import {
  ASSET_INDEX_MAX_INTERVAL_MINUTES,
  ASSET_INDEX_MIN_INTERVAL_MINUTES,
  readAssetIndexConfig,
  resolveCliUserDataDir,
  updateAssetIndexConfig,
  type AssetIndexConfig,
} from '../../core/asset-index-config'
import { inspectAssetIndex, prepareAssetIndexQuery, syncAssetIndex } from '../../core/asset-index-sync'
import { printAction, printDataTable, printJson, rawOut, UsageError } from './common'

export interface IndexCommandArgs {
  subcommand: string
  positional: string[]
  flags: Record<string, string | boolean>
}

export const parseAutoSyncInterval = (value: string | boolean | undefined): number | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new UsageError(`--interval 必须是 ${ASSET_INDEX_MIN_INTERVAL_MINUTES}–${ASSET_INDEX_MAX_INTERVAL_MINUTES} 的整数分钟`)
  }
  const minutes = Number(value)
  if (!Number.isInteger(minutes)
    || minutes < ASSET_INDEX_MIN_INTERVAL_MINUTES
    || minutes > ASSET_INDEX_MAX_INTERVAL_MINUTES) {
    throw new UsageError(`--interval 必须是 ${ASSET_INDEX_MIN_INTERVAL_MINUTES}–${ASSET_INDEX_MAX_INTERVAL_MINUTES} 的整数分钟`)
  }
  return minutes
}

const configView = (config: AssetIndexConfig): Record<string, unknown> => ({
  enabled: config.enabled,
  autoSync: config.autoSync,
  lastSync: config.lastSync,
})

const printConfig = (config: AssetIndexConfig, json: boolean): void => {
  if (json) {
    printJson(configView(config))
    return
  }
  printDataTable(['配置', '值'], [
    ['索引', config.enabled ? '已开启' : '已关闭'],
    ['自动同步', config.autoSync.enabled ? '已开启' : '已关闭'],
    ['同步频率', `${config.autoSync.intervalMinutes} 分钟`],
    ['分支', config.lastSync.branch ?? '—'],
    ['Commit', config.lastSync.commit ?? '—'],
    ['最近同步', config.lastSync.syncedAt ?? '—'],
    ['数据源', config.lastSync.mode ?? '—'],
  ])
}

const printStatus = (root: string, noSync: boolean, json: boolean): void => {
  const userDataDir = resolveCliUserDataDir()
  const prepared = prepareAssetIndexQuery({ root, userDataDir, noSync })
  const inspection = prepared.inspection
  if (json) {
    printJson({ ...inspection, stale: prepared.stale, synced: prepared.synced })
    return
  }
  printDataTable(['状态', '值'], [
    ['索引', inspection.enabled ? '已开启' : '已关闭'],
    ['状态', inspection.state],
    ['分支', inspection.lastSync.branch ?? '—'],
    ['Commit', inspection.lastSync.commit ?? '—'],
    ['最近同步', inspection.lastSync.syncedAt ?? '—'],
    ['数据源', inspection.lastSync.mode ?? inspection.sourceMode ?? '—'],
    ['自动同步', inspection.autoSync.enabled ? `每 ${inspection.autoSync.intervalMinutes} 分钟` : '关闭'],
    ['资产数', String(inspection.assetCount)],
    ['引用边数', String(inspection.edgeCount)],
    ['未提交工作树改动', String(inspection.dirtyWorktreeCount)],
    ['Stale', prepared.stale ? '是' : '否'],
  ])
}

export function handleIndex(root: string, args: IndexCommandArgs): void {
  const json = args.flags.json === true
  switch (args.subcommand) {
    case 'status':
      printStatus(root, args.flags['no-sync'] === true, json)
      break
    case 'enable': {
      updateAssetIndexConfig(root, { enabled: true })
      const result = syncAssetIndex({ root, userDataDir: resolveCliUserDataDir() })
      if (result.warning) process.stderr.write(`提示: ${result.warning}\n`)
      if (json) printJson(configView(result.config))
      else printAction('enabled', {
        index: 'index.json',
        branch: result.source.branch ?? '—',
        commit: result.source.commit ?? '—',
      })
      break
    }
    case 'disable': {
      const config = updateAssetIndexConfig(root, { enabled: false })
      if (json) printJson(configView(config))
      else printAction('disabled', { index: 'index.json' })
      break
    }
    case 'sync': {
      const config = readAssetIndexConfig(root)
      if (!config.enabled) throw new Error('索引已关闭；先执行 ocean index enable')
      const result = syncAssetIndex({ root, userDataDir: resolveCliUserDataDir() })
      if (result.warning) process.stderr.write(`提示: ${result.warning}\n`)
      if (json) {
        printJson({
          success: true,
          skipped: result.skipped,
          source: result.source,
          config: result.config,
          warning: result.warning,
        })
      } else {
        printAction('synced', {
          branch: result.source.branch ?? '—',
          commit: result.source.commit ?? '—',
          mode: result.source.mode,
        })
      }
      break
    }
    case 'auto': {
      const action = args.positional[0]
      if (action !== 'on' && action !== 'off') {
        throw new UsageError('用法: ocean index auto <on|off> [--interval <minutes>]')
      }
      const interval = parseAutoSyncInterval(args.flags.interval)
      const current = readAssetIndexConfig(root)
      if (action === 'on' && !current.enabled) {
        throw new Error('索引已关闭；先执行 ocean index enable，再开启自动同步')
      }
      const config = updateAssetIndexConfig(root, {
        autoSync: {
          enabled: action === 'on',
          ...(interval === undefined ? {} : { intervalMinutes: interval }),
        },
      })
      printConfig(config, json)
      break
    }
    default:
      if (!args.subcommand) {
        rawOut(`ocean index — 索引配置与同步

用法: ocean index <status|enable|disable|sync|auto> [--flags...]

子命令:
  status [--json] [--no-sync]   查看 index.json 与索引状态
  enable                        开启索引并立即同步
  disable                       关闭索引（保留现有索引文件）
  sync                          手动 fetch + 重建索引
  auto on|off [--interval N]    开关自动同步；N 为 1–10080 分钟

配置: <project>/.ocean/setting/index.json
自动同步: search/status 前若已到期先同步；失败不阻断查询并输出 stale=true 与 stderr 提示。`)
        return
      }
      throw new UsageError(`未知的 index 子命令: ${args.subcommand}`)
  }
}
