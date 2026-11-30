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
