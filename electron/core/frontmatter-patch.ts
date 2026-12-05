/**
 * 字段级 frontmatter 补丁（无损）。
 *
 * 为什么不做 YAML 往返：资产 md 里的嵌套映射、块标量、注释、键序、引号风格都是用户内容，
 * 全量 parse → serialize 会改写未触碰的字段（历史实现里嵌套子键被提升为顶层、块标量内容丢失）。
 * 这里只按行定位「要改的键」并把它的整块（含后续缩进的行）替换掉，其余字节原样保留：
 * - 未提供的键：一个字节都不动；
 * - 未传 body：正文与 `---` 后的空行结构原样保留（空更新可做到逐字节幂等）；
 * - 替换多行字段（块标量 / 嵌套映射首行）时把后续缩进行一并吞掉，不留残行。
 */

export interface FrontmatterParts {
  hasFrontmatter: boolean
  // `---` 行之间的 frontmatter 文本（不含两端的 --- 行）
  fields: string
  // 正文（不含 `---` 之后的分隔换行）
  body: string
  // 收尾 `---` 与正文之间的换行串（'\n' 或 '\n\n'），原样保留
  separator: string
}

export interface FrontmatterPatchOptions {
  // 省略 = 正文原样保留；给出 = 用新正文（首尾换行归一后补一个换行）
  body?: string
}

// 字符串值：按安全标量写出（必要时 JSON 双引号）；{ raw }：调用方保证是合法 YAML（如 [a, b]）
export type FrontmatterPatchValue = string | { raw: string } | undefined

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---([\s\S]*)$/

export function splitFrontmatter(raw: string): FrontmatterParts {
  const m = FRONTMATTER_RE.exec(raw)
  if (!m) return { hasFrontmatter: false, fields: '', body: raw, separator: '\n' }
  const rest = m[2]
  const sepMatch = /^(?:\r?\n){1,2}/.exec(rest)
  const separator = sepMatch ? sepMatch[0] : '\n'
  return { hasFrontmatter: true, fields: m[1], body: rest.slice(separator.length), separator }
}

export function normalizeBody(content: string): string {
  return String(content ?? '').replace(/^\n+/, '').replace(/\n+$/, '')
}

// 只有「普通标量也能被 YAML 原样读回同一字符串」时才不加引号。
// 旧实现只对 `[:#"\n]` 加引号，`- 不合格`、`{a:b}`、`*x`、`%x` 这类值会被标准 YAML 解析成别的类型。
const RESERVED_SCALAR_RE = /^(?:~|null|Null|NULL|true|True|TRUE|false|False|FALSE|yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF|[-+]?(?:\d[\d_]*)(?:\.\d*)?(?:[eE][-+]?\d+)?|[-+]?\.(?:inf|Inf|INF|nan|NaN|NAN))$/

export function formatYamlScalar(value: string): string {
  const v = String(value ?? '')
  if (v === '') return '""'
  const unsafe =
    RESERVED_SCALAR_RE.test(v) ||
    // 以 YAML 指示符开头（含空格），或本身就是 '-'/'?'/':' 这类歧义值
    /^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(v) ||
    // 控制字符 / 换行 / 制表符
    /[\n\r\t]/.test(v) ||
    // 行尾空白会被裁掉
    /\s$/.test(v) ||
    // 冒号或注释符会把值截断
    /[:#]/.test(v) ||
    /^\.{1,2}$/.test(v)
  return unsafe ? JSON.stringify(v) : v
}

function renderValue(value: FrontmatterPatchValue): string {
  if (typeof value === 'object' && value !== null) return value.raw
  return formatYamlScalar(String(value))
}

function keyLineRe(key: string): RegExp {
  return new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`)
}

function isIndented(line: string): boolean {
  return /^\s/.test(line) && line.trim() !== ''
}

// 顶格键的字段块：键行 + 后续缩进行 + 块标量内部的空行（后面仍跟着缩进行时）
function fieldBlockEnd(lines: string[], start: number): number {
  let end = start + 1
  while (end < lines.length) {
    const line = lines[end]
    if (isIndented(line)) {
      end += 1
      continue
    }
    if (line.trim() === '') {
      // 空行本身可能属于块标量：只要后面还有缩进行就并入本字段块
      let probe = end + 1
      while (probe < lines.length && lines[probe].trim() === '') probe += 1
      if (probe < lines.length && isIndented(lines[probe])) {
        end = probe
        continue
      }
    }
    break
  }
  return end
}

function applyPatch(lines: string[], key: string, value: FrontmatterPatchValue): void {
  const re = keyLineRe(key)
  const idx = lines.findIndex((line) => re.test(line))
  if (value === undefined) {
    if (idx < 0) return
    lines.splice(idx, fieldBlockEnd(lines, idx) - idx)
    return
  }
  if (idx < 0) {
    lines.push(`${key}: ${renderValue(value)}`)
    return
  }
  lines.splice(idx, fieldBlockEnd(lines, idx) - idx, `${key}: ${renderValue(value)}`)
}

/**
 * 只改指定字段：undefined 表示删除该字段，未出现的字段原样保留。
 * 无 frontmatter 时新建（正文按现有约定补空行）。
 */
export function patchFrontmatter(
  raw: string,
  patch: Record<string, FrontmatterPatchValue>,
  opts?: FrontmatterPatchOptions,
): string {
  const parts = splitFrontmatter(raw)
  if (!parts.hasFrontmatter) {
    const lines: string[] = []
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      lines.push(`${key}: ${renderValue(value)}`)
    }
    const body = opts?.body !== undefined ? normalizeBody(opts.body) : raw.replace(/^\n+/, '')
    return `---\n${lines.join('\n')}\n---\n\n${body}${body === '' ? '' : '\n'}`
  }

  const lines = parts.fields === '' ? [] : parts.fields.split(/\r?\n/)
  for (const [key, value] of Object.entries(patch)) applyPatch(lines, key, value)

  const body = opts?.body !== undefined ? `${normalizeBody(opts.body)}\n` : parts.body
  return `---\n${lines.join('\n')}\n---${parts.separator}${body}`
}