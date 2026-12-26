import { beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const nodeRequests: Deferred<any[]>[] = []
vi.mock('../utils/storage', () => ({
  loadNodeFilesFromLocal: vi.fn(() => {
    const request = deferred<any[]>()
    nodeRequests.push(request)
    return request.promise
  }),
  saveNodeFilesToLocal: vi.fn(async () => true),
  saveSingleNodeFileToLocal: vi.fn(async () => ({ success: true })),
  loadSingleNodeFileFromLocal: vi.fn(async () => null),
  deleteNodeFileFromLocal: vi.fn(async () => true),
}))
vi.mock('../utils/reviewFeedback', () => ({
  notifyQueuedAsset: vi.fn(),
  notifyUnchangedAsset: vi.fn(),
}))

import { useNodeStore } from './nodeStore'

beforeEach(() => {
  // 清掉上一用例留下的 in-flight / 近期结果（真实场景=切换项目时的 invalidate）
  useNodeStore.getState().invalidate()
  nodeRequests.length = 0
  useNodeStore.setState({ nodeDefinitions: [], isLoaded: false })
})

describe('资产 store：invalidate 作废在飞请求', () => {
  it('invalidate 后旧 load 结果不写回', async () => {
    useNodeStore.setState({ nodeDefinitions: [], isLoaded: false })
    const oldLoad = useNodeStore.getState().loadNodeDefinitions()
    await Promise.resolve()
    expect(nodeRequests).toHaveLength(1)

    useNodeStore.getState().invalidate()
    nodeRequests[0].resolve([{ id: 'old', name: 'old' }])
    await oldLoad
    expect(useNodeStore.getState().nodeDefinitions).toEqual([])
  })

})

describe('资产 store：force 加载不被旧请求覆盖', () => {
  it('旧 load 后完成时丢弃结果，保留 force 的新内容', async () => {
    useNodeStore.setState({ nodeDefinitions: [], isLoaded: false })
    const oldLoad = useNodeStore.getState().loadNodeDefinitions()
    await Promise.resolve()
    const forced = useNodeStore.getState().loadNodeDefinitions({ force: true })
    await Promise.resolve()
    expect(nodeRequests).toHaveLength(2)

    nodeRequests[1].resolve([{ id: 'new', name: 'new' }])
    await forced
    expect(useNodeStore.getState().nodeDefinitions.map((node) => node.name)).toEqual(['new'])

    // 旧请求更晚完成：必须被丢弃，不能覆盖新内容
    nodeRequests[0].resolve([{ id: 'old', name: 'old' }])
    await oldLoad
    expect(useNodeStore.getState().nodeDefinitions.map((node) => node.name)).toEqual(['new'])
  })
})
