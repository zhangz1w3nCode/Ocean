import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useKnowledgeStore } from './knowledgeStore'
import { useNodeStore } from './nodeStore'
import { useAgentStore } from './agentStore'
import { useResourceStore } from './resourceStore'
import { useWorkflowStore } from './workflowStore'
import { useToastStore } from './toastStore'
import { getUnchangedAssetMessage } from '../utils/reviewFeedback'

/**
 * 桌面端「无内容变更不入队」的回归：与 CLI 同一句提示，且绝不能再报「已进入审核队列」。
 *
 * 真实链路：electron/core/asset-write.ts saveAsset() → snapshotMatchesLive() 命中
 * → { success: true, queued: false, unchanged: true } → IPC（launch.cjs toIpcSaveResult 透传）
 * → src/utils/storage.ts（透传）→ store（这里是断言点：弹窗不弹任何提示，只有 store 这一条 toast）。
 *
 * 这里把 IPC 结果直接钉成 unchanged=true：store/storage 任意一层丢掉该字段，
 * 都会退化成「静默」或「谎报入队」，断言会失败。
 */

function installUnchangedApi(): void {
  // 托管态 + 内容与线上一致：主进程返回 unchanged（queued 必须为 false，没有时间戳）
  const unchanged = async () => ({ success: true, queued: false, unchanged: true })
  const api: Record<string, unknown> = {
    saveKnowledgeFile: unchanged,
    saveNodeFile: unchanged,
    saveAgentFile: unchanged,
    saveResourceFile: unchanged,
    saveWorkflowAsset: unchanged,
    // saveWorkflowData 成功后会以磁盘为准重载列表
    loadAllWorkflowFolders: async () => ({ success: true, folders: [] }),
    // 智能体保存会先读一次 assetRoot 决定 frontmatter 形态
    loadAssetRoot: async () => ({ success: true, assetRoot: 'pi' }),
    reviewList: async () => ({ success: true, pending: [], rejected: [], approved: [] }),
  }
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
}

const unchangedToasts = () => useToastStore.getState().toasts

const expectOnlyUnchangedToast = (): void => {
  const toasts = unchangedToasts()
  expect(toasts).toHaveLength(1)
  expect(toasts[0].message).toBe(getUnchangedAssetMessage())
  expect(toasts[0].message).toBe('与线上无差异，未入队')
  // 没入队就不能出现队列提示
  expect(toasts.some((t) => t.message.includes('已进入审核队列'))).toBe(false)
}

beforeEach(() => {
  installUnchangedApi()
  useToastStore.setState({ toasts: [] })
  useKnowledgeStore.setState({ knowledgeFiles: [], isLoaded: false })
  useNodeStore.setState({ nodeDefinitions: [], isLoaded: false })
  useAgentStore.setState({ agentFiles: [], isLoaded: false })
  useResourceStore.setState({ resourceFiles: [], isLoaded: false })
  useWorkflowStore.setState({ workflows: [], isLoaded: false })
})

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window
})

describe('桌面端 unchanged：提示「与线上无差异，未入队」，不报入队', () => {
  it('知识：新建与更新', async () => {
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
    expect(addOutcome).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()

    useToastStore.setState({ toasts: [] })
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
    expect(updateOutcome).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()
  })

  it('节点：新建与更新', async () => {
    const node = {
      id: 'n1',
      name: '巡检节点',
      type: 'process' as const,
      description: '',
      content: '正文',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const addOutcome = await useNodeStore.getState().addNodeDefinition(node)
    expect(addOutcome).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()

    useToastStore.setState({ toasts: [] })
    useNodeStore.setState({ nodeDefinitions: [node] })
    const updateOutcome = await useNodeStore.getState().updateNodeDefinition('n1', { content: '改过' })
    expect(updateOutcome).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()
  })

  it('智能体：新建与更新', async () => {
    const agent = {
      id: 'a1',
      name: '巡检助手',
      type: 'sub-agent' as const,
      description: '',
      model: 'haiku',
      color: 'blue',
      content: '正文',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const addOutcome = await useAgentStore.getState().addAgentFile(agent)
    expect(addOutcome).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()

    useToastStore.setState({ toasts: [] })
    useAgentStore.setState({ agentFiles: [agent] })
    const updateOutcome = await useAgentStore.getState().updateAgentFile('a1', { content: '改过' })
    expect(updateOutcome).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()
  })

  it('资源：新建与更新', async () => {
    const resource = {
      id: 'r1',
      name: '巡检资源',
      type: 'rule' as const,
      content: '正文',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const addOutcome = await useResourceStore.getState().addResourceFile(resource)
    expect(addOutcome).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()

    useToastStore.setState({ toasts: [] })
    useResourceStore.setState({ resourceFiles: [resource] })
    const updateOutcome = await useResourceStore.getState().updateResourceFile('r1', { content: '改过' })
    expect(updateOutcome).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()
  })

  it('工作流：保存路径（saveWorkflowToFolder 真实透传 unchanged）', async () => {
    const workflow = {
      id: 'wf-1',
      name: 'demo-wf',
      description: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      nodes: [
        { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
        { id: 'end-1', type: 'end', position: { x: 100, y: 0 }, data: { label: '结束' } },
      ],
      edges: [],
      hasMetadata: true,
    }
    useWorkflowStore.setState({ workflows: [workflow] as never[], isLoaded: true })

    const res = await useWorkflowStore.getState().saveWorkflowData('wf-1', workflow.nodes as never[], [])

    // storage 丢掉 unchanged 就会退化成 queued:false 的「普通成功」，断言会失败
    expect(res).toMatchObject({ success: true, queued: false, unchanged: true })
    expectOnlyUnchangedToast()
  })
})