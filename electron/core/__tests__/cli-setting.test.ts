import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import { resolveAssetDir } from '../executor'
import {
  LLM_SETTING_HEADERS,
  buildLlmSettingRows,
  filterLlmProviders,
  llmSettingJson,
  queryAssetRoot,
} from '../../source/cli/setting'
import { type LlmProviderConfig } from '../llm-model-select'

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)

let root: string

const PROVIDERS: LlmProviderConfig[] = [
  {
    id: 'provider-1787850189137',
    name: 'Bailian',
    type: 'openai',
    baseUrl: 'https://example/v1',
    apiKey: 'sk-x',
    defaultModel: 'qwen3.6-flash',
    availableModels: ['deepseek-v4-flash', 'qwen3.8-flash', 'qwen3.6-flash'],
    isEnabled: true,
    testStatus: 'success',
  },
  {
    id: 'provider-off',
    name: 'OffProvider',
    type: 'anthropic',
    baseUrl: 'https://off.example',
    apiKey: 'sk-y',
    defaultModel: 'off-model',
    availableModels: ['off-model'],
    isEnabled: false,
    testStatus: '',
  },
]

function writeProject(): void {
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  fs.writeFileSync(path.join(root, '.ocean', 'asset-root.json'), JSON.stringify({ assetRoot: 'pi' }))
  fs.writeFileSync(
    path.join(root, '.ocean', 'llm-config.json'),
    JSON.stringify({ providers: PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      type: p.type,
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      defaultModel: p.defaultModel,
      availableModels: p.availableModels,
      isEnabled: p.isEnabled,
      testStatus: p.testStatus,
    })) }, null, 2),
  )
}

function run(args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: root,
    encoding: 'utf-8',
    input: '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-setting-'))
  writeProject()
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('setting llm：文本与 JSON 同源', () => {
  it('文本表头与行内容', () => {
    expect(LLM_SETTING_HEADERS).toEqual(['PROVIDER', 'ID', 'DEFAULT', 'ENABLED', 'TEST', 'MODELS'])
    const rows = buildLlmSettingRows(PROVIDERS)
    expect(rows[0]).toEqual([
      'Bailian',
      'provider-1787850189137',
      'qwen3.6-flash',
      'yes',
      'success',
      'deepseek-v4-flash, qwen3.8-flash, qwen3.6-flash',
    ])
    expect(rows[1][3]).toBe('no')
  })

  it('JSON 结构与规格一致', () => {
    expect(llmSettingJson(PROVIDERS)).toEqual([
      {
        id: 'provider-1787850189137',
        name: 'Bailian',
        type: 'openai',
        defaultModel: 'qwen3.6-flash',
        isEnabled: true,
        testStatus: 'success',
        availableModels: ['deepseek-v4-flash', 'qwen3.8-flash', 'qwen3.6-flash'],
      },
      {
        id: 'provider-off',
        name: 'OffProvider',
        type: 'anthropic',
        defaultModel: 'off-model',
        isEnabled: false,
        testStatus: '',
        availableModels: ['off-model'],
      },
    ])
  })

  it('--provider 按 id 或 name 过滤（大小写不敏感）', () => {
    expect(filterLlmProviders(PROVIDERS, 'Bailian').map((p) => p.id)).toEqual(['provider-1787850189137'])
    expect(filterLlmProviders(PROVIDERS, 'bailian').map((p) => p.id)).toEqual(['provider-1787850189137'])
    expect(filterLlmProviders(PROVIDERS, 'provider-off').map((p) => p.id)).toEqual(['provider-off'])
    expect(filterLlmProviders(PROVIDERS, '').length).toBe(2)
  })
})

describe('setting source：与旧 asset-root 输出同构', () => {
  it('queryAssetRoot 输出 { action, asset-root }，无额外弃用字段', () => {
    const result = queryAssetRoot(root)
    expect(result).toEqual({ action: 'queried', 'asset-root': resolveAssetDir(root) })
    expect(Object.keys(result)).toEqual(['action', 'asset-root'])
    expect(result['asset-root']).toBe('.pi')
  })

  it('缺 asset-root.json 时回退 .claude（行为照搬）', () => {
    fs.rmSync(path.join(root, '.ocean', 'asset-root.json'), { force: true })
    expect(queryAssetRoot(root)['asset-root']).toBe('.claude')
  })
})

describe('CLI 子进程：config 已删除，setting 是唯一入口', () => {
  it('ocean --help 不再出现 config', () => {
    if (!CLI_EXISTS) return
    const help = run(['--help'])
    expect(help.code).toBe(0)
    expect(/config/i.test(help.stdout)).toBe(false)
    expect(help.stdout).toContain('setting')
  })

  it('ocean config asset-root 是未知命名空间（exit 非 0）', () => {
    if (!CLI_EXISTS) return
    const result = run(['--root', root, 'config', 'asset-root'])
    expect(result.code).not.toBe(0)
  })

  it('ocean setting source --json 与旧 asset-root 结构一致', () => {
    if (!CLI_EXISTS) return
    const result = run(['--root', root, 'setting', 'source', '--json'])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ action: 'queried', 'asset-root': '.pi' })
  })

  it('ocean setting llm --json 与 llm-config.json 实际内容对照', () => {
    if (!CLI_EXISTS) return
    const result = run(['--root', root, 'setting', 'llm', '--json'])
    expect(result.code).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.map((p: { id: string }) => p.id)).toEqual(['provider-1787850189137', 'provider-off'])
    expect(parsed[0].availableModels).toEqual(['deepseek-v4-flash', 'qwen3.8-flash', 'qwen3.6-flash'])
  })

  it('ocean setting llm 文本包含表头', () => {
    if (!CLI_EXISTS) return
    const result = run(['--root', root, 'setting', 'llm'])
    expect(result.code).toBe(0)
    for (const header of LLM_SETTING_HEADERS) expect(result.stdout).toContain(header)
    expect(result.stdout).toContain('Bailian')
  })
})
