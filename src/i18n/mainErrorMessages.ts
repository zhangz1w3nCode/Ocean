// 主进程错误文案的渲染层匹配器。
//
// 为什么渲染层也要有一份：taskStore / codebaseStore / workflowPackageBridge 通过
// window.require 直连 electron/dist/source/desktop/*.js（不经过 IPC），这些模块返回的
// { success: false, error } 不会经过主进程 handler，只能在桥接层补一次翻译。
//
// 字典与主进程共用 electron/i18n/errors/{zh,en}.json 同一份数据；匹配算法与
// electron/i18n/errors.cjs 保持一致，两边行为一致性由 electron/i18n/errors.test.ts 交叉校验。
// 主进程侧的职责：ipcMain.handle 统一映射；渲染层侧的职责：三条 node 直连桥接的返回值。
import zhSnapshot from '../../electron/i18n/errors/zh.json'
import enSnapshot from '../../electron/i18n/errors/en.json'
import fragmentSnapshot from '../../electron/i18n/errors/fragments.json'

const TARGET_LANGUAGE = 'en-US'
const TRANSLATABLE_FIELDS = ['error', 'message', 'syncError'] as const
const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

const ERROR_PREFIXES = [
  /^Error invoking remote method '[^']*':\s*/,
  /^[A-Za-z]*(?:Error|Exception):\s*/,
]

const PLACEHOLDER = /\{\{(p\d+)\}\}/g

const zhMessages = zhSnapshot.messages as Record<string, string>
const enMessages = (enSnapshot as { messages: Record<string, string> }).messages
const fragments = (fragmentSnapshot as { fragments: Record<string, string> }).fragments

interface CompiledEntry {
  segments: string[]
  names: string[]
  trailingWhitespaceTolerant: boolean
  en: string
  staticLength: number
}

// 单条文案的匹配上限：超过直接不翻译（保证线性匹配的总耗时有上界，与主进程实现一致）。
const MAX_MATCH_LENGTH = 16 * 1024

function compileTemplate(template: string): { segments: string[]; names: string[]; trailingWhitespaceTolerant: boolean } {
  const segments: string[] = []
  const names: string[] = []
  let last = 0
  for (const match of template.matchAll(PLACEHOLDER)) {
    segments.push(template.slice(last, match.index))
    names.push(match[1])
    last = match.index + match[0].length
  }
  segments.push(template.slice(last))
  return { segments, names, trailingWhitespaceTolerant: !/\s$/.test(template) }
}

// 与旧正则 \s / String.prototype.trim 的空白集合保持一致（含 NBSP、U+3000 等），
// 否则末尾为 Unicode 空白时会残留尾随空白（P3）。用 Set 保持 O(1)，不引入回溯。
const WHITESPACE_CHARS = new Set([
  '\u0009', '\u000a', '\u000b', '\u000c', '\u000d', '\u0020', '\u00a0', '\u1680',
  '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a',
  '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff',
])
const isWhitespaceChar = (c: string): boolean => WHITESPACE_CHARS.has(c)

const isWhitespaceOnly = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    if (!isWhitespaceChar(value[i])) return false
  }
  return true
}

/** 线性匹配单个已编译模板；命中返回占位符参数，未命中返回 null（与主进程实现同语义、零回溯）。 */
function matchCompiled(entry: CompiledEntry, candidate: string): Record<string, string> | null {
  const { segments, names, trailingWhitespaceTolerant } = entry
  const first = segments[0]
  const last = segments[segments.length - 1]
  if (names.length === 0) {
    if (candidate === first) return {}
    if (trailingWhitespaceTolerant && candidate.length > first.length
      && candidate.startsWith(first) && isWhitespaceOnly(candidate.slice(first.length))) return {}
    return null
  }
  if (first && !candidate.startsWith(first)) return null

  const values: Record<string, string> = {}
  let pos = first.length
  // 中间分隔符必须在「未裁剪」的候选串上定位：分隔符本身可能以空白结尾（如 ": "、"\n"），
  // 若先裁剪候选串尾部空白会把分隔符一起裁掉，导致最后一个参数为空/纯空白时整体不命中。
  for (let i = 1; i < names.length; i++) {
    const sep = segments[i]
    const idx = candidate.indexOf(sep, pos)
    if (idx < 0) return null
    values[names[i - 1]] = candidate.slice(pos, idx)
    pos = idx + sep.length
  }

  // 尾部空白只允许出现在「最后一个参数（及其后的末段字面）之后」，等价于旧正则的 \s*$：
  // 不能提前裁剪整串，否则会破坏以空白结尾的分隔符。
  if (last === '') {
    // 模板以占位符结尾：最后参数 = 剩余内容去掉尾部空白。分隔符已在前一步消费，
    // 因此剩余为空/纯空白时也必须命中（对应旧正则的最后捕获组 + \s*$）。
    let end = candidate.length
    if (trailingWhitespaceTolerant) {
      while (end > pos && isWhitespaceChar(candidate[end - 1])) end--
    }
    values[names[names.length - 1]] = candidate.slice(pos, end)
    return values
  }

  let end = candidate.length
  if (trailingWhitespaceTolerant) {
    while (end > pos && isWhitespaceChar(candidate[end - 1])) end--
  }
  const lastStart = end - last.length
  if (lastStart < pos) return null
  if (!candidate.startsWith(last, lastStart)) return null
  values[names[names.length - 1]] = candidate.slice(pos, lastStart)
  return values
}

let compiled: CompiledEntry[] | null = null

function compiledEntries(): CompiledEntry[] {
  if (compiled) return compiled
  compiled = Object.entries(zhMessages)
    .map(([id, zh]) => ({ ...compileTemplate(zh), en: enMessages[id], staticLength: zh.replace(PLACEHOLDER, '').length }))
    .filter((entry) => typeof entry.en === 'string' && entry.en.length > 0)
    .sort((a, b) => b.staticLength - a.staticLength)
  return compiled
}

// 参数值本身可能也是中文（片段常量 / 嵌套的其它错误文案），精确匹配后再翻一层。
function translateValue(value: string, depth: number): string {
  if (typeof value !== 'string' || value.length === 0) return value
  if (typeof fragments[value] === 'string') return fragments[value]
  if (depth >= 3) return value
  const nested = matchMainErrorMessage(value, depth + 1)
  return nested === null ? value : nested
}

function interpolate(template: string, groups: Record<string, string> | undefined, depth = 0): string {
  const text = template.replace(PLACEHOLDER, (raw, name: string) => {
    const value = groups ? groups[name] : undefined
    return value === undefined ? raw : translateValue(value, depth)
  })
  // 参数为空时会留下连续空格（如 "Invalid asset name: " + ""），收敛成单个空格
  return text.replace(/ {2,}/g, ' ')
}

/** 静态文案 / 带参数模板统一匹配；命中返回英文，未命中返回 null（与主进程实现同名同语义）。 */
export function matchMainErrorMessage(message: string, depth = 0): string | null {
  if (typeof message !== 'string' || message.length === 0) return null
  if (message.length > MAX_MATCH_LENGTH) return null
  const candidates = [message]
  let current = message.trim()
  if (current !== message) candidates.push(current)
  for (let attempt = 0; attempt < 3; attempt++) {
    let stripped = current
    for (const prefix of ERROR_PREFIXES) stripped = stripped.replace(prefix, '')
    if (stripped === current) break
    current = stripped.trim()
    candidates.push(current)
  }
  for (const candidate of candidates) {
    for (const entry of compiledEntries()) {
      const groups = matchCompiled(entry, candidate)
      if (groups) return interpolate(entry.en, groups, depth)
    }
  }
  return null
}

/** 翻译单条文案；非 en 语言原样返回（中文项目零改动）。 */
export function localizeMainErrorMessage(message: string, language: string): string {
  if (typeof message !== 'string' || message.length === 0) return message
  if (language !== TARGET_LANGUAGE) return message
  const translated = matchMainErrorMessage(message)
  if (translated !== null) return translated
  const dev = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true
  if (dev && CJK.test(message)) {
    console.warn(`[i18n] 未匹配的渲染层直连错误文案（原样透出）：${JSON.stringify(message)}`)
  }
  return message
}

/**
 * 只改 error / message / syncError / warnings[]，其余字段与对象身份尽量保持不变。
 * 用于 window.require 直连 electron/dist/source/desktop/*.js 的返回值。
 */
export function localizeMainErrorResult<T>(result: T, language: string): T {
  if (language !== TARGET_LANGUAGE) return result
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result
  const record = result as Record<string, unknown>
  let out: Record<string, unknown> | null = null
  const assign = (field: string, value: unknown) => {
    if (!out) out = { ...record }
    out[field] = value
  }
  for (const field of TRANSLATABLE_FIELDS) {
    const value = record[field]
    if (typeof value !== 'string' || value.length === 0) continue
    const translated = localizeMainErrorMessage(value, language)
    if (translated !== value) assign(field, translated)
  }
  if (Array.isArray(record.warnings)) {
    let changed = false
    const warnings = (record.warnings as unknown[]).map((warning) => {
      if (typeof warning !== 'string') return warning
      const translated = localizeMainErrorMessage(warning, language)
      if (translated !== warning) changed = true
      return translated
    })
    if (changed) assign('warnings', warnings)
  }
  return (out ?? result) as T
}
