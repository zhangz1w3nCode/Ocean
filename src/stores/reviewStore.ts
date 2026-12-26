import { create } from 'zustand'
import type { ReviewCommitEntry, ReviewEntry, ReviewGitStatus } from '../types'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
import {
  approveReview,
  loadReviewGitStatus,
  loadReviewList,
  rejectReview,
} from '../utils/storage'
import { reloadAssetStores } from '../utils/assetReload'

export const EMPTY_REVIEW_STATUS: ReviewGitStatus = {
  managed: false,
  branch: null,
  hasCommits: false,
  pendingCommits: 0,
  pendingReviews: 0,
  legacyKnowledgeRepo: false,
  syncState: 'unmanaged',
  syncBranch: '',
}

interface ReviewState {
  status: ReviewGitStatus
  pending: ReviewEntry[]
  rejected: ReviewEntry[]
  approved: ReviewCommitEntry[]
  loading: boolean
  loaded: boolean
  loadStatus: (options?: LoadOptions) => Promise<void>
  loadLists: (options?: LoadOptions) => Promise<void>
  load: (options?: LoadOptions) => Promise<void>
  /** 项目/资产来源切换：作废进行中的 status/lists 请求（旧结果不写回） */
  invalidate: () => void
  approve: (entry: ReviewEntry, message?: string) => Promise<{ success: boolean; hash?: string; error?: string }>
  reject: (entry: ReviewEntry, reason: string) => Promise<{ success: boolean; error?: string }>
}

const loadStatusSingleFlight = createSingleFlight<void>()
const loadListsSingleFlight = createSingleFlight<void>()
const loadSingleFlight = createSingleFlight<void>()

export const useReviewStore = create<ReviewState>((set, get) => ({
  status: EMPTY_REVIEW_STATUS,
  pending: [],
  rejected: [],
  approved: [],
  loading: false,
  loaded: false,

  loadStatus: (options) => loadStatusSingleFlight(async ({ isCurrent }) => {
    const status = await loadReviewGitStatus()
    // 被更新的一代（approve 后的 force reload）取代：丢弃旧结果，避免把旧托管状态写回
    if (!isCurrent()) return
    set({ status })
  }, options),

  loadLists: (options) => loadListsSingleFlight(async ({ isCurrent }) => {
    set({ loading: true })
    try {
      const lists = await loadReviewList()
      if (!isCurrent()) return
      set({
        pending: lists.pending,
        rejected: lists.rejected,
        approved: lists.approved,
        loaded: true,
      })
    } finally {
      if (isCurrent()) set({ loading: false })
    }
  }, options),

  load: (options) => loadSingleFlight(async () => {
    await Promise.all([
      get().loadStatus({ force: options?.force }),
      get().loadLists({ force: options?.force }),
    ])
  }, options),

  invalidate: () => {
    loadStatusSingleFlight.invalidate()
    loadListsSingleFlight.invalidate()
    loadSingleFlight.invalidate()
    // 作废 lists 请求后不会再有 finally 把 loading 复位；同时清空旧项目
    // 的托管状态与列表，避免切换瞬间仍渲染上一项目内容。
    set({
      status: EMPTY_REVIEW_STATUS,
      pending: [],
      rejected: [],
      approved: [],
      loading: false,
      loaded: false,
    })
  },

  approve: async (entry, message) => {
    const res = await approveReview(entry.kind, entry.name, entry.timestamp, message)
    if (res.success) {
      // 审核动作改变了状态与列表：强制绕过进行中的 single-flight，避免读到旧数据
      await get().load({ force: true })
      // 线上内容已变：六个资产 store 重新读盘，保证资产页立刻是「最近一次通过的版本」
      await reloadAssetStores()
    }
    return res
  },

  reject: async (entry, reason) => {
    const res = await rejectReview(entry.kind, entry.name, entry.timestamp, reason)
    if (res.success) await get().load({ force: true })
    return res
  },
}))
