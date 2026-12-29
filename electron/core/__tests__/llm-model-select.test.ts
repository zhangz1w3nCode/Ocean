import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  MODEL_HINT,
  ModelSelectError,
  llmConfigPath,
  readLlmProviders,
  selectModel,
} from '../llm-model-select'

let root: string

// 两个 provider，shared-model 同时存在 → 裸模型名歧义。
const PROVIDERS = {
  providers: [
    {
      id: 'provider-a',
      name: 'Alpha',
      type: 'openai',
      baseUrl: 'https://alpha.example/v1',
      apiKey: 'sk-alpha',
      defaultModel: 'alpha-default',
      availableModels: ['alpha-default', 'shared-model', 'alpha-x'],
      isEnabled: true,
      testStatus: 'success',
    },
    {
      id: 'provider-b',
      name: 'Beta',
      type: 'anthropic',
      baseUrl: 'https://beta.example',
      apiKey: 'sk-beta',
      defaultModel: 'beta-default',
      availableModels: ['beta-default', 'shared-model', 'beta-y'],
      isEnabled: true,
      testStatus: '',
    },
  ],
}

function writeConfig(value: unknown): void {
  fs.mkdirSync(path.dirname(llmConfigPath(root)), { recursive: true })
  fs.writeFileSync(llmConfigPath(root), JSON.stringify(value, null, 2))
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-model-select-'))
  writeConfig(PROVIDERS)
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('readLlmProviders', () => {
  it('把 llm-config.json 投影成 provider 列表；缺失/损坏返回空数组', () => {
    const providers = readLlmProviders(root)
    expect(providers.map((p) => p.id)).toEqual(['provider-a', 'provider-b'])
    expect(providers[0]).toMatchObject({
      name: 'Alpha',
      defaultModel: 'alpha-default',
      availableModels: ['alpha-default', 'shared-model', 'alpha-x'],
      isEnabled: true,
      testStatus: 'success',
    })
    // 缺 testStatus 时为空串；isEnabled 缺省按 true
    expect(providers[1].testStatus).toBe('')

    fs.writeFileSync(llmConfigPath(root), '{ not json', 'utf-8')
    expect(readLlmProviders(root)).toEqual([])

    fs.rmSync(llmConfigPath(root), { force: true })
    expect(readLlmProviders(root)).toEqual([])
  })
})

describe('selectModel：--model 三种命中', () => {
  it('provider id/model：provider-… 与 name 都接受', () => {
    const byId = selectModel(root, { cliModel: 'provider-a/alpha-x' })
    expect(byId.source).toBe('cli')
    expect(byId.provider.id).toBe('provider-a')
    expect(byId.model).toBe('alpha-x')
    expect(byId.defaultModel).toBe('alpha-default')

    const byName = selectModel(root, { cliModel: 'Alpha/alpha-x' })
    expect(byName.provider.id).toBe('provider-a')
    expect(byName.model).toBe('alpha-x')

    // provider 名大小写不敏感
    const lower = selectModel(root, { cliModel: 'alpha/alpha-x' })
    expect(lower.provider.id).toBe('provider-a')
  })

  it('裸模型名唯一命中', () => {
    const selection = selectModel(root, { cliModel: 'beta-y' })
    expect(selection.source).toBe('cli')
    expect(selection.provider.id).toBe('provider-b')
    expect(selection.model).toBe('beta-y')
  })

  it('裸模型名在多个 provider 命中：exit 2 语义并要求带 provider/ 前缀', () => {
    let caught: unknown
    try {
      selectModel(root, { cliModel: 'shared-model' })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ModelSelectError)
    const message = (caught as Error).message
    expect(message).toContain(MODEL_HINT)
    expect(message).toContain('裸模型名 shared-model 命中多个 provider')
    expect(message).toContain('provider-a')
    expect(message).toContain('provider-b')
    expect(message).toContain('alpha-default')
    expect(message).toContain('beta-default')
  })
})

describe('selectModel：未知模型报错含 ocean setting llm 提示', () => {
  it('未知 provider', () => {
    expect(() => selectModel(root, { cliModel: 'nope/xxx' })).toThrowError(ModelSelectError)
    try {
      selectModel(root, { cliModel: 'nope/xxx' })
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain(MODEL_HINT)
      expect(message).toContain('未知 provider: nope')
      expect(message).toContain('Alpha(provider-a)')
    }
  })

  it('已知 provider 下的未知模型：列出该 provider 的 availableModels', () => {
    try {
      selectModel(root, { cliModel: 'Beta/not-a-model' })
      throw new Error('expected selectModel to throw')
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain(MODEL_HINT)
      expect(message).toContain('未知模型: not-a-model')
      expect(message).toContain('beta-default, shared-model, beta-y')
    }
  })

  it('裸模型名不认识：提示 + 全部可用模型', () => {
    try {
      selectModel(root, { cliModel: 'totally-nope' })
      throw new Error('expected selectModel to throw')
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain(MODEL_HINT)
      expect(message).toContain('未知模型: totally-nope')
      expect(message).toContain('alpha-default')
      expect(message).toContain('beta-default')
    }
  })

  it('没有 llm-config 时也会报错并给提示', () => {
    fs.rmSync(llmConfigPath(root), { force: true })
    try {
      selectModel(root, {})
      throw new Error('expected selectModel to throw')
    } catch (error) {
      expect((error as Error).message).toContain(MODEL_HINT)
    }
  })
})

describe('selectModel：优先级四档', () => {
  it('1 --model cli 覆盖 task / setting / default', () => {
    const selection = selectModel(root, {
      cliModel: 'Alpha/alpha-x',
      taskProviderId: 'provider-b',
      taskModel: 'beta-y',
      settingProviderId: 'provider-b',
      settingModel: 'beta-default',
    })
    expect(selection.source).toBe('cli')
    expect(selection.provider.id).toBe('provider-a')
    expect(selection.model).toBe('alpha-x')
  })

  it('2 task（PR9 预留）覆盖 setting / default', () => {
    const selection = selectModel(root, {
      taskProviderId: 'provider-b',
      taskModel: 'beta-y',
      settingProviderId: 'provider-a',
      settingModel: 'alpha-x',
    })
    expect(selection.source).toBe('task')
    expect(selection.provider.id).toBe('provider-b')
    expect(selection.model).toBe('beta-y')
  })

  it('3 setting 覆盖 default', () => {
    const selection = selectModel(root, {
      settingProviderId: 'provider-b',
      settingModel: 'beta-y',
    })
    expect(selection.source).toBe('setting')
    expect(selection.provider.id).toBe('provider-b')
    expect(selection.model).toBe('beta-y')
  })

  it('3 setting 只给 provider：使用该 provider 的 defaultModel', () => {
    const selection = selectModel(root, { settingProviderId: 'provider-b' })
    expect(selection.source).toBe('setting')
    expect(selection.provider.id).toBe('provider-b')
    expect(selection.model).toBe('beta-default')
  })

  it('3 setting 只给裸模型名：按裸名唯一性解析', () => {
    const selection = selectModel(root, { settingModel: 'alpha-x' })
    expect(selection.source).toBe('setting')
    expect(selection.provider.id).toBe('provider-a')
    expect(selection.model).toBe('alpha-x')
  })

  it('4 默认：第一个启用 provider 的 defaultModel', () => {
    const selection = selectModel(root, {})
    expect(selection.source).toBe('default')
    expect(selection.provider.id).toBe('provider-a')
    expect(selection.model).toBe('alpha-default')
  })

  it('4 默认：第一个 provider 未启用时取下一个启用项', () => {
    writeConfig({
      providers: [
        { ...PROVIDERS.providers[0], isEnabled: false },
        PROVIDERS.providers[1],
      ],
    })
    const selection = selectModel(root, {})
    expect(selection.provider.id).toBe('provider-b')
    expect(selection.model).toBe('beta-default')
  })
})
