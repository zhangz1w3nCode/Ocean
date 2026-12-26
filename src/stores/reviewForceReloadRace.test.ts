import { beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const statusRequests: Deferred<any>[] = []
const listRequests: Deferred<any>[] = []

vi.mock('../utils/storage', () => ({
  loadReviewGitStatus: vi.fn(() => {
    const request = deferred<any>()
    statusRequests.push(request)
    return request.promise
  }),
  loadReviewList: vi.fn(() => {
    const request = deferred<any>()
    listRequests.push(request)
    return request.promise
  }),
  approveReview: vi.fn(async () => ({ success: true })),
  rejectReview: vi.fn(async () => ({ success: true })),
}))
vi.mock('../utils/assetReload', () => ({
  reloadAssetStores: vi.fn(async () => undefined),
}))

import { useReviewStore } from './reviewStore'

const status = (managed: boolean) => ({
  managed,
  branch: managed ? 'review' : null,
  hasCommits: managed,
  pendingCommits: 0,
  pendingReviews: 0,
  legacyKnowledgeRepo: false,
  syncState: managed ? 'synced' : 'unmanaged',
  syncBranch: '',
})
const lists = (name: string) => ({ pending: [{ name }], rejected: [], approved: [] })
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  statusRequests.length = 0
  listRequests.length = 0
  useReviewStore.setState({ status: status(false) as any, pending: [], rejected: [], approved: [], loading: false, loaded: false })
})

describe('reviewStore：invalidate 作废在飞请求', () => {
  it('invalidate 后 loading 立即复位，旧结果不写回', async () => {
    useReviewStore.setState({ status: status(false) as any, pending: [], rejected: [], approved: [], loading: false, loaded: false })
    const loading = useReviewStore.getState().loadLists()
    await flush()
    expect(useReviewStore.getState().loading).toBe(true)

    useReviewStore.getState().invalidate()
    expect(useReviewStore.getState().loading).toBe(false)

    listRequests[0].resolve(lists('old'))
    await loading
    expect(useReviewStore.getState().pending).toEqual([])
  })
})

describe('reviewStore：force 加载不被旧请求覆盖', () => {
  it('旧 load 后完成时丢弃 status/lists 的旧结果', async () => {
    useReviewStore.setState({ status: status(false) as any, pending: [], rejected: [], approved: [], loading: false, loaded: false })

    const oldLoad = useReviewStore.getState().load()
    await flush()
    const forced = useReviewStore.getState().load({ force: true })
    await flush()

    // 两层 single-flight：status/lists 的 force 请求各多一条
    expect(statusRequests).toHaveLength(2)
    expect(listRequests).toHaveLength(2)

    statusRequests[1].resolve(status(true))
    listRequests[1].resolve(lists('new'))
    await forced
    expect(useReviewStore.getState().status.managed).toBe(true)
    expect(useReviewStore.getState().pending.map((entry) => entry.name)).toEqual(['new'])

    // 旧请求更晚完成：不能把托管状态/待审列表写回旧值
    statusRequests[0].resolve(status(false))
    listRequests[0].resolve(lists('old'))
    await oldLoad
    expect(useReviewStore.getState().status.managed).toBe(true)
    expect(useReviewStore.getState().pending.map((entry) => entry.name)).toEqual(['new'])
  })
})
