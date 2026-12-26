import { describe, expect, it, vi } from 'vitest'

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void }
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const statusRequests: Deferred<any>[] = []
const listRequests: Deferred<any>[] = []
vi.mock('../utils/storage', () => ({
  loadReviewGitStatus: vi.fn(() => { const request = deferred<any>(); statusRequests.push(request); return request.promise }),
  loadReviewList: vi.fn(() => { const request = deferred<any>(); listRequests.push(request); return request.promise }),
  approveReview: vi.fn(async () => ({ success: true })),
  rejectReview: vi.fn(async () => ({ success: true })),
}))
vi.mock('../utils/assetReload', () => ({ reloadAssetStores: vi.fn(async () => undefined) }))

import { useReviewStore } from '../stores/reviewStore'
import { createAssetScheduler, type AssetKind } from './assetPrefetch'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const loaders = {
  nodes: async () => {}, workflows: async () => {}, resources: async () => {}, agents: async () => {},
  knowledges: async () => {}, skills: async () => {}, codebases: async () => {},
} as Record<AssetKind, () => Promise<unknown>>

const status = (managed: boolean) => ({ managed, branch: null, hasCommits: managed, pendingCommits: 0, pendingReviews: 0, legacyKnowledgeRepo: false, syncState: managed ? 'synced' : 'unmanaged', syncBranch: '' })
const lists = (name: string) => ({ pending: [{ name }], rejected: [], approved: [] })

describe('reset 后 review load 必须重新发起且旧结果不写回', () => {
  it('项目切换（reset + 重新 schedule）会 force 新的 review load', async () => {
    useReviewStore.setState({ status: status(false) as any, pending: [], rejected: [], approved: [], loading: false, loaded: false })
    const scheduler = createAssetScheduler({
      loaders,
      // 与生产默认接线一致：把 force 透传给 store
      loadReviewState: (options) => useReviewStore.getState().load({ force: options?.force }),
      scheduleIdle: (cb) => { setTimeout(cb, 0); return 1 },
      cancelIdle: () => {},
    })

    scheduler.scheduleStartupAssets('review')
    await flush()
    expect(statusRequests).toHaveLength(1)
    expect(listRequests).toHaveLength(1)

    // 项目切换：旧项目的 review load 仍在飞行中
    scheduler.reset()
    scheduler.scheduleStartupAssets('review')
    await flush()
    // reset 后必须发起新一代请求（force），不能复用旧 Promise
    expect(statusRequests).toHaveLength(2)
    expect(listRequests).toHaveLength(2)

    statusRequests[1].resolve(status(true))
    listRequests[1].resolve(lists('new'))
    await flush()
    expect(useReviewStore.getState().status.managed).toBe(true)
    expect(useReviewStore.getState().pending.map((entry) => entry.name)).toEqual(['new'])

    // 旧项目请求后完成：必须被丢弃
    statusRequests[0].resolve(status(false))
    listRequests[0].resolve(lists('old'))
    await flush()
    expect(useReviewStore.getState().status.managed).toBe(true)
    expect(useReviewStore.getState().pending.map((entry) => entry.name)).toEqual(['new'])
  })
})
