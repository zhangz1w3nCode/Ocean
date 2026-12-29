// 项目级抽取设置（<root>/.ocean/setting/extract.json）。
//
// 与 anchors.json 一样属于项目设置，不是审核托管资产，不参与 reference doctor 的资产统计。
// 文件缺失、不可读、JSON 损坏或字段类型不对时一律回落内置默认值：
// 抽取命令是显式触发的，所以默认 enabled=true；真正调用前仍要求 .ocean/llm-config.json
// 能解析出 provider，否则 CLI 直接报错而不是静默跳过。
import fs from 'node:fs'
import path from 'node:path'

export interface ExtractConfig {
  enabled: boolean
  providerId: string
  model: string
  temperature: number
  maxTokens: number
  windowBefore: number
  windowAfter: number
  maxCandidatesPerRun: number
  /** 单条事件进入 prompt 的字符上限（头部 + 尾部 + 中间截断标记之和不超过此值）。 */
  maxEventChars: number
  /** 超限事件保留的头部字符数。 */
  headChars: number
  /** 超限事件保留的尾部字符数（错误/结论常在尾部）。 */
  tailChars: number
  /** 单个锚点窗口（截断后事件正文合计）的字符预算。 */
  maxWindowChars: number
  /** 单个锚点输入的粗估 token 上限；超限跳过该锚点、不调用模型。 */
  maxInputTokensEstimate: number
}

export const DEFAULT_EXTRACT_CONFIG: ExtractConfig = {
  enabled: true,
  providerId: '',
  model: '',
  temperature: 0,
  maxTokens: 1024,
  windowBefore: 3,
  windowAfter: 3,
  maxCandidatesPerRun: 5,
  maxEventChars: 8000,
  headChars: 6000,
  tailChars: 2000,
  maxWindowChars: 12000,
  maxInputTokensEstimate: 8000,
}

export function extractConfigPath(root: string): string {
  return path.join(root, '.ocean', 'setting', 'extract.json')
}

function intOrDefault(value: unknown, fallback: number, min: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) return fallback
  return value
}

/** 归一化外部配置：未知字段忽略，缺省/类型错误的字段回落默认值。 */
export function normalizeExtractConfig(input: unknown): ExtractConfig {
  const raw = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_EXTRACT_CONFIG.enabled,
    providerId: typeof raw.providerId === 'string' ? raw.providerId : DEFAULT_EXTRACT_CONFIG.providerId,
    model: typeof raw.model === 'string' ? raw.model : DEFAULT_EXTRACT_CONFIG.model,
    temperature: typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
      ? raw.temperature
      : DEFAULT_EXTRACT_CONFIG.temperature,
    maxTokens: intOrDefault(raw.maxTokens, DEFAULT_EXTRACT_CONFIG.maxTokens, 1),
    windowBefore: intOrDefault(raw.windowBefore, DEFAULT_EXTRACT_CONFIG.windowBefore, 0),
    windowAfter: intOrDefault(raw.windowAfter, DEFAULT_EXTRACT_CONFIG.windowAfter, 0),
    maxCandidatesPerRun: intOrDefault(raw.maxCandidatesPerRun, DEFAULT_EXTRACT_CONFIG.maxCandidatesPerRun, 1),
    maxEventChars: intOrDefault(raw.maxEventChars, DEFAULT_EXTRACT_CONFIG.maxEventChars, 1),
    headChars: intOrDefault(raw.headChars, DEFAULT_EXTRACT_CONFIG.headChars, 0),
    tailChars: intOrDefault(raw.tailChars, DEFAULT_EXTRACT_CONFIG.tailChars, 0),
    maxWindowChars: intOrDefault(raw.maxWindowChars, DEFAULT_EXTRACT_CONFIG.maxWindowChars, 1),
    maxInputTokensEstimate: intOrDefault(raw.maxInputTokensEstimate, DEFAULT_EXTRACT_CONFIG.maxInputTokensEstimate, 1),
  }
}

export function readExtractConfig(root: string): ExtractConfig {
  try {
    const file = extractConfigPath(root)
    if (!fs.existsSync(file)) return { ...DEFAULT_EXTRACT_CONFIG }
    return normalizeExtractConfig(JSON.parse(fs.readFileSync(file, 'utf-8')))
  } catch {
    return { ...DEFAULT_EXTRACT_CONFIG }
  }
}
