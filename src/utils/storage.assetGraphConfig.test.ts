import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_ASSET_GRAPH_CONFIG,
  DEFAULT_KNOWLEDGE_GRAPH_CONFIG,
  loadAssetGraphConfig,
  normalizeAssetGraphConfig,
  saveAssetGraphConfig,
} from './storage'

const ASSET_KEY = 'ocean-asset-graph-config'
const KNOWLEDGE_KEY = 'ocean-knowledge-graph-config'

type Stored = { asset: string | null; knowledge: string | null }

let stored: Stored
let calls: string[]

const installElectronApi = (): void => {
  stored = { asset: null, knowledge: null }
  calls = []
  ;(globalThis as unknown as { window: unknown }).window = {
    electronAPI: {
      loadAssetGraphConfig: async () => {
        calls.push('loadAssetGraphConfig')
        return stored.asset === null
          ? { success: true, config: null }
          : { success: true, config: JSON.parse(stored.asset) }
      },
      saveAssetGraphConfig: async (config: unknown) => {
        calls.push('saveAssetGraphConfig')
        stored.asset = JSON.stringify(config)
        return { success: true }
      },
      loadKnowledgeGraphConfig: async () => {
        calls.push('loadKnowledgeGraphConfig')
        return stored.knowledge === null
          ? { success: true, config: null }
          : { success: true, config: JSON.parse(stored.knowledge) }
      },
      saveKnowledgeGraphConfig: async (config: unknown) => {
        calls.push('saveKnowledgeGraphConfig')
        stored.knowledge = JSON.stringify(config)
        return { success: true }
      },
    },
  }
}

beforeEach(() => {
  installElectronApi()
})

afterEach(() => {
  vi.restoreAllMocks()
  delete (globalThis as { window?: unknown }).window
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('资产图谱配置：Electron 读写与知识图谱隔离', () => {
  it('没有配置文件时读回默认值 DEFAULT_ASSET_GRAPH_CONFIG', async () => {
    await expect(loadAssetGraphConfig()).resolves.toEqual(DEFAULT_ASSET_GRAPH_CONFIG)
    expect(calls).toEqual(['loadAssetGraphConfig'])
  })

  it('写资产配置只调用 asset IPC，不创建也不修改 knowledge 配置', async () => {
    const knowledgeBefore = JSON.stringify({ ...DEFAULT_KNOWLEDGE_GRAPH_CONFIG, nodeSize: 9 })
    stored.knowledge = knowledgeBefore

    const next = { ...DEFAULT_ASSET_GRAPH_CONFIG, nodeSize: 7, showRelationLabel: false }
    await expect(saveAssetGraphConfig(next)).resolves.toBe(true)

    expect(JSON.parse(stored.asset!)).toEqual(next)
    expect(stored.knowledge).toBe(knowledgeBefore)
    expect(calls).toEqual(['saveAssetGraphConfig'])
  })

  it('读资产配置只调用 asset IPC，不读 knowledge 配置', async () => {
    stored.asset = JSON.stringify({ ...DEFAULT_ASSET_GRAPH_CONFIG, nodeSize: 8 })
    stored.knowledge = JSON.stringify({ ...DEFAULT_KNOWLEDGE_GRAPH_CONFIG, nodeSize: 3 })

    await expect(loadAssetGraphConfig()).resolves.toMatchObject({ nodeSize: 8 })
    expect(calls).toEqual(['loadAssetGraphConfig'])
  })

  it('IPC 抛错时回落默认值，不产生未处理异常', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    ;(globalThis as any).window.electronAPI.loadAssetGraphConfig = async () => {
      throw new Error('ipc down')
    }

    await expect(loadAssetGraphConfig()).resolves.toEqual(DEFAULT_ASSET_GRAPH_CONFIG)
    expect(consoleError).toHaveBeenCalled()
  })

  it('IPC 返回 success=false 或 config=null 时回落默认值', async () => {
    ;(globalThis as any).window.electronAPI.loadAssetGraphConfig = async () => ({ success: false, config: null })
    await expect(loadAssetGraphConfig()).resolves.toEqual(DEFAULT_ASSET_GRAPH_CONFIG)

    ;(globalThis as any).window.electronAPI.loadAssetGraphConfig = async () => ({ success: true, config: null })
    await expect(loadAssetGraphConfig()).resolves.toEqual(DEFAULT_ASSET_GRAPH_CONFIG)
  })

  it('缺字段/非法字段逐项回落默认值', async () => {
    stored.asset = JSON.stringify({
      nodeSize: 7,
      linkWidth: 'wide',
      showRelationLabel: 'yes',
      chargeStrength: Number.NaN,
    })

    await expect(loadAssetGraphConfig()).resolves.toEqual({
      ...DEFAULT_ASSET_GRAPH_CONFIG,
      nodeSize: 7,
    })
  })

  it('磁盘 JSON 非法时回落默认值', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    stored.asset = '{not-json'
    await expect(loadAssetGraphConfig()).resolves.toEqual(DEFAULT_ASSET_GRAPH_CONFIG)
  })
})

describe('资产图谱配置：浏览器 localStorage 隔离', () => {
  it('写资产配置只写 asset key，不创建 knowledge key', async () => {
    delete (globalThis as { window?: unknown }).window
    const store = new Map<string, string>()
    ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
    }

    const next = { ...DEFAULT_ASSET_GRAPH_CONFIG, nodeSize: 6 }
    await expect(saveAssetGraphConfig(next)).resolves.toBe(true)

    expect(JSON.parse(store.get(ASSET_KEY)!)).toEqual(next)
    expect(store.has(KNOWLEDGE_KEY)).toBe(false)
    await expect(loadAssetGraphConfig()).resolves.toEqual(next)
  })
})

describe('normalizeAssetGraphConfig', () => {
  it('null/非对象返回完整默认配置', () => {
    expect(normalizeAssetGraphConfig(null)).toEqual(DEFAULT_ASSET_GRAPH_CONFIG)
    expect(normalizeAssetGraphConfig('bad')).toEqual(DEFAULT_ASSET_GRAPH_CONFIG)
  })

  it('保留合法字段，补齐缺失字段', () => {
    expect(normalizeAssetGraphConfig({ labelSize: 8, showRelationLabel: false })).toEqual({
      ...DEFAULT_ASSET_GRAPH_CONFIG,
      labelSize: 8,
      showRelationLabel: false,
    })
  })
})
