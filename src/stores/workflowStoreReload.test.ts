import { beforeEach, describe, expect, it, vi } from 'vitest'

// 部分 mock storage：只替换保存/加载，其余保持真实实现
const saveWorkflowToFolder = vi.fn()
const loadAllWorkflowFolders = vi.fn()
vi.mock('../utils/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/storage')>()
  return {
    ...actual,
    saveWorkflowToFolder: (...args: unknown[]) => saveWorkflowToFolder(...args),
    loadAllWorkflowFolders: (...args: unknown[]) => loadAllWorkflowFolders(...args),
  }
})

const { useWorkflowStore } = await import('./workflowStore')

const approved = {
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
} as never

beforeEach(() => {
  saveWorkflowToFolder.mockReset()
  loadAllWorkflowFolders.mockReset()
  // 磁盘上的已通过版本：只有开始/结束
  loadAllWorkflowFolders.mockResolvedValue([approved])
  useWorkflowStore.setState({ workflows: [approved], isLoaded: true })
})

describe('saveWorkflowData 入队后以磁盘为准', () => {
  it('queued=true 时不得把未通过的 nodes/edges 写进 store，并重载磁盘版本', async () => {
    saveWorkflowToFolder.mockResolvedValue({ success: true, queued: true, timestamp: '1796135000000' })
    const draftNodes = [
      ...(approved as never as { nodes: unknown[] }).nodes,
      { id: 'business-9', type: 'business', position: { x: 200, y: 0 }, data: { label: '新节点' } },
    ] as never[]

    const res = await useWorkflowStore.getState().saveWorkflowData('wf-1', draftNodes, [], undefined)

    expect(res.queued).toBe(true)
    // 保存后列表里的图必须等于磁盘上的已通过版本（不含新节点）
    expect(loadAllWorkflowFolders).toHaveBeenCalled()
    const stored = useWorkflowStore.getState().getWorkflowById('wf-1')!
    expect(stored.nodes.map((n) => n.id)).toEqual(['start-1', 'end-1'])
    expect(stored.nodes.some((n) => n.id === 'business-9')).toBe(false)
  })

  it('未托管直写成功后同样重载磁盘版本', async () => {
    const diskAfterSave = {
      ...(approved as never as Record<string, unknown>),
      nodes: [
        ...(approved as never as { nodes: unknown[] }).nodes,
        { id: 'business-9', type: 'business', position: { x: 200, y: 0 }, data: { label: '新节点' } },
      ],
    }
    loadAllWorkflowFolders.mockResolvedValue([diskAfterSave])
    saveWorkflowToFolder.mockResolvedValue({ success: true, queued: false })

    const res = await useWorkflowStore.getState().saveWorkflowData('wf-1', diskAfterSave.nodes as never[], [], undefined)

    expect(res.queued).toBe(false)
    expect(useWorkflowStore.getState().getWorkflowById('wf-1')!.nodes.some((n) => n.id === 'business-9')).toBe(true)
  })

  it('保存失败时不重载、不修改列表', async () => {
    saveWorkflowToFolder.mockResolvedValue({ success: false, error: 'boom' })
    const before = JSON.stringify(useWorkflowStore.getState().getWorkflowById('wf-1'))
    const res = await useWorkflowStore.getState().saveWorkflowData('wf-1', [{ id: 'x' }] as never[], [], undefined)
    expect(res.success).toBe(false)
    expect(loadAllWorkflowFolders).not.toHaveBeenCalled()
    expect(JSON.stringify(useWorkflowStore.getState().getWorkflowById('wf-1'))).toBe(before)
  })
})
