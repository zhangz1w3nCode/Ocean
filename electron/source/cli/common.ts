import { ASSET_KINDS, type AssetKind, isAssetKind } from '../../core/review-paths'
import { markdownBox, table } from './ui'

// 显宽 / 换行 / 框 / 表 / 树统一在 ./ui.ts（剥 ANSI + grapheme + East Asian Width 一把尺子）。

// CLI 端公共基建：输出格式 / 错误语义 / 内容输入。
// 提取自 electron/bin/ocean.ts（保持行为一致，ocean.ts 经 import 复用），
// 供各域 CLI 适配层（source/cli/{domain}.ts）与 CLI 入口共享。

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

let helpJsonBuf: string[] | null = null

export function setHelpJsonCapture(buf: string[] | null): void {
  helpJsonBuf = buf
}

export function getHelpJsonCapture(): string[] | null {
  return helpJsonBuf
}

export function rawOut(s: string): void {
  process.stdout.write(s + '\n')
}

/**
 * 通用文本输出：markdown 排版（标题加粗、表格转对齐列）+ 细线方框 + 自适应换行。
 * 宽度来自 ui.termWidth()（OCEAN_WIDTH → COLUMNS → stdout.columns → 兜底 100）。
 */
export function out(s: string): void {
  if (helpJsonBuf !== null) { helpJsonBuf.push(s); return }
  rawOut(markdownBox(s))
}

export function printDataTable(headers: string[], rows: string[][]): void {
  if (rows.length === 0) {
    out('（无数据）')
    return
  }
  rawOut(table(headers, rows))
}

export function printList(items: string[], header: string): void {
  printDataTable([header], items.map(item => [item]))
}

export function printJson(data: any): void {
  rawOut(JSON.stringify(data, null, 2))
}

export function printAction(action: string, fields: Record<string, string>): void {
  const keys = Object.keys(fields)
  rawOut(table(['Action', ...keys], [[action, ...keys.map(k => fields[k])]], { headColor: 'green' }))
}

export function readContent(flags: Record<string, string | boolean>): string {
  const content = typeof flags.content === 'string' ? flags.content : undefined
  const contentFile = typeof flags['content-file'] === 'string' ? flags['content-file'] : undefined
  if (contentFile) {
    try {
      return require('fs').readFileSync(contentFile, 'utf-8')
    } catch (e: any) {
      throw new Error(`读取内容文件失败 ${contentFile}: ${e.message}`)
    }
  }
  if (content != null) return content
  // read stdin
  return require('fs').readFileSync(0, 'utf-8')
}

/**
 * update 的正文输入（与 create 语义不同）：
 * - --no-content：显式声明不更新正文，返回 null
 * - 未给 --content / --content-file 且无管道输入 → 用法错误（避免误将正文当参数遗漏后静默写空）
 * - --content 后无值（解析为 true，含 --content "" 与漏值）→ 用法错误，提示改用 --no-content
 * - 管道输入为空 → 用法错误
 */
export function readUpdateContent(flags: Record<string, string | boolean>, label: string): string | null {
  if (flags['no-content'] === true) return null
  if (flags.content === true) {
    throw new UsageError(
      `${label} 的 --content 值缺失；只修改元信息请显式传 --no-content（表示不更新正文），传正文请用 --content "..."`,
    )
  }
  const hasFlag = typeof flags.content === 'string' || typeof flags['content-file'] === 'string'
  if (!hasFlag) {
    let piped = ''
    if (!process.stdin.isTTY) {
      try {
        piped = require('fs').readFileSync(0, 'utf-8')
      } catch {
        piped = ''
      }
    }
    if (!piped.trim()) {
      throw new UsageError(
        `${label} 必须提供正文：--content "..." / --content-file <path> / 管道输入（三选一）；只修改元信息请显式传 --no-content（表示不更新正文）`,
      )
    }
    return piped
  }
  const raw = readContent(flags)
  return raw.trim() ? raw : null
}

// ---------------------------------------------------------------------------
// 子命令参数解析（各域 CLI 适配层共用：review / diff …）
//
// 抽到这里是因为 `ocean diff` 与 `ocean review diff` 的 flag 语义必须完全一致：
// 同一句 `--context x` 在两个命令下不能一个报用法错误、一个静默当 3。
// ---------------------------------------------------------------------------

export type CliArgs = {
  subcommand: string
  positional: string[]
  flags: Record<string, string | boolean>
  // 可重复 flag 的全部取值；单值 flags 仍是最后一次取值（历史行为不变）。
  flagsMulti?: Record<string, string[]>
}

// 标量 flag：值为布尔说明 flag 后面跟的是下一个 --flag（或值缺失），必须报错而不是静默忽略
export function strFlag(key: string, args: CliArgs): string | undefined {
  const v = args.flags[key]
  if (v === true) throw new UsageError(`--${key} 缺少值`)
  return typeof v === 'string' ? v : undefined
}

// 开关型 flag：跟了值就是误用（避免 `--diff xxx` 被静默当成开启）
export function switchFlag(key: string, args: CliArgs): boolean {
  const value = args.flags[key]
  if (typeof value === 'string') throw new UsageError(`--${key} 是开关，不接受值`)
  return value === true
}

export function requirePositional(args: CliArgs, index: number, name: string, usage: string): string {
  const value = args.positional[index]
  if (!value) throw new UsageError(`缺少参数 ${name}：${usage}`)
  return value
}

export function kindArg(value: string | undefined, usage: string): AssetKind {
  if (!value) throw new UsageError(`缺少资产类型（${ASSET_KINDS.join(' | ')}）：${usage}`)
  if (!isAssetKind(value)) {
    throw new UsageError(`未知资产类型: ${value}（可用：${ASSET_KINDS.join(' | ')}）`)
  }
  return value
}

// diff 上下文行数：缺省 3，与标准 unified diff 一致
export const DEFAULT_DIFF_CONTEXT = 3

export function contextFlag(args: CliArgs): number {
  const raw = strFlag('context', args)
  if (raw === undefined) return DEFAULT_DIFF_CONTEXT
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) throw new UsageError('--context 需要非负整数（如 --context 3）')
  return Number(trimmed)
}
