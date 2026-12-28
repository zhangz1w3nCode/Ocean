// 一键同步资产（review sync）的前端公共常量与空值工厂：
// 设置页与 storage.ts 共用同一份类型/标签，不再各自拼一份（措辞与 core review-sync 一致）。

import type {
  AssetKind,
  AssetSyncSkipReason,
  ReviewSyncGateState,
  ReviewSyncKindCount,
  ReviewSyncPlan,
  ReviewSyncResult,
} from '../types'
import i18n from '../i18n'

const isSyncGateState = (value: unknown): value is ReviewSyncGateState =>
  value === 'unmanaged' || value === 'first' || value === 'synced' || value === 'error'

// 六类资产的展示顺序与中文名（与设置页其它文案一致）
export const SYNC_KINDS: Array<{ kind: AssetKind; label: string }> = [
  { kind: 'nodes', label: 'kinds.nodes' },
  { kind: 'resources', label: 'kinds.resources' },
  { kind: 'agents', label: 'kinds.agents' },
  { kind: 'knowledges', label: 'kinds.knowledges' },
  { kind: 'skills', label: 'kinds.skills' },
  { kind: 'workflows', label: 'kinds.workflows' },
]

export const SYNC_SKIP_REASONS: readonly AssetSyncSkipReason[] = [
  'instance',
  'git-dir',
  'ds-store',
  'review-meta',
  'outside-snapshot',
]

export const SYNC_SKIP_LABELS: Record<AssetSyncSkipReason, string> = {
  instance: 'syncSkip.instance',
  'git-dir': 'syncSkip.git-dir',
  'ds-store': 'syncSkip.ds-store',
  'review-meta': 'syncSkip.review-meta',
  'outside-snapshot': 'syncSkip.outside-snapshot',
}

const emptyCounts = (): Record<AssetKind, ReviewSyncKindCount> => {
  const out = {} as Record<AssetKind, ReviewSyncKindCount>
  for (const { kind } of SYNC_KINDS) {
    out[kind] = { kind, total: 0, untracked: 0, modified: 0, normalize: 0, unchanged: 0 }
  }
  return out
}

const emptySkipCounts = (): Record<AssetSyncSkipReason, number> => {
  const out = {} as Record<AssetSyncSkipReason, number>
  for (const reason of SYNC_SKIP_REASONS) out[reason] = 0
  return out
}

// 主进程返回不可用（非桌面端 / 异常）时的降级值：success=false + 原始错误文案
export const emptyReviewSyncPlan = (error?: string): ReviewSyncPlan => ({
  success: false,
  ...(error ? { error } : {}),
  counts: emptyCounts(),
  total: 0,
  untrackedFiles: [],
  modifiedFiles: [],
  normalizeFiles: [],
  hasChanges: false,
  stalePending: 0,
  binaryFiles: [],
  skipped: [],
  skippedCounts: emptySkipCounts(),
  syncState: 'error',
  syncBranch: '',
})

export const emptyReviewSyncResult = (error?: string): ReviewSyncResult => ({
  success: false,
  ...(error ? { error } : {}),
  changed: false,
  normalizedFiles: [],
  addedFiles: [],
  modifiedFiles: [],
  counts: emptyCounts(),
  total: 0,
  stalePending: 0,
  binaryFiles: [],
  skipped: [],
  skippedCounts: emptySkipCounts(),
  syncState: 'error',
  syncBranch: '',
})

// 主进程返回值的形状兜底（字段缺失时补空值，不吞 error）
export const normalizeReviewSyncPlan = (raw: Partial<ReviewSyncPlan> | null | undefined): ReviewSyncPlan => {
  const base = emptyReviewSyncPlan(raw?.error)
  if (!raw || typeof raw !== 'object') return base
  const counts = emptyCounts()
  for (const { kind } of SYNC_KINDS) {
    const c = (raw.counts as Record<string, Partial<ReviewSyncKindCount>> | undefined)?.[kind]
    if (c) Object.assign(counts[kind], c, { kind })
  }
  const skippedCounts = emptySkipCounts()
  for (const reason of SYNC_SKIP_REASONS) {
    const n = raw.skippedCounts?.[reason]
    if (typeof n === 'number') skippedCounts[reason] = n
  }
  return {
    ...base,
    success: !!raw.success,
    ...(raw.error ? { error: raw.error } : {}),
    counts,
    total: raw.total ?? 0,
    untrackedFiles: raw.untrackedFiles ?? [],
    modifiedFiles: raw.modifiedFiles ?? [],
    normalizeFiles: raw.normalizeFiles ?? [],
    hasChanges: !!raw.hasChanges,
    stalePending: raw.stalePending ?? 0,
    binaryFiles: raw.binaryFiles ?? [],
    skipped: raw.skipped ?? [],
    skippedCounts,
    syncState: isSyncGateState(raw.syncState) ? raw.syncState : (raw.success ? 'first' : 'error'),
    syncBranch: typeof raw.syncBranch === 'string' ? raw.syncBranch : '',
    ...(typeof raw.syncInitialCommit === 'string' && raw.syncInitialCommit ? { syncInitialCommit: raw.syncInitialCommit } : {}),
    ...(typeof raw.syncTip === 'string' && raw.syncTip ? { syncTip: raw.syncTip } : {}),
    ...(typeof raw.syncError === 'string' && raw.syncError ? { syncError: raw.syncError } : {}),
  }
}

export const normalizeReviewSyncResult = (raw: Partial<ReviewSyncResult> | null | undefined): ReviewSyncResult => {
  const base = emptyReviewSyncResult(raw?.error)
  if (!raw || typeof raw !== 'object') return base
  const counts = emptyCounts()
  for (const { kind } of SYNC_KINDS) {
    const c = (raw.counts as Record<string, Partial<ReviewSyncKindCount>> | undefined)?.[kind]
    if (c) Object.assign(counts[kind], c, { kind })
  }
  const skippedCounts = emptySkipCounts()
  for (const reason of SYNC_SKIP_REASONS) {
    const n = raw.skippedCounts?.[reason]
    if (typeof n === 'number') skippedCounts[reason] = n
  }
  return {
    ...base,
    success: !!raw.success,
    ...(raw.error ? { error: raw.error } : {}),
    changed: !!raw.changed,
    ...(raw.alreadySynced === true ? { alreadySynced: true } : {}),
    ...(raw.commitHash ? { commitHash: raw.commitHash } : {}),
    ...(raw.commitMessage ? { commitMessage: raw.commitMessage } : {}),
    normalizedFiles: raw.normalizedFiles ?? [],
    addedFiles: raw.addedFiles ?? [],
    modifiedFiles: raw.modifiedFiles ?? [],
    counts,
    total: raw.total ?? 0,
    stalePending: raw.stalePending ?? 0,
    binaryFiles: raw.binaryFiles ?? [],
    skipped: raw.skipped ?? [],
    skippedCounts,
    syncState: isSyncGateState(raw.syncState) ? raw.syncState : (raw.success ? 'first' : 'error'),
    syncBranch: typeof raw.syncBranch === 'string' ? raw.syncBranch : '',
    ...(typeof raw.syncInitialCommit === 'string' && raw.syncInitialCommit ? { syncInitialCommit: raw.syncInitialCommit } : {}),
    ...(typeof raw.syncTip === 'string' && raw.syncTip ? { syncTip: raw.syncTip } : {}),
    ...(typeof raw.syncError === 'string' && raw.syncError ? { syncError: raw.syncError } : {}),
  }
}

// 被排除文件的计数摘要（「instance 段 1、.DS_Store 1、二进制/非 UTF-8 1」）
export const syncSkipSummary = (counts: Record<AssetSyncSkipReason, number>): string =>
  SYNC_SKIP_REASONS.filter((reason) => (counts[reason] ?? 0) > 0)
    .map((reason) => `${i18n.t('review:' + SYNC_SKIP_LABELS[reason])} ${counts[reason]}`)
    .join('、')
