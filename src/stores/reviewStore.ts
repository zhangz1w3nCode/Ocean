import { create } from 'zustand'
import type { AssetKind, ReviewCommitEntry, ReviewEntry, ReviewGitStatus } from '../types'
import {
  approveReview,
  loadReviewGitStatus,
  loadReviewList,
  rejectReview,
} from '../utils/storage'
import { buildPendingIndex, pendingCountOf } from '../utils/reviewFilters'
import { reloadAssetStores } from '../utils/assetReload'

export const EMPTY_REVIEW_STATUS: ReviewGitStatus = {
  managed: false,
  branch: null,
  hasCommits: false,
  pendingCommits: 0,
  pendingReviews: 0,
  legacyKnowledgeRepo: false,
}

interface ReviewState {
  status: ReviewGitStatus
  pending: ReviewEntry[]
  rejected: ReviewEntry[]
  approved: ReviewCommitEntry[]
  // { 'kind/name': 待审条数 }，供资产列表角标
  pendingIndex: Record<string, number>
  loading: boolean
  loaded: boolean
  loadStatus: () => Promise<void>
  loadLists: () => Promise<void>
  load: () => Promise<void>
  approve: (entry: ReviewEntry, message?: string) => Promise<{ success: boolean; hash?: string; error?: string }>
  reject: (entry: ReviewEntry, reason: string) => Promise<{ success: boolean; error?: string }>
  pendingCount: (kind: AssetKind, name: string) => number
}

export const useReviewStore = create<ReviewState>((set, get) => ({
  status: EMPTY_REVIEW_STATUS,
  pending: [],
  rejected: [],
  approved: [],
  pendingIndex: {},
  loading: false,
  loaded: false,

  loadStatus: async () => {
    const status = await loadReviewGitStatus()
    set({ status })
  },

  loadLists: async () => {
    set({ loading: true })
    try {
      const lists = await loadReviewList()
      set({
        pending: lists.pending,
        rejected: lists.rejected,
        approved: lists.approved,
        pendingIndex: buildPendingIndex(lists.pending),
        loaded: true,
      })
    } finally {
      set({ loading: false })
    }
  },

  load: async () => {
    await Promise.all([get().loadStatus(), get().loadLists()])
  },

  approve: async (entry, message) => {
    const res = await approveReview(entry.kind, entry.name, entry.timestamp, message)
    if (res.success) {
      await get().load()
      // 线上内容已变：六个资产 store 重新读盘，保证资产页立刻是「最近一次通过的版本」
      await reloadAssetStores()
    }
    return res
  },

  reject: async (entry, reason) => {
    const res = await rejectReview(entry.kind, entry.name, entry.timestamp, reason)
    if (res.success) await get().load()
    return res
  },

  pendingCount: (kind, name) => pendingCountOf(get().pendingIndex, kind, name),
}))