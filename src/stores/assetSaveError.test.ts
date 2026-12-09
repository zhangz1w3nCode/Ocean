import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useKnowledgeStore } from './knowledgeStore'
import { useNodeStore } from './nodeStore'
import { useAgentStore } from './agentStore'
import { useResourceStore } from './resourceStore'

/**
 * P2 回归：四个资产弹窗不得把主进程的可诊断错误吞成通用文案。
 *
 * 真实链路：electron/core/review-git.ts alignToBranchHead() → saveAsset → IPC 返回 { success:false, error }
 * → storage → store。store 过去把它压成 boolean，弹窗只能 toast「<类型>更新失败，请重试」，
 * 用户看不到到底是哪个文件没提交。这里断言 store 把 error **原文**交给调用方（弹窗直接播报它）。
 */

const BACKEND_ERROR =
  '资产目录存在未提交的改动或未跟踪文件，已中止入队（不会静默删除/还原）：skills/x/assets/icon.png\n处理建议：把这些改动提交或删除后重试'

function installFailingApi(): void {
  const fail = async () => ({ success: false, error: BACKEND_ERROR })
  const api: Record<string, unknown> = {
    saveKnowledgeFile: fail,
    saveNodeFile: fail,
    saveAgentFile: fail,
    saveResourceFile: fail,
    // 智能体保存会先读一次 assetRoot 决定 frontmatter 形态
    loadAssetRoot: async () => ({ success: true, assetRoot: 'pi' }),
    reviewList: async () => ({ success: true, pending: [], rejected: [], approved: [] }),
  }
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
}

beforeEach(() => {
  installFailingApi()
  useKnowledgeStore.setState({ knowledgeFiles: [], isLoaded: false })
  useNodeStore.setState({ nodeDefinitions: [], isLoaded: false })
  useAgentStore.setState({ agentFiles: [], isLoaded: false })
  useResourceStore.setState({ resourceFiles: [], isLoaded: false })
})

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window
})

describe('资产保存失败：后端 error 原文透传到调用方（P2）', () => {
  it('知识：新建与更新都返回后端原文', async () => {
    const addOutcome = await useKnowledgeStore.getState().addKnowledgeFile({
      id: 'k1',
      name: '巡检',
      type: 'knowledge',
      summary: '',
      content: '正文',
      tags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(addOutcome).toMatchObject({ success: false, error: BACKEND_ERROR })

    useKnowledgeStore.setState({
      knowledgeFiles: [{
        id: 'k1',
        name: '巡检',
        type: 'knowledge',
        summary: '',
        content: '正文',
        tags: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    const updateOutcome = await useKnowledgeStore.getState().updateKnowledgeFile('k1', { content: '改过' })
    expect(updateOutcome).toMatchObject({ success: false, error: BACKEND_ERROR })
  })

  it('节点：新建与更新都返回后端原文', async () => {
    const addOutcome = await useNodeStore.getState().addNodeDefinition({
      id: 'n1',
      name: '巡检节点',
      type: 'process',
      description: '',
      content: '正文',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(addOutcome).toMatchObject({ success: false, error: BACKEND_ERROR })

    useNodeStore.setState({
      nodeDefinitions: [{
        id: 'n1',
        name: '巡检节点',
        type: 'process',
        description: '',
        content: '正文',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    const updateOutcome = await useNodeStore.getState().updateNodeDefinition('n1', { content: '改过' })
    expect(updateOutcome).toMatchObject({ success: false, error: BACKEND_ERROR })
  })

  it('智能体：新建与更新都返回后端原文', async () => {
    const addOutcome = await useAgentStore.getState().addAgentFile({
      id: 'a1',
      name: '巡检助手',
      type: 'sub-agent',
      description: '',
      model: 'haiku',
      color: 'blue',
      content: '正文',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(addOutcome).toMatchObject({ success: false, error: BACKEND_ERROR })

    useAgentStore.setState({
      agentFiles: [{
        id: 'a1',
        name: '巡检助手',
        type: 'sub-agent',
        description: '',
        model: 'haiku',
        color: 'blue',
        content: '正文',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    const updateOutcome = await useAgentStore.getState().updateAgentFile('a1', { content: '改过' })
    expect(updateOutcome).toMatchObject({ success: false, error: BACKEND_ERROR })
  })

  it('资源：新建与更新都返回后端原文', async () => {
    const addOutcome = await useResourceStore.getState().addResourceFile({
      id: 'r1',
      name: '巡检资源',
      type: 'rule',
      content: '正文',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(addOutcome).toMatchObject({ success: false, error: BACKEND_ERROR })

    useResourceStore.setState({
      resourceFiles: [{
        id: 'r1',
        name: '巡检资源',
        type: 'rule',
        content: '正文',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    const updateOutcome = await useResourceStore.getState().updateResourceFile('r1', { content: '改过' })
    expect(updateOutcome).toMatchObject({ success: false, error: BACKEND_ERROR })
  })
})