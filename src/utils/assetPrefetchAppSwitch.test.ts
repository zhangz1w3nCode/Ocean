import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssetKind } from './assetPrefetch'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const workflowRequests: Deferred<any[]>[] = []
const loadAllWorkflowFolders = vi.fn(() => {
  const request = deferred<any[]>()
  workflowRequests.push(request)
  return request.promise
})

vi.mock('../utils/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/storage')>()
  return {
    ...actual,
    loadAllWorkflowFolders: () => loadAllWorkflowFolders(),
  }
})

const { useWorkflowStore } = await import('../stores/workflowStore')
const { createAssetScheduler } = await import('./assetPrefetch')
const { createAssetPrefetchLifecycle } = await import('./assetPrefetchLifecycle')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const workflow = (id: string, name: string) => ({
  id,
  name,
  description: '',
  createdAt: '2026-12-27T00:00:00Z',
  updatedAt: '2026-12-27T00:00:00Z',
  nodes: [],
  edges: [],
  hasMetadata: true,
})

beforeEach(() => {
  workflowRequests.length = 0
  loadAllWorkflowFolders.mockClear()
  useWorkflowStore.getState().invalidate()
})

describe('App 级项目资产生命周期', () => {
  it('同 key 不重复排计划；直接 A→B 与同项目切 assetRoot 都 reset', () => {
    let resetCalls = 0
    const scheduled: string[] = []
    const lifecycle = createAssetPrefetchLifecycle({
      reset: () => { resetCalls += 1 },
      schedule: (page) => { scheduled.push(page) },
    })

    expect(lifecycle.activate('/tmp/project-a', 'claude', 'agents')).toBe(true)
    expect(lifecycle.activate('/tmp/project-a', 'claude', 'agents')).toBe(false)
    expect(resetCalls).toBe(0)
    expect(scheduled).toEqual(['agents'])

    expect(lifecycle.activate('/tmp/project-b', 'claude', 'agents')).toBe(true)
    expect(resetCalls).toBe(1)
    expect(lifecycle.activate('/tmp/project-b', 'pi', 'agents')).toBe(true)
    expect(resetCalls).toBe(2)
    expect(scheduled).toEqual(['agents', 'agents', 'agents'])
  })

  it('A → project null → B：reset/invalidate 一次，B 加载成功，旧 in-flight 不写回', async () => {
    const loaders = {
      workflows: async () => useWorkflowStore.getState().loadWorkflows(),
      nodes: async () => {},
      resources: async () => {},
      agents: async () => {},
      knowledges: async () => {},
      skills: async () => {},
      codebases: async () => {},
    } as Record<AssetKind, () => Promise<unknown>>
    const scheduler = createAssetScheduler({
      loaders,
      loadReviewState: async () => {},
      scheduleIdle: () => 1,
      cancelIdle: () => {},
    })
    let resetCalls = 0
    const lifecycle = createAssetPrefetchLifecycle({
      reset: () => {
        resetCalls += 1
        scheduler.reset()
      },
      schedule: scheduler.scheduleStartupAssets,
    })
    const invalidate = vi.spyOn(useWorkflowStore.getState(), 'invalidate')
    useWorkflowStore.setState({
      workflows: [workflow('wf-a', 'alpha-only')] as never,
      isLoaded: true,
      loadedAt: 0,
    })

    // 冷启动 A：不清空当前页刚加载的数据，只排计划。
    lifecycle.activate('/tmp/project-a', 'claude', 'workflows')
    await flush()
    expect(resetCalls).toBe(0)
    expect(workflowRequests).toHaveLength(1)

    // 切换项目的第一步：A 的 load 仍挂在磁盘上，但所有旧状态必须立即隐藏/作废。
    lifecycle.deactivate()
    expect(resetCalls).toBe(1)
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(useWorkflowStore.getState().workflows).toEqual([])
    expect(useWorkflowStore.getState().isLoaded).toBe(false)
    expect(useWorkflowStore.getState().loadedAt).toBe(0)

    // 打开 B：deactivate 已经完成清理，不再无意义地 reset 第二次。
    lifecycle.activate('/tmp/project-b', 'claude', 'workflows')
    await flush()
    expect(resetCalls).toBe(1)
    expect(workflowRequests).toHaveLength(2)

    workflowRequests[1].resolve([workflow('wf-b', 'beta-only')])
    await flush()
    expect(useWorkflowStore.getState().workflows.map((item) => item.name)).toEqual(['beta-only'])

    // A 的旧请求更晚返回：single-flight 代际已变，必须丢弃。
    workflowRequests[0].resolve([workflow('wf-a', 'alpha-only')])
    await flush()
    expect(useWorkflowStore.getState().workflows.map((item) => item.name)).toEqual(['beta-only'])
  })
})
