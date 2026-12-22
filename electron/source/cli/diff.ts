// ocean diff CLI 侧适配层：同一「已通过资产」在两个 git 版本（ref）之间的差异。
//
// 与 `ocean review diff` 的分工必须一直清楚：
// - `ocean review diff <type> <name> <timestamp>`：审核队列里**待审快照** vs 线上（还没通过的内容）
// - `ocean diff <kind> <name> --from <ref> [--to <ref>]`：**两个已通过版本之间**（只读 git 历史）
// 两者共用 core 的 diff 实现，口径（行级 unified diff / 剥审核字段 / 二进制只标记）一致。
import { assetVersionDiff, type AssetVersionDiffResult } from '../../core/review-diff'
import {
  type CliArgs,
  contextFlag,
  kindArg,
  printJson,
  rawOut,
  requirePositional,
  strFlag,
  UsageError,
} from './common'

const USAGE = 'ocean diff <kind> <name> --from <ref> [--to <ref>] [--context N] [--json]'

const STATUS_LABEL: Record<string, string> = { M: '修改', A: '新增', D: '删除' }

// 文本输出：`=== <relPath> (<status>) ===` 分节 + 每节紧跟标准 unified diff。
// note（剥过审核字段的提示）走 stderr，与 review diff 一致：不污染可管道的 diff 正文。
function printVersionDiff(res: AssetVersionDiffResult): void {
  if (res.note) process.stderr.write(`提示: ${res.note}\n`)
  if (res.files.length === 0) {
    rawOut('两个版本之间没有内容差异')
    return
  }
  res.files.forEach((file, index) => {
    if (index > 0) rawOut('')
    rawOut(`=== ${file.relPath} (${file.status}) ===`)
    if (file.binary) {
      rawOut('二进制文件（不参与 diff）')
      return
    }
    // 新增/删除的空文件没有行级差异，但要如实说明「文件本身变了」，不能留一个空节
    rawOut(
      file.diff
        ? file.diff.replace(/\n$/, '')
        : `（${STATUS_LABEL[file.status] ?? file.status}的空文件，无行级差异）`,
    )
  })
}

function runAssetDiff(root: string, args: CliArgs, json: boolean): void {
  // `<kind>` 落在 subcommand：parseArgs 把第一个位置参数当 namespace、第二个当 subcommand
  const kind = kindArg(args.subcommand, USAGE)
  const name = requirePositional(args, 0, '<name>', USAGE)
  // --from 必填：缺省值只能是「最新版本」，而起点没有合理的缺省
  const from = strFlag('from', args)
  if (!from || !from.trim()) {
    throw new UsageError(
      `缺少 --from <ref>：${USAGE}\n（--from 必填；--to 缺省 HEAD。比较待审内容请用 ocean review diff）`,
    )
  }
  const to = strFlag('to', args) || 'HEAD'
  // 与 review diff 同一套 --context 解析（非法值一律用法错误，而不是静默按 3 处理）
  const context = contextFlag(args)

  const res = assetVersionDiff(root, kind, name, from.trim(), to.trim(), { context })
  if (!res.success) throw new Error(res.error || '生成 diff 失败')
  if (json) {
    printJson(res)
    return
  }
  printVersionDiff(res)
}

export function handleAssetDiff(root: string, args: CliArgs): void {
  const json = args.flags.json === true
  try {
    runAssetDiff(root, args, json)
  } catch (e: any) {
    // --json 下 stdout 永远是同一个契约（{ success: false, error }），机读方不用分情况解析；
    // 用法错误仍保留 exit 2、运行期错误 exit 1（与 CLI 其余命令的语义一致）。
    if (!json) throw e
    printJson({ success: false, error: e?.message ?? String(e) })
    process.exitCode = e instanceof UsageError ? 2 : 1
  }
}