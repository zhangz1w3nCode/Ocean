// 抽取模型选择：把「用哪个 provider / 哪个模型」的解析规则收在一处。
//
// 优先级（高 → 低）：
//   1. --model 命令行
//   2. 评测定义里的 model（PR9 预留；本模块接受 task* 入参，CLI 暂不接线）
//   3. .ocean/setting/extract.json 的 providerId / model
//   4. .ocean/llm-config.json 的默认 provider 的 defaultModel
//
// 约定：
// - provider 名与 id 都接受；模型名必须在 provider 的 availableModels 里（或等于其 defaultModel）。
// - 裸模型名必须只命中一个 provider；命中多个时报错要求带 provider/ 前缀。
// - 不做静默回落：显式指定的模型/ provider 不认识就报错（ModelSelectError），不退回默认。
// - 错误信息统一带 `输入 ocean setting llm 查看可用模型` 提示，并在其后列出相关 provider 的 availableModels。
import * as fs from 'node:fs'
import * as path from 'node:path'

/** 错误提示里必须出现的固定引导语（评测/测试按此断言）。 */
export const MODEL_HINT = '输入 ocean setting llm 查看可用模型'

/** 模型来源；task 预留给 PR9（评测定义里的 model），CLI 目前不会产出 task。 */
export type ModelSource = 'cli' | 'task' | 'setting' | 'default'

/** .ocean/llm-config.json 中单个 provider 的只读投影（不含密钥外的其它字段）。 */
export interface LlmProviderConfig {
  id: string
  name: string
  type: string
  baseUrl: string
  apiKey: string
  defaultModel: string
  availableModels: string[]
  isEnabled: boolean
  testStatus: string
}

export interface ModelSelection {
  source: ModelSource
  provider: LlmProviderConfig
  model: string
  /** 该 provider 配置里的 defaultModel，用于「本次使用 X（配置默认 Y）」提示。 */
  defaultModel: string
}

/** 模型选择失败：CLI 层需要把它映射成用法错误（exit 2）。 */
export class ModelSelectError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ModelSelectError'
  }
}

export interface SelectModelRequest {
  /** 命令行 --model 原值（未提供时为 undefined）。 */
  cliModel?: string
  /** 评测定义里的 provider / model（PR9 预留）。 */
  taskProviderId?: string
  taskModel?: string
  /** .ocean/setting/extract.json 的 providerId / model。 */
  settingProviderId?: string
  settingModel?: string
}

export function llmConfigPath(root: string): string {
  return path.join(root, '.ocean', 'llm-config.json')
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() !== '' && !out.includes(item)) out.push(item)
  }
  return out
}

/** 读取 .ocean/llm-config.json 的 provider 列表；文件缺失/损坏一律返回空数组（调用方按「无 provider」处理）。 */
export function readLlmProviders(root: string): LlmProviderConfig[] {
  let raw: unknown
  try {
    const file = llmConfigPath(root)
    if (!fs.existsSync(file)) return []
    raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch {
    return []
  }
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { providers?: unknown }).providers)
    ? ((raw as { providers: unknown[] }).providers)
    : []
  const out: LlmProviderConfig[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const p = entry as Record<string, unknown>
    out.push({
      id: asString(p.id),
      name: asString(p.name),
      type: asString(p.type),
      baseUrl: asString(p.baseUrl),
      apiKey: asString(p.apiKey),
      defaultModel: asString(p.defaultModel),
      availableModels: asStringArray(p.availableModels),
      isEnabled: p.isEnabled !== false,
      testStatus: asString(p.testStatus),
    })
  }
  return out
}

function providerLabel(provider: LlmProviderConfig): string {
  if (provider.name && provider.id) return `${provider.name}(${provider.id})`
  return provider.name || provider.id || '(未命名 provider)'
}

function modelsLine(provider: LlmProviderConfig): string {
  const label = provider.name || provider.id || '(未命名 provider)'
  const models = provider.availableModels.length > 0 ? provider.availableModels.join(', ') : '(无可用模型)'
  return `${label} 可用模型: ${models}`
}

function modelExists(provider: LlmProviderConfig, model: string): boolean {
  return provider.availableModels.includes(model) || provider.defaultModel === model
}

function matchesProviderToken(provider: LlmProviderConfig, token: string): boolean {
  const lowered = token.toLowerCase()
  return provider.id === token
    || provider.name === token
    || provider.id.toLowerCase() === lowered
    || provider.name.toLowerCase() === lowered
}

function resolveProviderToken(providers: LlmProviderConfig[], token: string): LlmProviderConfig {
  const matched = providers.filter((provider) => matchesProviderToken(provider, token))
  if (matched.length === 0) {
    const available = providers.map(providerLabel).join(', ') || '(无)'
    const models = providers.map(modelsLine).join('\n')
    throw new ModelSelectError(
      `未知 provider: ${token}\n${MODEL_HINT}\n可用 provider: ${available}${models ? `\n${models}` : ''}`,
    )
  }
  if (matched.length > 1) {
    const labels = matched.map(providerLabel).join(', ')
    throw new ModelSelectError(
      `provider 名 ${token} 命中多个 provider（${labels}）；请改用 provider id\n${MODEL_HINT}`,
    )
  }
  return matched[0]
}

function unknownModelInProvider(provider: LlmProviderConfig, model: string): ModelSelectError {
  return new ModelSelectError(
    `未知模型: ${model}（provider ${provider.name || provider.id}）\n${MODEL_HINT}\n${modelsLine(provider)}`,
  )
}

function resolveQualified(
  providers: LlmProviderConfig[],
  providerToken: string,
  modelToken: string,
): { provider: LlmProviderConfig; model: string } {
  const provider = resolveProviderToken(providers, providerToken)
  if (modelToken === '') {
    throw new ModelSelectError(
      `--model 缺少模型名（形如 ${providerToken}/<model>）\n${MODEL_HINT}\n${modelsLine(provider)}`,
    )
  }
  if (!modelExists(provider, modelToken)) throw unknownModelInProvider(provider, modelToken)
  return { provider, model: modelToken }
}

function resolveBare(
  providers: LlmProviderConfig[],
  model: string,
): { provider: LlmProviderConfig; model: string } {
  const matched = providers.filter((provider) => modelExists(provider, model))
  if (matched.length === 0) {
    const models = providers.map(modelsLine).join('\n')
    throw new ModelSelectError(
      `未知模型: ${model}\n${MODEL_HINT}${models ? `\n${models}` : ''}`,
    )
  }
  if (matched.length > 1) {
    const labels = matched.map(providerLabel).join('、')
    const models = matched.map(modelsLine).join('\n')
    throw new ModelSelectError(
      `裸模型名 ${model} 命中多个 provider（${labels}）；请使用 <provider>/<model> 前缀指定\n${MODEL_HINT}\n${models}`,
    )
  }
  return { provider: matched[0], model }
}

function resolveSpec(
  providers: LlmProviderConfig[],
  spec: string,
): { provider: LlmProviderConfig; model: string } {
  const trimmed = spec.trim()
  if (trimmed === '') {
    throw new ModelSelectError(`--model 缺少值\n${MODEL_HINT}`)
  }
  const slash = trimmed.indexOf('/')
  if (slash >= 0) {
    const providerToken = trimmed.slice(0, slash).trim()
    const modelToken = trimmed.slice(slash + 1).trim()
    return resolveQualified(providers, providerToken, modelToken)
  }
  return resolveBare(providers, trimmed)
}

function resolveProviderImpliedModels(
  providers: LlmProviderConfig[],
  providerToken: string,
  modelToken: string,
): { provider: LlmProviderConfig; model: string } {
  if (providerToken !== '') {
    const provider = resolveProviderToken(providers, providerToken)
    const model = modelToken !== '' ? modelToken : provider.defaultModel
    if (model === '') {
      throw new ModelSelectError(
        `provider ${provider.name || provider.id} 未配置 defaultModel，请显式指定模型\n${MODEL_HINT}\n${modelsLine(provider)}`,
      )
    }
    if (!modelExists(provider, model)) throw unknownModelInProvider(provider, model)
    return { provider, model }
  }
  return resolveBare(providers, modelToken)
}

function fromResolved(
  source: ModelSource,
  resolved: { provider: LlmProviderConfig; model: string },
): ModelSelection {
  return {
    source,
    provider: resolved.provider,
    model: resolved.model,
    defaultModel: resolved.provider.defaultModel,
  }
}

function defaultSelection(providers: LlmProviderConfig[]): ModelSelection {
  // 与 GUI / 审核保持一致：默认 provider = 第一个启用的 provider（都未启用时用第一个）。
  const provider = providers.find((entry) => entry.isEnabled) ?? providers[0]
  const model = provider.defaultModel.trim() !== ''
    ? provider.defaultModel
    : (provider.availableModels[0] ?? '')
  if (model === '') {
    throw new ModelSelectError(
      `provider ${provider.name || provider.id} 未配置 defaultModel，请在 .ocean/llm-config.json 设置或使用 --model\n${MODEL_HINT}\n${modelsLine(provider)}`,
    )
  }
  return { source: 'default', provider, model, defaultModel: provider.defaultModel }
}

/**
 * 按四档优先级解析本次抽取要用的模型。没有任何 provider 时报错（提示检查 llm-config）。
 * 调用方读到返回值的 source 后，可据此写入 batch.model.source 并打印「本次使用 …」提示。
 */
export function selectModel(root: string, request: SelectModelRequest = {}): ModelSelection {
  const providers = readLlmProviders(root)
  if (providers.length === 0) {
    throw new ModelSelectError(
      `未找到可用的 LLM provider：请检查 .ocean/llm-config.json\n${MODEL_HINT}`,
    )
  }

  // 1. --model 命令行
  if (typeof request.cliModel === 'string') {
    return fromResolved('cli', resolveSpec(providers, request.cliModel))
  }

  // 2. 评测定义里的 model（PR9 预留）
  const taskProviderId = (request.taskProviderId ?? '').trim()
  const taskModel = (request.taskModel ?? '').trim()
  if (taskProviderId !== '' || taskModel !== '') {
    return fromResolved('task', resolveProviderImpliedModels(providers, taskProviderId, taskModel))
  }

  // 3. .ocean/setting/extract.json
  const settingProviderId = (request.settingProviderId ?? '').trim()
  const settingModel = (request.settingModel ?? '').trim()
  if (settingProviderId !== '' || settingModel !== '') {
    return fromResolved('setting', resolveProviderImpliedModels(providers, settingProviderId, settingModel))
  }

  // 4. .ocean/llm-config.json 的默认 model
  return defaultSelection(providers)
}
