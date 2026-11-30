import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { listPiProviders } from '../pi-models'

function fixture(files: Record<string, unknown>): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-home-'))
  const dir = path.join(home, '.pi', 'agent')
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), JSON.stringify(content, null, 2), 'utf-8')
  }
  return home
}

describe('pi-models.listPiProviders', () => {
  it('合并 models.json / models-store.json / auth.json，id 带 pi: 前缀', () => {
    const home = fixture({
      'models.json': {
        providers: {
          Alibaba4: {
            baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            api: 'openai-completions',
            models: [{ id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek' }],
          },
          Inline: { baseUrl: 'https://inline.example/v1', api: 'openai-completions', apiKey: 'inline-key', models: [{ id: 'm1' }] },
        },
      },
      'models-store.json': {
        Store: { models: [{ id: 's1', name: 'S1', baseUrl: 'https://store.example/v1' }, { id: 's2' }] },
      },
      'auth.json': {
        Alibaba4: { type: 'api_key', key: 'auth-key-alibaba' },
        Inline: { type: 'api_key', key: 'auth-key-inline' },
        Store: { type: 'api_key', key: 'auth-key-store' },
      },
      'settings.json': { defaultProvider: 'Alibaba4', defaultModel: 'deepseek-v4.1-flash-1017' },
    })

    const providers = listPiProviders(home)
    const ids = providers.map((p) => p.id).sort()
    expect(ids).toEqual(['pi:Alibaba4', 'pi:Inline', 'pi:Store'])

    const alibaba = providers.find((p) => p.id === 'pi:Alibaba4')!
    expect(alibaba.name).toBe('pi · Alibaba4')
    expect(alibaba.availableModels).toEqual(['deepseek-v4.1-flash-1017'])
    expect(alibaba.defaultModel).toBe('deepseek-v4.1-flash-1017')
    // 密钥来自 auth.json（models.json 没有 inline key）
    expect(alibaba.apiKey).toBe('auth-key-alibaba')
    // settings.json 的 defaultProvider 被标记为 isDefault（UI 未保存配置时预选它）
    expect(alibaba.isDefault).toBe(true)
    expect(providers.find((p) => p.id === 'pi:Inline')!.isDefault).toBe(false)
    // 与 app provider 同构的字段
    expect(alibaba.isEnabled).toBe(true)
    expect(alibaba.type).toBe('custom')
    expect(alibaba.baseUrl).toContain('dashscope')

    // inline apiKey 优先于 auth.json
    expect(providers.find((p) => p.id === 'pi:Inline')!.apiKey).toBe('inline-key')
    // models-store.json 的模型也合并
    expect(providers.find((p) => p.id === 'pi:Store')!.availableModels.sort()).toEqual(['s1', 's2'])
  })

  it('缺文件 / 解析失败时降级为空且不抛错', () => {
    expect(listPiProviders(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-empty-')))).toEqual([])
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-bad-'))
    fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true })
    fs.writeFileSync(path.join(home, '.pi', 'agent', 'models.json'), '{not json', 'utf-8')
    expect(listPiProviders(home)).toEqual([])
  })

  it('只读：不会写回任何 pi 文件', () => {
    const home = fixture({
      'models.json': { providers: { P: { baseUrl: 'https://p.example/v1', models: [{ id: 'x' }] } } },
      'auth.json': { P: { type: 'api_key', key: 'k' } },
    })
    const dir = path.join(home, '.pi', 'agent')
    const before = Object.fromEntries(fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf-8')]))
    listPiProviders(home)
    const after = Object.fromEntries(fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf-8')]))
    expect(after).toEqual(before)
  })
})
