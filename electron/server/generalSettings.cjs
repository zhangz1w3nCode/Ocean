const fs = require('fs')
const path = require('path')

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// 深合并普通对象：调用方只传 { language } 时，existing 里的 webServerEnabled、
// reference.graphDepth 以及任何未知键都必须原样保留。
const mergeGeneralSettings = (base, patch) => {
  const result = isPlainObject(base) ? { ...base } : {}
  if (!isPlainObject(patch)) return result
  for (const [key, value] of Object.entries(patch)) {
    result[key] = isPlainObject(value) && isPlainObject(result[key])
      ? mergeGeneralSettings(result[key], value)
      : value
  }
  return result
}

const getGeneralSettingsPath = (projectPath) =>
  path.join(projectPath, '.ocean', 'setting', 'general.json')

const readGeneralSettings = (projectPath) => {
  const filePath = getGeneralSettingsPath(projectPath)
  if (!fs.existsSync(filePath)) return {}
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    // 形状损坏（数组/字符串/null）一律按空对象处理，语言读取会回落到 zh-CN。
    return isPlainObject(parsed) ? parsed : {}
  } catch (error) {
    console.error('读取通用设置失败:', error)
    return {}
  }
}

const writeGeneralSettings = (projectPath, settings) => {
  const settingDir = path.join(projectPath, '.ocean', 'setting')
  fs.mkdirSync(settingDir, { recursive: true })
  fs.writeFileSync(getGeneralSettingsPath(projectPath), JSON.stringify(settings, null, 2), 'utf-8')
}

const updateGeneralSettings = (projectPath, patch) => {
  const merged = mergeGeneralSettings(readGeneralSettings(projectPath), patch)
  writeGeneralSettings(projectPath, merged)
  return merged
}

module.exports = {
  mergeGeneralSettings,
  getGeneralSettingsPath,
  readGeneralSettings,
  writeGeneralSettings,
  updateGeneralSettings,
}
