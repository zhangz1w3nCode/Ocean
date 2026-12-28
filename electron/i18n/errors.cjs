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
const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

// 结果可能被 String(error) 包成 "Error: xxx"；Electron 抛异常还会再包一层
// "Error invoking remote method 'x': Error: xxx"。逐层剥掉后再匹配。
const ERROR_PREFIXES = [
  /^Error invoking remote method '[^']*':\s*/,
  /^[A-Za-z]*(?:Error|Exception):\s*/,
]

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const PLACEHOLDER = /\{\{(p\d+)\}\}/g

/** 把中文模板编译成锚定正则：{{pN}} → 命名捕获组；模板按字面匹配，只容忍消息首尾空白。 */
function compileTemplate(template) {
  let pattern = ''
  let last = 0
  for (const match of template.matchAll(PLACEHOLDER)) {
    pattern += escapeRegExp(template.slice(last, match.index))
    pattern += `(?<${match[1]}>[\\s\\S]*?)`
    last = match.index + match[0].length
  }
  pattern += escapeRegExp(template.slice(last))
  // 模板本身以空白结尾（如带 "\n"）时按原样收尾，否则容忍消息尾部的空白/换行
  const tail = /\s$/.test(template) ? '$' : '\\s*$'
  return { regex: new RegExp(`^${pattern}${tail}`) }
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
      const hit = entry.regex.exec(candidate)
      if (hit) return interpolate(entry.en, hit.groups, depth)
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
  hasChinese: (value) => typeof value === 'string' && CJK.test(value),
  interpolate,
  installIpcErrorLocalization,
  localizeMessage,
  localizeResult,
  localizeThrown,
  matchMessage,
  __resetCompiledCache: () => { compiledCache = null },
}
