// ocean setting 命名空间：只读的项目级设置查询。
//
// 目前两个子命令：
//   llm [--provider <id|name>] [--json]  列出 .ocean/llm-config.json 的 provider 与模型
//   source                                查询当前资产来源（pi / claude / codex）
//
// source 与旧 asset-root 查询行为完全一致（同一份 resolveAssetDir + 同一种输出结构）。
import { resolveAssetDir } from '../../core/executor'
import { readLlmProviders, type LlmProviderConfig } from '../../core/llm-model-select'
import {
  printDataTable,
  printJson,
  printAction,
  strFlag,
  UsageError,
  type CliArgs,
} from './common'

/** `ocean setting llm` 文本输出的列（顺序即表头顺序）。 */
export const LLM_SETTING_HEADERS = ['PROVIDER', 'ID', 'DEFAULT', 'ENABLED', 'TEST', 'MODELS']

/** 文本输出的行（与表头一一对应）。 */
export function buildLlmSettingRows(providers: LlmProviderConfig[]): string[][] {
  return providers.map((provider) => [
    provider.name,
    provider.id,
    provider.defaultModel,
    provider.isEnabled ? 'yes' : 'no',
    provider.testStatus,
    provider.availableModels.join(', '),
  ])
}

export interface LlmSettingJsonEntry {
  id: string
  name: string
  type: string
  defaultModel: string
  isEnabled: boolean
  testStatus: string
  availableModels: string[]
}

/** `ocean setting llm --json` 的结构（与文本表格同源）。 */
export function llmSettingJson(providers: LlmProviderConfig[]): LlmSettingJsonEntry[] {
  return providers.map((provider) => ({
    id: provider.id,
    name: provider.name,
    type: provider.type,
    defaultModel: provider.defaultModel,
    isEnabled: provider.isEnabled,
    testStatus: provider.testStatus,
    availableModels: provider.availableModels,
  }))
}

/** 按 id 或 name 过滤（大小写不敏感）；filter 为空时返回全部。 */
export function filterLlmProviders(providers: LlmProviderConfig[], filter?: string): LlmProviderConfig[] {
  const token = (filter ?? '').trim()
  if (token === '') return providers
  const lowered = token.toLowerCase()
  return providers.filter((provider) =>
    provider.id === token
    || provider.name === token
    || provider.id.toLowerCase() === lowered
    || provider.name.toLowerCase() === lowered)
}

export interface AssetRootQuery {
  action: 'queried'
  'asset-root': string
}

/** source 子命令的输出对象；与旧 config asset-root 的 JSON 结构一致。 */
export function queryAssetRoot(root: string): AssetRootQuery {
  return { action: 'queried', 'asset-root': resolveAssetDir(root) }
}

function handleLlm(root: string, args: CliArgs): void {
  const providerFilter = strFlag('provider', args)
  const providers = filterLlmProviders(readLlmProviders(root), providerFilter)
  if (providerFilter !== undefined && providerFilter.trim() !== '' && providers.length === 0) {
    throw new UsageError(`未找到 provider: ${providerFilter}（可用：id 或 name）`)
  }
  if (args.flags.json) {
    printJson(llmSettingJson(providers))
    return
  }
  printDataTable(LLM_SETTING_HEADERS, buildLlmSettingRows(providers))
}

function handleSource(root: string, args: CliArgs): void {
  const result = queryAssetRoot(root)
  if (args.flags.json) {
    printJson(result)
    return
  }
  printAction(result.action, { 'asset-root': result['asset-root'] })
}

const SETTING_USAGE = `ocean setting — 项目级设置查询

用法:
  ocean setting llm [--provider <id|name>] [--json]    列出 .ocean/llm-config.json 的 provider 与模型
  ocean setting source                                  查询当前资产来源（pi、claude 或 codex）

flag:
  --provider <id|name>         llm 只显示指定 provider（id 或 name 均可）
  --json                       JSON 格式输出
  --root <path>                覆盖项目根目录

说明:
  source 查询当前资产来源（.ocean/asset-root.json），输出 { action, asset-root }。`

export function settingHelp(): string {
  return SETTING_USAGE
}

export function handleSetting(root: string, args: CliArgs): void {
  switch (args.subcommand) {
    case 'llm':
      handleLlm(root, args)
      break
    case 'source':
      handleSource(root, args)
      break
    default:
      throw new UsageError(
        `未知的 setting 子命令: ${args.subcommand || '(缺少)'}\n可用：llm | source\n运行 'ocean setting --help' 查看详细用法。`,
      )
  }
}
