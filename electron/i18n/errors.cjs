// 主进程错误文案本地化：把 core / source-desktop / server 产生的中文错误，
// 在「离开主进程之前」的一次性 choke point 里翻成目标语言。
//
// 设计要点（对应 PR 描述里的 choke point 结论）：
// - 100 个 ipcMain.handle（launch.cjs 97 + webServerHost 3）与网页端 http.cjs 都走同一张 handler 表；
//   这里在注册处包一层，只改结果里的 error / message / syncError / warnings[]，不动 handler 内部逻辑，
//   因此不影响 success 标志、返回值形状与重试行为，界面侧（toast / inline / i18n 插值）全部自动受益。
// - 字典是源码中文原文的快照（errors/zh.json）+ 英文映射（errors/en.json），由
//   scripts/i18n/build-main-error-dictionaries.mjs 生成，完整性由 electron/i18n/errors.test.ts 守住。
// - 未匹配：原样透出，开发环境 console.warn（便于补词），绝不抛错、绝不吞掉。
// - zh-CN（以及任何非 en-US 值）原样返回，保证中文项目文案逐字节不变。
const zhMessages = require('./errors/zh.json').messages
const enMessages = require('./errors/en.json').messages
const fragments = require('./errors/fragments.json').fragments

const TARGET_LANGUAGE = 'en-US'
const TRANSLATABLE_FIELDS = ['error', 'message', 'syncError']
// push 事件（webContents.send / SSE）里可能到达界面的文案字段
const PUSH_TRANSLATABLE_FIELDS = ['error', 'message', 'result']
const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

// 结果可能被 String(error) 包成 "Error: xxx"；Electron 抛异常还会再包一层
// "Error invoking remote method 'x': Error: xxx"。逐层剥掉后再匹配。
const ERROR_PREFIXES = [
  /^Error invoking remote method '[^']*':\s*/,
  /^[A-Za-z]*(?:Error|Exception):\s*/,
]

const PLACEHOLDER = /\{\{(p\d+)\}\}/g

// 单条文案的匹配上限：超过直接不翻译（保证线性匹配的总耗时有上界）。
// 现实错误文案远小于该值；超长串多为内嵌文件内容/响应体，模板本就不会命中。
const MAX_MATCH_LENGTH = 16 * 1024

/**
 * 把中文模板编译成「字面段 + 占位符」结构。
 * 不再生成 `.*?` 懒匹配正则：多占位符 + 分隔符重复会让锚定正则回溯爆炸（2.4KB→秒级）。
 * 这里改由 matchCompiled 线性扫描，无任何可回溯量词。
 */
function compileTemplate(template) {
  const segments = []
  const names = []
  let last = 0
  for (const match of template.matchAll(PLACEHOLDER)) {
    segments.push(template.slice(last, match.index))
    names.push(match[1])
    last = match.index + match[0].length
  }
  segments.push(template.slice(last))
  // 模板本身以空白结尾（如带 "\n"）时按原样收尾，否则容忍消息尾部空白/换行
  return { segments, names, trailingWhitespaceTolerant: !/\s$/.test(template) }
}

const isWhitespaceChar = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v'

const isWhitespaceOnly = (value) => {
  for (let i = 0; i < value.length; i++) {
    if (!isWhitespaceChar(value[i])) return false
  }
  return true
}

/**
 * 线性匹配单个已编译模板；命中返回 { [pN]: 原文 }，未命中返回 null。
 * - 首段锚定开头，末段锚定结尾（末段若为空则可吞掉尾部内容，尾部空白按模板是否以空白结尾容忍）。
 * - 中间段用 indexOf 顺序左匹配，段数 = 占位符数 + 1（最多个位数），无嵌套量词、无回溯。
 */
function matchCompiled(entry, candidate) {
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
  let end = candidate.length
  if (trailingWhitespaceTolerant) {
    while (end > first.length && isWhitespaceChar(candidate[end - 1])) end--
  }
  if (last) {
    const lastStart = end - last.length
    if (lastStart < first.length) return null
    if (!candidate.startsWith(last, lastStart)) return null
    end = lastStart
  }
  const values = {}
  let pos = first.length
  for (let i = 1; i <= names.length; i++) {
    if (i === names.length) {
      if (end < pos) return null
      values[names[i - 1]] = candidate.slice(pos, end)
      break
    }
    const sep = segments[i]
    const idx = candidate.indexOf(sep, pos)
    if (idx < 0 || idx > end) return null
    values[names[i - 1]] = candidate.slice(pos, idx)
    pos = idx + sep.length
  }
  return values
}

let compiledCache = null

function compiledEntries() {
  if (compiledCache) return compiledCache
  compiledCache = Object.entries(zhMessages)
    .map(([id, zh]) => ({
      id,
      zh,
      en: enMessages[id],
      // 静态前缀越长越先试，减少泛化模板抢匹配
      staticLength: zh.replace(PLACEHOLDER, '').length,
      ...compileTemplate(zh),
    }))
    .filter((entry) => typeof entry.en === 'string' && entry.en.length > 0)
    .sort((a, b) => b.staticLength - a.staticLength)
  return compiledCache
}

// 参数值本身可能也是中文（片段常量 / 嵌套的其它错误文案），精确匹配后再翻一层。
function translateValue(value, depth) {
  if (typeof value !== 'string' || value.length === 0) return value
  if (typeof fragments[value] === 'string') return fragments[value]
  if (depth >= 3) return value
  const nested = matchMessage(value, depth + 1)
  return nested === null ? value : nested
}

function interpolate(template, groups, depth = 0) {
  const text = template.replace(PLACEHOLDER, (raw, name) => {
    const value = groups ? groups[name] : undefined
    return value === undefined ? raw : translateValue(value, depth)
  })
  // 参数为空时会留下连续空格（如 "Invalid asset name: " + ""），收敛成单个空格
  return text.replace(/ {2,}/g, ' ')
}

/** 单个候选串的匹配；命中返回英文，未命中返回 null。 */
function matchMessage(message, depth = 0) {
  if (typeof message !== 'string' || message.length === 0) return null
  // 长度上限：超长输入不做匹配（线性匹配也需要上界，避免超长串放大总耗时）
  if (message.length > MAX_MATCH_LENGTH) return null
  // 先按原文匹配（模板可能自带 "\n"），再按裁剪后的文本匹配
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

/**
 * 翻译一条错误文案。
 * @param {string} message 原始文案
 * @param {'en-US'|'zh-CN'|string} language 当前语言
 * @param {{onMissing?: (message: string) => void}} [options]
 */
function localizeMessage(message, language, options = {}) {
  if (typeof message !== 'string' || message.length === 0) return message
  if (language !== TARGET_LANGUAGE) return message
  const translated = matchMessage(message)
  if (translated !== null) return translated
  if (CJK.test(message) && typeof options.onMissing === 'function') options.onMissing(message)
  return message
}

/** 只改 error / message / syncError / warnings[]，其余字段原样保留；无变化时返回原对象。 */
function localizeResult(result, language, options = {}) {
  if (language !== TARGET_LANGUAGE) return result
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result
  let out = result
  for (const field of TRANSLATABLE_FIELDS) {
    const value = result[field]
    if (typeof value !== 'string' || value.length === 0) continue
    const translated = localizeMessage(value, language, options)
    if (translated === value) continue
    if (out === result) out = { ...result }
    out[field] = translated
  }
  if (Array.isArray(result.warnings) && result.warnings.length > 0) {
    let changed = false
    const warnings = result.warnings.map((warning) => {
      const translated = localizeMessage(warning, language, options)
      if (translated !== warning) changed = true
      return translated
    })
    if (changed) {
      if (out === result) out = { ...result }
      out.warnings = warnings
    }
  }
  return out
}

/**
 * 翻译推送事件（agent-loop-event 等绕过 ipcMain.handle 的 webContents.send 通道）。
 * 只翻译 event.data 里的 error / message / result，其余字段原样保留；非 en 原样返回。
 * 命中字典的固定文案会被翻译，模型自由输出等未命中内容按原文透出（不会误翻）。
 */
function localizePushEvent(event, language, options = {}) {
  if (language !== TARGET_LANGUAGE) return event
  if (!event || typeof event !== 'object' || Array.isArray(event)) return event
  const data = event.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) return event
  let nextEvent = event
  let nextData = data
  for (const field of PUSH_TRANSLATABLE_FIELDS) {
    const value = data[field]
    if (typeof value !== 'string' || value.length === 0) continue
    const translated = localizeMessage(value, language, options)
    if (translated === value) continue
    if (nextData === data) nextData = { ...data }
    if (nextEvent === event) nextEvent = { ...event }
    nextData[field] = translated
  }
  if (nextEvent !== event) nextEvent.data = nextData
  return nextEvent
}

/** 抛出的异常：就地改 message 后原样抛出，保持堆栈、错误类型与 reject 语义不变。 */
function localizeThrown(error, language, options = {}) {
  if (language !== TARGET_LANGUAGE || !error || typeof error !== 'object') return error
  if (typeof error.message !== 'string' || error.message.length === 0) return error
  const translated = localizeMessage(error.message, language, options)
  if (translated !== error.message) error.message = translated
  return error
}

/**
 * 包装 ipcMain.handle：返回值与异常都在这里过一遍字典。
 * 必须在任何业务模块注册 handler 之前调用（webServerHost.cjs 在 require 时就会注册）。
 */
function installIpcErrorLocalization(ipcMain, options = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    throw new Error('installIpcErrorLocalization: ipcMain.handle is required')
  }
  if (ipcMain.__oceanErrorI18nInstalled) return false
  const originalHandle = ipcMain.handle
  const getLanguage = typeof options.getLanguage === 'function' ? options.getLanguage : () => 'zh-CN'
  const isDev = options.isDev !== false
  const warn = typeof options.warn === 'function' ? options.warn : (line) => console.warn(line)

  const onMissing = (message) => {
    if (!isDev) return
    warn(`[i18n] 未匹配的主进程错误文案（原样透出）：${JSON.stringify(message)}`)
  }

  const patchedHandle = function (channel, listener) {
    if (typeof listener !== 'function') return originalHandle.call(this, channel, listener)
    const wrapped = async (event, ...args) => {
      let language
      try {
        language = getLanguage()
      } catch {
        language = 'zh-CN'
      }
      if (language !== TARGET_LANGUAGE) return listener(event, ...args)
      try {
        return localizeResult(await listener(event, ...args), language, { onMissing })
      } catch (error) {
        throw localizeThrown(error, language, { onMissing })
      }
    }
    return originalHandle.call(this, channel, wrapped)
  }
  ipcMain.handle = patchedHandle
  if (ipcMain.handle !== patchedHandle) {
    // Electron 的 ipcMain 是实例对象，正常可写；被冻结/代理时要显式失败，
    // 避免「以为装上了、其实没生效」这种静默漏翻。
    throw new Error('installIpcErrorLocalization: ipcMain.handle 不可写，无法安装错误文案映射')
  }
  Object.defineProperty(ipcMain, '__oceanErrorI18nInstalled', { value: true, enumerable: false, configurable: true })
  return true
}

module.exports = {
  TARGET_LANGUAGE,
  TRANSLATABLE_FIELDS,
  PUSH_TRANSLATABLE_FIELDS,
  hasChinese: (value) => typeof value === 'string' && CJK.test(value),
  interpolate,
  installIpcErrorLocalization,
  localizeMessage,
  localizePushEvent,
  localizeResult,
  localizeThrown,
  matchMessage,
  MAX_MATCH_LENGTH,
  __resetCompiledCache: () => { compiledCache = null },
}
