#!/usr/bin/env node
// 主进程中文错误文案提取器（生产用脚本 + 字典完整性测试的唯一数据来源）。
//
// 目标：把 electron/** 里「会作为错误文案到达界面」的中文字面量抽出来，供
//   - scripts/i18n/build-main-error-dictionaries.mjs 生成 electron/i18n/errors/zh.json 快照；
//   - electron/i18n/errors.test.ts 断言每一条都有 en 映射（新增漏网即测试失败）。
//
// 分类口径（与 PR 描述里的盘点表一致）：
//   throw            throw new Error(...) / reject(new Error(...)) / new WorkflowPackageError(...)
//   ipc-error        return { success: false, error: '...' } / bad('...') 等统一失败的 error 字段
//   message          handler 结果里的 message 字段（中止提示等）
//   reason           handler 结果里的 reason 字段
//   syncError        review-sync 的 syncError 字段
//   warning          handler 结果里的 warnings[] 元素
//
// 明确不抽取（不算错误文案，PR 描述里单列）：
//   - console.* 日志（分类 log）
//   - electron/tools/**：Agent 工具输出，面向模型而非界面
//   - 生成的 Markdown / 报告正文、任务 trace 记录文案
//   - electron/server/e2e-check.mjs、electron/server/index.cjs：运维/自检脚本输出
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const CJK = /[\u4e00-\u9fff]/

// 扫描范围：electron/**，排除 CLI 入口、编译产物与测试
const EXCLUDED_DIR_PREFIXES = ['electron/source/cli', 'electron/dist']
const EXCLUDED_FILE_SUFFIXES = ['electron/bin/ocean.ts']
const SCAN_EXT = /\.(cjs|mjs|js|ts|tsx)$/

// 只抽取这些分类（其它中文字面量是内容/日志/工具输出，不在错误文案范围内）
export const ERROR_CATEGORIES = new Set([
  'throw',
  'ipc-error',
  'message',
  'reason',
  'syncError',
  'warning',
])

// 例外白名单：分类命中但确认不是「界面错误文案」的字面量，必须写明理由。
export const ALLOWLIST_FILE = path.join(ROOT, 'scripts', 'i18n', 'errors-allowlist.json')

function decodeEscapes(raw) {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c !== '\\') { out += c; continue }
    const n = raw[i + 1]
    if (n === 'n') { out += '\n'; i++ }
    else if (n === 't') { out += '\t'; i++ }
    else if (n === 'r') { out += '\r'; i++ }
    else if (n === '0') { out += '\0'; i++ }
    else if (n === '\\' || n === "'" || n === '"' || n === '`') { out += n; i++ }
    else { out += c }
  }
  return out
}

function listSourceFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    const rel = path.relative(ROOT, abs).split(path.sep).join('/')
    if (entry.isDirectory()) {
      if (EXCLUDED_DIR_PREFIXES.some((p) => rel === p || rel.startsWith(p + '/'))) continue
      listSourceFiles(abs, acc)
      continue
    }
    if (!SCAN_EXT.test(entry.name)) continue
    if (/\.test\.[cm]?[jt]sx?$/.test(entry.name)) continue
    if (EXCLUDED_FILE_SUFFIXES.includes(rel)) continue
    acc.push({ abs, rel })
  }
  return acc
}

// 逐字符扫描：跳过注释，收集含中文的字符串/模板字面量，模板里的 ${...} 归一成 {{pN}}
function collectLiterals(rel, src) {
  const found = []
  let i = 0
  let line = 1
  // 上一个「非空白、非注释」源码字符的下标。判断 `/` 是否为表达式位置时只看它，
  // 避免被紧邻的行注释正文（如 `// 以 YAML 指示符开头`）干扰。
  let lastSignificant = -1
  while (i < src.length) {
    const c = src[i]
    if (c === '\n') { line++; i++; continue }
    // 行注释：整段跳过，但不推进 lastSignificant（注释不是表达式的一部分）。
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue }
    // 块注释：同上。
    if (c === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++ }
      i += 2
      continue
    }
    // 正则字面量：必须整段跳过。否则 `/[#*`>]/g` 这类含反引号的正则会被误当成模板字符串起点，
    // 把文件剩余部分吞掉（electron/core/codebases.ts 的全部中文错误文案曾因此漏抽）。
    if (c === '/' && isRegexStart(src, lastSignificant)) {
      let j = i + 1
      let inClass = false
      while (j < src.length) {
        const d = src[j]
        if (d === '\\') { j += 2; continue }
        if (d === '\n') break
        if (d === '[') inClass = true
        else if (d === ']') inClass = false
        else if (d === '/' && !inClass) { j++; break }
        j++
      }
      while (j < src.length && /[a-z]/i.test(src[j])) j++
      i = j
      lastSignificant = i - 1
      continue
    }
    if (/\s/.test(c)) { i++; continue }
    if (c !== "'" && c !== '"' && c !== '`') { lastSignificant = i; i++; continue }
    const quote = c
    const start = i
    const startLine = line
    let j = i + 1
    let raw = ''
    while (j < src.length) {
      const d = src[j]
      if (d === '\\') { raw += d + (src[j + 1] ?? ''); j += 2; continue }
      if (quote === '`' && d === '$' && src[j + 1] === '{') {
        let depth = 1
        let k = j + 2
        while (k < src.length && depth > 0) {
          const e = src[k]
          if (e === '\\') { k += 2; continue }
          if (e === '{') depth++
          else if (e === '}') depth--
          else if (e === '\n') line++
          k++
        }
        raw += '\u0000SLOT\u0000'
        j = k
        continue
      }
      if (d === quote) { j++; break }
      if (d === '\n') line++
      raw += d
      j++
    }
    if (CJK.test(raw)) found.push({ rel, line: startLine, start, end: j, raw })
    i = j
    lastSignificant = i - 1
  }
  return found
}

// 判断 `/` 是正则字面量的起点：看「上一个非空白、非注释字符」，只有表达式位置才可能是正则。
// lastSignificant 由扫描器维护，不会落入注释正文，因此 `= // 注释\n /regex/` 也能识别。
function isRegexStart(src, lastSignificant) {
  if (lastSignificant == null || lastSignificant < 0) return true
  const prev = src[lastSignificant]
  // `=>` 箭头函数体可以直接是正则；TS 泛型/位运算的 `>` 后则可能是除号，必须区分。
  if (prev === '>') return lastSignificant > 0 && src[lastSignificant - 1] === '='
  if ('(,=:[!&|?{};+-*%~^'.includes(prev)) return true
  // `return /.../`、`typeof /.../` 这类关键字后的正则
  let word = ''
  let w = lastSignificant
  while (w >= 0 && /[A-Za-z]/.test(src[w])) { word = src[w] + word; w-- }
  return ['return', 'typeof', 'case', 'in', 'of', 'delete', 'void'].includes(word)
}

function skipWsBack(src, idx) {
  let k = idx - 1
  while (k >= 0 && /\s/.test(src[k])) k--
  return k
}

function identBack(src, idx) {
  let k = idx
  let ident = ''
  while (k >= 0 && /[A-Za-z0-9_$.:]/.test(src[k])) { ident = src[k] + ident; k-- }
  return { ident, start: k + 1 }
}

const THROW_CTORS = new Set(['Error', 'TypeError', 'RangeError'])
const ERROR_HELPERS = new Set(['bad', 'failurePlan', 'failureResult', 'reject', 'withCarry'])
const CUSTOM_ERROR_CTORS = new Set(['WorkflowPackageError', 'versionDiffError', 'LlmReviewUnavailableError'])
const ERROR_PROPS = new Set(['error', 'message', 'reason', 'syncError', 'warning'])

// `return \`...\`` 直接返回文案的错误类模块白名单；executor / artifact_query / workflow-md-generator
// 的同类字面量是「成功提示 / 报告正文」，不翻译。
const RETURN_MESSAGE_FILES = new Set([
  'electron/core/workflow-validate.ts',
  'electron/core/asset-write.ts',
  'electron/core/review-git.ts',
  'electron/core/review-sync.ts',
  'electron/source/desktop/workflowAssetSave.ts',
  'electron/source/desktop/task.ts',
])

// 依据字面量紧邻的语法位置归类（够用即可：宁可多抽，也不能漏掉错误字段）
export function classifyLiteral(src, lit) {
  const k = skipWsBack(src, lit.start)
  const ch = src[k]
  if (ch === '(') {
    const { ident } = identBack(src, skipWsBack(src, k))
    if (/^console\./.test(ident)) return 'log'
    if (THROW_CTORS.has(ident) || CUSTOM_ERROR_CTORS.has(ident)) return 'throw'
    if (ERROR_HELPERS.has(ident)) return 'ipc-error'
    // warnings.push('...')：随结果返回、在界面以 warning toast 展示
    if (ident === 'warnings.push') return 'warning'
    return 'other'
  }
  // `return \`...\`` 直接返回的文案：只在错误类模块里算错误文案（成功提示/报告正文按文件排除）
  const beforeLiteral = src.slice(Math.max(0, lit.start - 20), lit.start).replace(/\s+$/, '')
  if (/\breturn$/.test(beforeLiteral) && RETURN_MESSAGE_FILES.has(lit.rel)) return 'ipc-error'
  if (ch === ':') {
    const { ident, start } = identBack(src, skipWsBack(src, k))
    const p = skipWsBack(src, start)
    const isProperty = p >= 0 && (src[p] === '{' || src[p] === ',')
    if (isProperty && ERROR_PROPS.has(ident)) return ident === 'error' ? 'ipc-error' : ident
  }
  // `const cloneFailedMessage = \`...\``：赋给 message/error/reason 类变量的中文默认值同样是错误文案。
  // 只认「变量名带错误语义 + 直接赋值」这一种，避免把普通提示/正文常量算进来。
  const lineStart = src.lastIndexOf('\n', lit.start)
  const segment = src.slice(lineStart + 1, lit.start)
  const assigned = /(?:const|let|var)\s+(\w+)\s*=\s*$/.exec(segment)
  if (assigned && /(error|message|reason|warning|failed)/i.test(assigned[1])) return 'ipc-error'
  return 'other'
}

export function templateOf(raw) {
  const decoded = decodeEscapes(raw)
  let n = 0
  return decoded.replace(/\u0000SLOT\u0000/g, () => `{{p${++n}}}`)
}

export function loadAllowlist() {
  if (!fs.existsSync(ALLOWLIST_FILE)) return []
  return JSON.parse(fs.readFileSync(ALLOWLIST_FILE, 'utf8')).entries ?? []
}

/** 抽取 electron/** 下所有会被当作错误文案的中文字面量（去重后按模板文本聚合）。 */
export function collectMainErrorStrings({ root = ROOT } = {}) {
  const allowlist = loadAllowlist()
  const allowedKeys = new Set(allowlist.map((e) => `${e.file}::${e.text}`))
  const byTemplate = new Map()
  const excluded = new Map()

  for (const { abs, rel } of listSourceFiles(path.join(root, 'electron'))) {
    const src = fs.readFileSync(abs, 'utf8')
    for (const lit of collectLiterals(rel, src)) {
      const category = classifyLiteral(src, lit)
      const text = templateOf(lit.raw)
      if (!ERROR_CATEGORIES.has(category)) {
        excluded.set(category, (excluded.get(category) ?? 0) + 1)
        continue
      }
      if (allowedKeys.has(`${rel}::${text}`) || allowedKeys.has(`*::${text}`)) {
        excluded.set('allowlisted', (excluded.get('allowlisted') ?? 0) + 1)
        continue
      }
      const existing = byTemplate.get(text)
      if (existing) {
        existing.occurrences.push({ file: rel, line: lit.line, category })
        existing.categories.add(category)
        continue
      }
      byTemplate.set(text, {
        text,
        categories: new Set([category]),
        occurrences: [{ file: rel, line: lit.line, category }],
      })
    }
  }

  const entries = [...byTemplate.values()]
    .map((e) => ({
      text: e.text,
      categories: [...e.categories].sort(),
      occurrences: e.occurrences.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
    }))
    .sort((a, b) => a.occurrences[0].file.localeCompare(b.occurrences[0].file) || a.occurrences[0].line - b.occurrences[0].line)

  return { entries, excluded: Object.fromEntries([...excluded.entries()].sort()) }
}

const asCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
if (asCli) {
  const { entries, excluded } = collectMainErrorStrings()
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ count: entries.length, excluded, entries }, null, 2))
  } else {
    for (const e of entries) console.log(`${e.occurrences[0].file}:${e.occurrences[0].line}\t${e.text.replace(/\n/g, '\\n')}`)
    console.log(`\n共 ${entries.length} 条错误文案；未纳入分类的分布：${JSON.stringify(excluded)}`)
  }
}
