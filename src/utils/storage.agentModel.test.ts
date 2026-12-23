import { beforeEach, describe, expect, it } from 'vitest'
import { parseDocument } from 'yaml'
import {
  loadAgentFilesFromLocal,
  loadSingleAgentFileFromLocal,
  saveSingleAgentFileToLocal,
} from './storage'

/**
 * 桌面端智能体写入链路的回归：资产来源为 pi 时，模型（自由输入框）留空就不写 model 字段。
 *
 * 真实链路：AgentModal（model: '' ）→ agentStore → storage.saveSingleAgentFileToLocal
 * → generateSubAgentMarkdown（这里不许再拿 haiku 兜底）→ IPC saveAgentFile。
 * 读取侧对称：文件里没有 model，就要读成空串，不能凭空造出 haiku。
 */

const files = new Map<string, string>()

function installApi(assetRoot: 'pi' | 'claude' | 'codex'): void {
  const api: Record<string, unknown> = {
    loadAssetRoot: async () => ({ success: true, assetRoot }),
    saveAgentFile: async (name: string, content: string) => {
      files.set(name, content)
      return { success: true, queued: false }
    },
    loadAgentFile: async (name: string) => ({
      success: files.has(name),
      content: files.get(name) ?? null,
      mtime: '2026-12-14T00:00:00.000Z',
    }),
    loadAllAgentFiles: async () => ({
      success: true,
      files: [...files.keys()].map((n) => `${n}.md`),
    }),
  }
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
}

function fmOf(name: string): Record<string, any> {
  const raw = files.get(name)
  expect(raw, `${name} 未写入`).toBeTruthy()
  const m = raw!.match(/^---\n([\s\S]*?)\n---\n/)
  expect(m, `${name} 缺少 frontmatter`).toBeTruthy()
  return (parseDocument(m![1]).toJS() ?? {}) as Record<string, any>
}

const agent = (model: string) => ({
  id: 'a1',
  name: 'no-model-agent',
  type: 'sub-agent' as const,
  description: '',
  model,
  color: 'blue',
  content: '正文',
  createdAt: '2026-12-14T00:00:00.000Z',
  updatedAt: '2026-12-14T00:00:00.000Z',
})

beforeEach(() => {
  files.clear()
})

describe('pi 侧智能体：模型留空不写 model 字段', () => {
  it('create 传空模型 → pi 块没有 model 键', async () => {
    installApi('pi')
    const res = await saveSingleAgentFileToLocal(agent(''))
    expect(res.success).toBe(true)

    const fm = fmOf('no-model-agent')
    expect(fm.pi).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(fm.pi, 'model')).toBe(false)
    expect(files.get('no-model-agent')).not.toContain('haiku')
  })

  it('create 传纯空白模型 → 同样不写 model 键', async () => {
    installApi('pi')
    await saveSingleAgentFileToLocal(agent('   '))
    expect(Object.prototype.hasOwnProperty.call(fmOf('no-model-agent').pi, 'model')).toBe(false)
  })

  it('create 填了模型 → 原样写入', async () => {
    installApi('pi')
    await saveSingleAgentFileToLocal(agent('Alibaba/deepseek-v4-flash-0731'))
    expect(fmOf('no-model-agent').pi.model).toBe('Alibaba/deepseek-v4-flash-0731')
  })

  it('update 不填模型 → 保留文件里已有的 model', async () => {
    installApi('pi')
    await saveSingleAgentFileToLocal(agent('Alibaba/old'))
    const loaded = await loadSingleAgentFileFromLocal('no-model-agent')
    expect(loaded?.model).toBe('Alibaba/old')

    // 编辑态清空模型输入框后保存
    const res = await saveSingleAgentFileToLocal({ ...loaded, model: '', content: '改过' })
    expect(res.success).toBe(true)
    const fm = fmOf('no-model-agent')
    expect(fm.pi.model).toBe('Alibaba/old')
    expect(res.success && files.get('no-model-agent')).toContain('改过')
  })

  it('读取侧透传：文件没有 model 就读成空串，不会变成 haiku', async () => {
    installApi('pi')
    files.set('no-model-agent', '---\nname: no-model-agent\npi:\n  systemPromptMode: inherit\n---\n\n正文\n')

    const single = await loadSingleAgentFileFromLocal('no-model-agent')
    expect(single?.model).toBe('')

    const all = await loadAgentFilesFromLocal()
    expect(all).toHaveLength(1)
    expect(all[0].model).toBe('')
  })
})

describe('claude 侧智能体：写入侧也没有 haiku 默认值', () => {
  it('create 传空模型 → claude 块没有 model 键（默认值只在 UI 单选里）', async () => {
    installApi('claude')
    await saveSingleAgentFileToLocal(agent(''))

    const fm = fmOf('no-model-agent')
    expect(fm.claude).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(fm.claude, 'model')).toBe(false)
    expect(fm.claude.color).toBe('blue')
  })

  it('create 传 haiku（UI 单选默认值）→ 照常写入', async () => {
    installApi('claude')
    await saveSingleAgentFileToLocal(agent('haiku'))
    expect(fmOf('no-model-agent').claude.model).toBe('haiku')
  })
})

describe('codex 侧智能体：直接模型名、无默认 model/color', () => {
  it('create 传直接模型名 → codex 块原样写入，且不写 color', async () => {
    installApi('codex')
    await saveSingleAgentFileToLocal(agent('gpt-5.2-codex'))

    const fm = fmOf('no-model-agent')
    expect(fm.codex).toBeDefined()
    expect(fm.codex.model).toBe('gpt-5.2-codex')
    expect(fm.codex.color).toBeUndefined()
    expect(fm.pi).toBeUndefined()
    expect(fm.claude).toBeUndefined()

    // YAML 不写 color，但 Ocean 展示层仍回退到 blue（与 pi 一致）
    const loaded = await loadSingleAgentFileFromLocal('no-model-agent')
    expect(loaded?.color).toBe('blue')
  })

  it('create 传空模型 → codex 块没有 model 键，也不出现 haiku', async () => {
    installApi('codex')
    await saveSingleAgentFileToLocal(agent(''))

    const fm = fmOf('no-model-agent')
    expect(fm.codex).toBeDefined()
    expect(Object.prototype.hasOwnProperty.call(fm.codex, 'model')).toBe(false)
    expect(files.get('no-model-agent')).not.toContain('haiku')
  })

  it('update 不填模型 → 保留 codex 块已有模型', async () => {
    installApi('codex')
    await saveSingleAgentFileToLocal(agent('gpt-5.1-codex'))
    const loaded = await loadSingleAgentFileFromLocal('no-model-agent')
    expect(loaded?.model).toBe('gpt-5.1-codex')

    const res = await saveSingleAgentFileToLocal({ ...loaded, model: '', content: '改过' })
    expect(res.success).toBe(true)
    expect(fmOf('no-model-agent').codex.model).toBe('gpt-5.1-codex')
  })

  it('读取 codex 块：只取 codex 侧字段', async () => {
    installApi('codex')
    files.set('no-model-agent', [
      '---',
      'name: no-model-agent',
      'description: d',
      'pi:',
      '  model: Alibaba/old',
      'claude:',
      '  model: sonnet',
      'codex:',
      '  model: gpt-5.2-codex',
      '  fallbackModels:',
      '    - gpt-5.1-codex',
      '---',
      '',
      '正文',
      '',
    ].join('\n'))

    const single = await loadSingleAgentFileFromLocal('no-model-agent')
    expect(single?.model).toBe('gpt-5.2-codex')

    const all = await loadAgentFilesFromLocal()
    expect(all[0].model).toBe('gpt-5.2-codex')
  })

  it('codex 存量 color 不被 GUI 保存改写', async () => {
    installApi('codex')
    files.set('no-model-agent', [
      '---',
      'name: no-model-agent',
      'description: d',
      'codex:',
      '  model: gpt-5.1-codex',
      '  color: green',
      '---',
      '',
      '正文',
      '',
    ].join('\n'))

    const loaded = await loadSingleAgentFileFromLocal('no-model-agent')
    await saveSingleAgentFileToLocal({ ...loaded, model: 'gpt-5.2-codex', color: 'red' })

    const fm = fmOf('no-model-agent')
    expect(fm.codex.model).toBe('gpt-5.2-codex')
    expect(fm.codex.color).toBe('green')
  })

  it('混合顶层 color 且无 codex 块时，GUI 保存不生成 codex.color', async () => {
    installApi('codex')
    files.set('no-model-agent', [
      '---',
      'name: no-model-agent',
      'description: d',
      'color: purple',
      'pi:',
      '  model: Alibaba/old',
      'claude:',
      '  model: sonnet',
      '---',
      '',
      '正文',
      '',
    ].join('\n'))

    const loaded = await loadSingleAgentFileFromLocal('no-model-agent')
    await saveSingleAgentFileToLocal({ ...loaded, model: 'gpt-5.2-codex', color: 'red' })

    const fm = fmOf('no-model-agent')
    expect(fm.codex).toEqual({ model: 'gpt-5.2-codex' })
    expect(fm.color).toBe('purple')
  })
})
