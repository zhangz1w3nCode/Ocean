// ocean evolve CLI 适配层：自我进化链路的候选物化（promote）。
//
// 分工与其它域 CLI 一致：这里只做参数解析、退出码与输出格式；
// 门禁与写入在 core/run-promote.ts，入队复用 core/asset-write.saveAsset。
import {
  type PromoteResult,
  promoteCandidate,
} from '../../core/run-promote'
import {
  type CliArgs,
  UsageError,
  printAction,
  printDataTable,
  printJson,
  rawOut,
  requirePositional,
  strFlag,
  switchFlag,
} from './common'

const USAGE = 'ocean evolve promote <candidate_id> [--name <name>] [--actor human[:name]|agent:<id>] [--dry-run] [--json]'

function printGates(result: PromoteResult): void {
  printDataTable(
    ['CHECK', 'OK', 'DETAIL'],
    result.gates.map((gate) => [gate.id, gate.ok ? 'true' : 'false', gate.detail]),
  )
}

function printDryRun(result: PromoteResult): void {
  rawOut('dry-run：不会写入任何文件')
  if (result.queuePath) rawOut(`将入队: ${result.queuePath}`)
  if (result.targetPath) rawOut(`资产最终路径（approve 后）: ${result.targetPath}`)
  rawOut('')
  printGates(result)
  if (result.frontmatter) {
    rawOut('')
    printDataTable(['FRONTMATTER', 'VALUE'], Object.entries(result.frontmatter).map(([key, value]) => [key, value]))
  }
  if (result.body) {
    rawOut('')
    rawOut('--- 正文 ---')
    rawOut(result.body)
  }
}

function printRejected(result: PromoteResult): void {
  printGates(result)
  rawOut('')
  if (result.blockedReferences && result.blockedReferences.length > 0) {
    printDataTable(
      ['BROKEN_REFERENCE', 'REASON'],
      result.blockedReferences.map((item) => [item.raw, item.reason]),
    )
    rawOut('')
  }
  rawOut(`拒绝: reason=${result.reason ?? 'unknown'}`)
  if (result.message) rawOut(result.message)
}

export function handleEvolve(root: string, args: CliArgs): void {
  switch (args.subcommand) {
    case 'promote': {
      const id = requirePositional(args, 0, '<candidate_id>', USAGE)
      const name = strFlag('name', args)
      const actor = strFlag('actor', args)
      const dryRun = switchFlag('dry-run', args)
      const json = args.flags.json === true

      const result = promoteCandidate(root, id, { name, actor, dryRun })

      // 非 proposed / promoted 的状态错误走用法错误（exit 2），并按需求说明当前状态。
      if (result.reason === 'invalid_status') throw new UsageError(result.message || '候选状态不允许 promote')

      if (json) {
        printJson(result)
        if (!result.success) process.exitCode = 1
        return
      }

      if (result.action === 'promoted' && result.success) {
        printAction('promoted', {
          candidate: result.candidate_id,
          asset: `${result.assetRef?.kind}/${result.assetRef?.name}`,
          queue: result.queuePath || '-',
          timestamp: result.timestamp || '-',
          actor: result.provenance?.actor ?? 'human',
        })
        rawOut('')
        printGates(result)
        return
      }
      if (result.action === 'dry_run' && result.success) {
        printDryRun(result)
        return
      }
      printRejected(result)
      process.exitCode = 1
      return
    }
    default:
      throw new UsageError(`未知的 evolve 子命令: ${args.subcommand}\n可用：promote\n用法: ${USAGE}`)
  }
}
