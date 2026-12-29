import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import { Button, Dropdown } from '../components/ui'
// 直接引用组件文件而不是 barrel：ReviewLayout 会反向 import 本页，走 barrel 会形成循环依赖
import { ReviewCard, ReviewCommitCard } from '../components/review/ReviewCard'
import { ReviewDetailModal } from '../components/review/ReviewDetailModal'
import { ReviewRejectModal } from '../components/review/ReviewRejectModal'
import { useAppStore } from '../stores/appStore'
import { useReviewStore } from '../stores/reviewStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useToastStore } from '../stores/toastStore'
import type { ReviewEntry } from '../types'
import {
  filterApprovedCommits,
  filterReviewEntries,
  REVIEW_KIND_LABELS,
  type ReviewStatusFilter,
  type ReviewTypeFilter,
} from '../utils/reviewFilters'
import { generateReviewCommitMessage } from '../utils/reviewGit'
import {
  loadReviewConfig,
  loadReviewDetail,
  resolveReviewProvider,
} from '../utils/storage'
import type { ReviewConfig } from '../types'

const TYPE_OPTIONS: { value: ReviewTypeFilter; label: string }[] = [
  // 本页 t() 已绑定 review 命名空间，筛选项一律用相对 key（带 review. 前缀会渲染原始 key）
  { value: 'all', label: 'manage.allTypes' },
  ...(Object.keys(REVIEW_KIND_LABELS) as Array<keyof typeof REVIEW_KIND_LABELS>).map((kind) => ({
    value: kind,
    label: REVIEW_KIND_LABELS[kind],
  })),
]

const STATUS_LABELS: Record<ReviewStatusFilter, string> = {
  pending: 'manage.status.pending',
  rejected: 'manage.status.rejected',
  approved: 'manage.status.approved',
}

// 状态筛选文案固定，不带数量：数量会随实时刷新跳动，筛选器只承担“选哪个状态”的职责
const buildStatusOptions = (): { value: string; label: string }[] => [
  { value: 'pending', label: STATUS_LABELS.pending },
  { value: 'rejected', label: STATUS_LABELS.rejected },
  { value: 'approved', label: STATUS_LABELS.approved },
]

export const ReviewManagePage: FC = () => {
  const { t } = useTranslation('review')
  const { status, pending, rejected, approved, loading, load, approve, reject } = useReviewStore()
  const { addToast } = useToastStore()
  const { llmProviders, loadLLMProviders } = useSettingsStore()
  const { setReviewSubPage } = useAppStore()

  const [typeFilter, setTypeFilter] = useState<ReviewTypeFilter>('all')
  const [statusFilter, setStatusFilter] = useState<ReviewStatusFilter>('pending')
  const [query, setQuery] = useState('')
  const [config, setConfig] = useState<ReviewConfig | null>(null)

  const [detailEntry, setDetailEntry] = useState<ReviewEntry | null>(null)
  const [rejectEntry, setRejectEntry] = useState<ReviewEntry | null>(null)

  useEffect(() => {
    load()
    loadLLMProviders()
    loadReviewConfig().then(setConfig)
  }, [load, loadLLMProviders])

  // 未提交变更提示：本页生命周期内只弹一次。首次观察到 pendingCommits > 0 即弹，
  // 之后停留期间的刷新/轮询/筛选切换都不重复；离开页面组件卸载后再进入重新允许一次。
  const pendingCommitsToastShownRef = useRef(false)

  useEffect(() => {
    if (pendingCommitsToastShownRef.current) return
    if (status.pendingCommits <= 0) return
    pendingCommitsToastShownRef.current = true
    addToast(t('manage.pendingCommits', { count: status.pendingCommits }), 'warning', 5000)
  }, [status.pendingCommits, addToast, t])

  const filters = { type: typeFilter, query }

  // 两种卡片各自过滤：待审/已拒绝按时间戳升序，已通过按 commit 时间倒序
  const entryItems = useMemo(
    () => (statusFilter === 'approved' ? [] : filterReviewEntries(statusFilter === 'pending' ? pending : rejected, filters)),
    [statusFilter, pending, rejected, typeFilter, query],
  )
  const commitItems = useMemo(
    () => (statusFilter === 'approved' ? filterApprovedCommits(approved, filters) : []),
    [statusFilter, approved, typeFilter, query],
  )

  // 审核通过：LLM 开关开启时在渲染进程生成提交信息（CLI 不调用 LLM，用默认 message）
  const handleApprove = async () => {
    if (!detailEntry) return
    let message: string | undefined
    if (config?.llmCommitMessageEnabled) {
      try {
        const resolved = await resolveReviewProvider(config.llmProviderId, config.llmModel)
        if (resolved) {
          const loaded = await loadReviewDetail(detailEntry.kind, detailEntry.name, detailEntry.timestamp)
          const generated = await generateReviewCommitMessage(
            resolved.provider,
            resolved.model,
            config.llmCommitMessagePrompt,
            loaded.files,
            detailEntry.kind,
          )
          if (generated) message = generated
          else addToast(t('manage.toast.generateCommitFailed'), 'warning')
        } else {
          addToast(t('manage.toast.noLlm'), 'warning')
        }
      } catch (error) {
        console.error('生成提交信息失败，改用默认信息:', error)
      }
    }

    const res = await approve(detailEntry, message)
    if (res.success) {
      addToast(t('manage.toast.approved'), 'success')
      setDetailEntry(null)
    } else {
      addToast(t('manage.toast.approveFailed', { error: res.error || t('common:state.unknownError') }), 'error')
    }
  }

  const handleReject = async (reason: string) => {
    if (!rejectEntry) return
    const res = await reject(rejectEntry, reason)
    if (res.success) {
      addToast(t('manage.toast.rejected'), 'success')
      setRejectEntry(null)
      setDetailEntry(null)
    } else {
      addToast(t('manage.toast.rejectFailed', { error: res.error || t('common:state.unknownError') }), 'error')
    }
  }

  // 未开启托管：整页引导态
  if (!status.managed) {
    return (
      <div className="flex-1 p-6 flex flex-col items-center justify-center text-center">
        {loading ? (
          <Loader2 size={20} className="animate-spin text-macos-text-tertiary" />
        ) : (
          <>
            <div className="w-20 h-20 rounded-full bg-gray-100 flex items-center justify-center mb-4">
              <ShieldCheck size={32} className="text-macos-text-tertiary" />
            </div>
            <p className="text-sm font-medium text-macos-text mb-1">{t('manage.notManagedTitle')}</p>
            <p className="text-xs text-macos-text-tertiary mb-4">
              {t('manage.notManagedDesc')}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReviewSubPage('settings')}
              className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg"
            >
              {t('manage.goSettings')}
            </Button>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* 页面头部：类型 / 状态筛选 + 搜索 */}
      <div className="h-16 px-6 flex items-center justify-end gap-3">
        <Dropdown
          value={typeFilter}
          options={TYPE_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))}
          onChange={(v) => setTypeFilter(v as ReviewTypeFilter)}
          className="w-28"
        />
        <Dropdown
          value={statusFilter}
          options={buildStatusOptions().map((o) => ({ ...o, label: t(o.label) }))}
          onChange={(v) => setStatusFilter(v as ReviewStatusFilter)}
          className="w-32"
        />
        <div className="flex items-center gap-3">
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-macos-text-tertiary" />
            <input
              type="text"
              placeholder=""
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-9 pr-4 py-2 w-48 text-sm bg-white border border-gray-200 rounded-lg
                         placeholder:text-macos-text-tertiary focus:outline-none
                         hover:border-gray-300 focus:border-gray-400
                         focus:shadow-[0_4px_12px_rgba(0,0,0,0.08)]
                         transition-[border-color,box-shadow] duration-200"
            />
          </div>
          <Button
            variant="outline"
            onClick={() => { void load({ force: true }) }}
            disabled={loading}
            className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg px-3 py-2"
            title={t('manage.refresh')}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </Button>
        </div>
      </div>

      {/* 页面内容 */}
      <div className="flex-1 px-6 pb-6 pt-4 overflow-y-auto">
        {entryItems.length + commitItems.length > 0 ? (
          <div className="max-w-6xl mx-auto">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {entryItems.map((entry) => (
                <ReviewCard
                  key={`${entry.kind}/${entry.name}/${entry.timestamp}`}
                  entry={entry}
                  onClick={statusFilter === 'pending' ? () => setDetailEntry(entry) : undefined}
                />
              ))}
              {commitItems.map((commit) => (
                <ReviewCommitCard key={`${commit.hash}-${commit.kind}-${commit.name}`} commit={commit} />
              ))}
            </div>
          </div>
        ) : (
          <div className="h-full flex flex-col items-center justify-center text-center">
            <div className="w-20 h-20 rounded-full bg-gray-100 flex items-center justify-center mb-4">
              <ShieldCheck size={32} className="text-macos-text-tertiary" />
            </div>
            <p className="text-xs text-macos-text-tertiary">
              {statusFilter === 'pending'
                ? t('manage.empty.pending')
                : statusFilter === 'rejected'
                  ? t('manage.empty.rejected')
                  : t('manage.empty.approved')}
            </p>
          </div>
        )}
      </div>

      <ReviewDetailModal
        isOpen={!!detailEntry}
        entry={detailEntry}
        onClose={() => setDetailEntry(null)}
        onApprove={handleApprove}
        onReject={() => {
          setRejectEntry(detailEntry)
        }}
      />

      <ReviewRejectModal
        isOpen={!!rejectEntry}
        onClose={() => setRejectEntry(null)}
        onConfirm={handleReject}
      />
    </div>
  )
}
