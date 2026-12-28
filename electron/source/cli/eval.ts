// ocean eval CLI 适配层：资产后验强度账本（ExpeL 式规则强度计数的最小切片）。
// 入口只做参数解析与输出格式；业务规则全部在 core/eval-strength.ts。
import {
  assetKey,
  isStrengthEventName,
  normalizeActor,
  normalizeAssetCommit,
  normalizeEventId,
  parseAssetRef,
  recordStrength,
  listStrength,
  showStrength,
  STRENGTH_EVENT_NAMES,
  type StrengthEventName,
} from '../../core/eval-strength'
import {
  type CliArgs,
  out,
  printDataTable,
  printJson,
  rawOut,
  requirePositional,
  strFlag,
  UsageError,
} from './common'

function parseRef(value: string, usage: string): { kind: ReturnType<typeof parseAssetRef>['kind']; name: string } {
  try {
    return parseAssetRef(value)
  } catch (e: any) {
    throw new UsageError(`${e?.message ?? String(e)}\n用法: ${usage}`)
  }
}

function printWarnings(warnings: string[]): void {
  for (const warning of warnings) process.stderr.write(`警告: ${warning}\n`)
}

function eventArg(args: CliArgs): StrengthEventName {
  const value = strFlag('event', args)
  if (!value) {
    throw new UsageError(`缺少 --event（${STRENGTH_EVENT_NAMES.join(' | ')}）`)
  }
  if (!isStrengthEventName(value)) {
    throw new UsageError(`--event 只接受 ${STRENGTH_EVENT_NAMES.join(' | ')}，收到: ${value}`)
  }
  return value
}

export function evalHelp(subcommand?: string): string {
  if (subcommand === 'strength') {
    return `ocean eval strength — 资产后验强度账本（append-only 文件日志）

账本: .ocean/eval/strength.jsonl
配置: .ocean/setting/eval.json（不存在时使用内置默认值）

子命令:
  record <kind>/<name> --event <create|agree|edit|disagree> [flags...]
  list [--json]
  show <kind>/<name> [--json]

record flag:
  --event <name>              必填：create(+2) | agree(+1) | edit(+1) | disagree(-1)
  --commit <sha>              该资产对应的 7-40 位十六进制提交（可选，缺省为空串）
  --actor human|agent:<id>    记录人（可选，缺省 human）
  --note <text>               备注（可选）
  --id <id>                   事件 id（可选；重复 id 不重复计分）
  --json                      JSON 格式输出

分值规则:
  create +2、agree +1、edit +1、disagree -1；
  活跃条目数达到配置 strength.maxEntries 时（list_full），agree / disagree 使用
  strength.listFullPenalty（默认 -3）。

退役建议:
  score <= retireThreshold（默认 0）时状态为 retired；只输出建议，不删除或修改任何资产文件。

通用 flag:
  --json                       JSON 格式输出
  --root <path>                覆盖项目根目录`
  }
  return `ocean eval — 资产后验评估

用法: ocean eval <subcommand>

子命令:
  strength                    资产强度账本（record | list | show）

运行 'ocean eval strength --help' 查看详细用法。`
}

export function handleEval(root: string, args: CliArgs): void {
  if (args.subcommand !== 'strength') {
    throw new UsageError(`未知的 eval 子命令: ${args.subcommand}\n运行 'ocean eval --help' 查看详细用法。`)
  }
  const cmd = args.positional[0]
  const json = args.flags.json === true
  switch (cmd) {
    case 'record': {
      const refText = requirePositional(args, 1, 'kind/name', 'ocean eval strength record <kind>/<name> --event <create|agree|edit|disagree>')
      const asset = parseRef(refText, 'ocean eval strength record <kind>/<name> --event <create|agree|edit|disagree>')
      const event = eventArg(args)
      let actor: string
      let assetCommit: string
      let id: string
      try {
        actor = normalizeActor(strFlag('actor', args))
        assetCommit = normalizeAssetCommit(strFlag('commit', args))
        id = normalizeEventId(strFlag('id', args))
      } catch (e: any) {
        throw new UsageError(e?.message ?? String(e))
      }
      const note = strFlag('note', args) ?? ''
      const result = recordStrength(root, { asset, event, actor, assetCommit, note, id })
      printWarnings(result.warnings)
      if (json) {
        printJson({
          recorded: result.recorded,
          duplicate: result.duplicate,
          event: result.event,
          asset: result.asset,
          warnings: result.warnings,
        })
        break
      }
      const action = result.duplicate ? '已存在（未重复计分）' : `已记录 ${result.event.event}`
      printDataTable(
        ['状态', '资产', '事件 id', 'delta', '分值', '事件数', 'status'],
        [[action, assetKey(result.asset), result.event.id, String(result.event.delta), String(result.asset.score), String(result.asset.eventCount), result.asset.status]],
      )
      if (result.asset.status === 'retired') {
        rawOut(`退役建议: status=retired（score=${result.asset.score} <= 阈值）；仅建议，未修改资产文件`)
      }
      break
    }
    case 'list': {
      const result = listStrength(root)
      printWarnings(result.warnings)
      if (json) {
        printJson(result.assets)
        break
      }
      printDataTable(
        ['类型', '资产', '分值', '事件数', 'status', '最近事件'],
        result.assets.map((item) => [item.kind, item.name, String(item.score), String(item.eventCount), item.status, item.lastTs || '-']),
      )
      break
    }
    case 'show': {
      const refText = requirePositional(args, 1, 'kind/name', 'ocean eval strength show <kind>/<name>')
      const asset = parseRef(refText, 'ocean eval strength show <kind>/<name>')
      const result = showStrength(root, asset)
      printWarnings(result.warnings)
      if (json) {
        printJson({ asset: result.asset, events: result.events, warnings: result.warnings })
        break
      }
      printDataTable(
        ['资产', '分值', '事件数', 'status', '最近事件'],
        [[assetKey(result.asset), String(result.asset.score), String(result.asset.eventCount), result.asset.status, result.asset.lastTs || '-']],
      )
      if (result.asset.status === 'retired') {
        rawOut(`退役建议: status=retired（score=${result.asset.score} <= 阈值）；仅建议，未修改资产文件`)
      }
      if (result.events.length === 0) {
        rawOut('（该资产暂无强度事件）')
        break
      }
      rawOut('')
      printDataTable(
        ['时间', '事件', 'delta', 'actor', 'commit', '备注', '事件 id'],
        result.events.map((event) => [
          event.ts,
          event.event,
          String(event.delta),
          event.actor,
          event.assetCommit || '-',
          event.note || '-',
          event.id,
        ]),
      )
      break
    }
    default:
      if (!cmd) {
        out(evalHelp('strength'))
        return
      }
      throw new UsageError(`未知的 eval strength 子命令: ${cmd}\n运行 'ocean eval strength --help' 查看详细用法。`)
  }
}

