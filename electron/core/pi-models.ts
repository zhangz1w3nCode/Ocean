// 读取本机 pi 的模型配置（只读，绝不写回 pi 的任何文件）。
// 合并 ~/.pi/agent/{models.json, models-store.json, auth.json, settings.json}，
// 输出与 app 自带 LLMProvider 同构的对象，供「LLM 生成提交信息」直接使用。
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

export interface PiProviderInfo {
  // 'pi:<provider>'，落盘只存这个 id，不存密钥
  id: string
  name: string
  // 与 app 的 LLMProvider 同构（type 固定 custom → openai-compatible）
  type: 'custom'
  baseUrl: string
  apiKey: string
  api: string
  defaultModel: string
  availableModels: string[]
  // 是否为 ~/.pi/agent/settings.json 里的 defaultProvider（UI 未保存过配置时默认预选它）
  isDefault?: boolean
  isEnabled: true
  createdAt: string
  updatedAt: string
}

interface PiModelEntry {
  id?: string
  name?: string
  baseUrl?: string
}

interface PiModelsFile {
  providers?: Record<string, {
    baseUrl?: string
    api?: string
    apiKey?: string
    models?: PiModelEntry[]
  }>
}

interface PiModelsStoreFile {
  [provider: string]: {
    models?: PiModelEntry[]
    baseUrl?: string
    api?: string
    apiKey?: string
  }
}

interface PiAuthFile {
  [provider: string]: { type?: string; key?: string }
}

interface PiSettingsFile {
  defaultProvider?: string
  defaultModel?: string
}

function readJson<T>(file: string): T | null {
  try {
    if (!fs.existsSync(file)) return null
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T
  } catch {
    // 解析失败一律跳过该来源，不抛错
    return null
  }
}

interface Accumulated {
  baseUrl: string
  api: string
  apiKey: string
  models: string[]
}

export function listPiProviders(homeDir: string = os.homedir()): PiProviderInfo[] {
  const agentDir = path.join(homeDir, '.pi', 'agent')
  const modelsFile = readJson<PiModelsFile>(path.join(agentDir, 'models.json'))
  const storeFile = readJson<PiModelsStoreFile>(path.join(agentDir, 'models-store.json'))
  const authFile = readJson<PiAuthFile>(path.join(agentDir, 'auth.json'))
  const settings = readJson<PiSettingsFile>(path.join(agentDir, 'settings.json'))

  const merged = new Map<string, Accumulated>()
  const ensure = (name: string): Accumulated => {
    if (!merged.has(name)) merged.set(name, { baseUrl: '', api: '', apiKey: '', models: [] })
    return merged.get(name)!
  }

  for (const [name, cfg] of Object.entries(modelsFile?.providers || {})) {
    const entry = ensure(name)
    entry.baseUrl = cfg.baseUrl || entry.baseUrl
    entry.api = cfg.api || entry.api
    if (cfg.apiKey) entry.apiKey = cfg.apiKey
    for (const model of cfg.models || []) {
      const id = typeof model === 'string' ? model : model.id
      if (id && !entry.models.includes(id)) entry.models.push(id)
    }
  }

  for (const [name, cfg] of Object.entries(storeFile || {})) {
    if (!cfg || typeof cfg !== 'object') continue
    const entry = ensure(name)
    entry.baseUrl = entry.baseUrl || cfg.baseUrl || ''
    entry.api = entry.api || cfg.api || ''
    if (!entry.apiKey && cfg.apiKey) entry.apiKey = cfg.apiKey
    for (const model of cfg.models || []) {
      const id = typeof model === 'string' ? model : model.id
      if (id && !entry.models.includes(id)) entry.models.push(id)
      // models-store.json 里 baseUrl/api 记在模型条目上，缺 provider 级信息时取第一条
      if (typeof model === 'object' && model) {
        if (!entry.baseUrl && (model as { baseUrl?: string }).baseUrl) entry.baseUrl = (model as { baseUrl?: string }).baseUrl!
        if (!entry.api && (model as { api?: string }).api) entry.api = (model as { api?: string }).api!
      }
    }
  }

  const now = new Date().toISOString()
  const out: PiProviderInfo[] = []
  for (const [name, entry] of merged) {
    // 密钥：inline apiKey 优先，其次 auth.json 的 api_key
    const authEntries = authFile || {}
    const auth = authEntries[name]
    const apiKey = entry.apiKey || (auth && auth.type === 'api_key' ? auth.key || '' : '')
    if (!entry.baseUrl) continue
    const isDefault = settings?.defaultProvider === name
    out.push({
      id: `pi:${name}`,
      name: `pi · ${name}`,
      type: 'custom',
      baseUrl: entry.baseUrl,
      apiKey,
      api: entry.api || 'openai-completions',
      defaultModel: isDefault ? (settings?.defaultModel || '') : (entry.models[0] || ''),
      availableModels: entry.models,
      isDefault,
      isEnabled: true,
      createdAt: now,
      updatedAt: now,
    })
  }
  return out
}
