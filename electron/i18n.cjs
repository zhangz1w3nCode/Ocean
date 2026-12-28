// Electron 主进程小型 i18n：只覆盖主进程自己构造的用户可见文案（原生对话框参数、
// handler 级错误/提示、CLI 安装/检测提示）。与渲染层 src/i18n 完全分离，互不影响。
// 语言解析：显式值 > 当前项目 .ocean/setting/general.json 的 language > 缺省 zh-CN。
const DEFAULT_LANGUAGE = 'zh-CN'
const SUPPORTED_LANGUAGES = ['zh-CN', 'en-US']

const dictionaries = {
  'zh-CN': require('./i18n/zh-CN.json'),
  'en-US': require('./i18n/en-US.json'),
}

const isSupportedLanguage = (value) =>
  typeof value === 'string' && SUPPORTED_LANGUAGES.includes(value)

// 缺失/非法一律回落默认中文（语义与渲染层 src/i18n/index.ts 的 normalizeLanguage 一致）
const normalizeLanguage = (value) => (isSupportedLanguage(value) ? value : DEFAULT_LANGUAGE)

const getByPath = (source, key) => {
  if (!source || typeof key !== 'string') return undefined
  let cursor = source
  for (const part of key.split('.')) {
    if (cursor == null || typeof cursor !== 'object') return undefined
    cursor = cursor[part]
  }
  return cursor
}

// 占位符使用双花括号 {{name}}，避免与文案里的单花括号（如 "{ kind, name }"）冲突。
const interpolate = (template, params) => {
  if (typeof template !== 'string' || !params) return template
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, name) => {
    const value = getByPath(params, name)
    return value === undefined || value === null ? match : String(value)
  })
}

/**
 * 按语言查表并插值。
 * - 目标语言缺失该 key 时回落 zh-CN；两者都没有则返回 key 本身（便于排查漏词）。
 * - lang 非法/缺失时按 zh-CN 处理。
 */
const tMain = (key, lang, params) => {
  const language = normalizeLanguage(lang)
  const primary = getByPath(dictionaries[language], key)
  const template = typeof primary === 'string'
    ? primary
    : (typeof getByPath(dictionaries[DEFAULT_LANGUAGE], key) === 'string'
        ? getByPath(dictionaries[DEFAULT_LANGUAGE], key)
        : key)
  return interpolate(template, params)
}

/**
 * 解析主进程当前语言。
 * @param {object} [options]
 * @param {unknown} [options.explicitLang] 请求上下文里已有的显式语言（优先）
 * @param {object|null} [options.appConfig] 已读取的 app 配置（lastProjectPath 定位项目，lastLanguage 作冷启动回落）
 * @param {(projectPath: string) => object} [options.readGeneralSettings] 读取项目 general.json
 * @returns {'zh-CN'|'en-US'}
 */
const resolveLanguage = ({ explicitLang, appConfig, readGeneralSettings } = {}) => {
  // 1) 显式语言：只有合法值才采用，非法值继续走项目文件/缺省。
  if (isSupportedLanguage(explicitLang)) return explicitLang
  // 2) 当前项目 general.json 的 language。
  const lastProjectPath = appConfig && typeof appConfig.lastProjectPath === 'string'
    ? appConfig.lastProjectPath
    : null
  if (lastProjectPath && typeof readGeneralSettings === 'function') {
    try {
      const settings = readGeneralSettings(lastProjectPath)
      if (settings && isSupportedLanguage(settings.language)) return settings.language
    } catch {
      // 文件损坏/读取异常：忽略，继续走 lastLanguage/缺省。
    }
  }
  // 3) AppConfig.lastLanguage：无当前项目或项目没有语言记录时的冷启动回落，与渲染层 resolveStartupLanguage 一致。
  if (appConfig && isSupportedLanguage(appConfig.lastLanguage)) return appConfig.lastLanguage
  // 4) 缺省中文。
  return DEFAULT_LANGUAGE
}

module.exports = {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
  dictionaries,
  isSupportedLanguage,
  normalizeLanguage,
  tMain,
  resolveLanguage,
}
