import type { FC } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, Loader2, RefreshCw, Search, ShieldCheck } from 'lucide-react'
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
  { value: 'all', label: '全部类型' },
  ...(Object.keys(REVIEW_KIND_LABELS) as Array<keyof typeof REVIEW_KIND_LABELS>).map((kind) => ({
    value: kind,
    label: REVIEW_KIND_LABELS[kind],
  })),
]

const STATUS_TABS: { id: ReviewStatusFilter; label: string }[] = [
  { id: 'pending', label: '待审' },
  { id: 'rejected', label: '已拒绝' },
  { id: 'approved', label: '已通过' },
]

export const ReviewManagePage: FC = () => {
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
          const files = await loadReviewDetail(detailEntry.kind, detailEntry.name, detailEntry.timestamp)
          const generated = await generateReviewCommitMessage(
            resolved.provider,
            resolved.model,
            config.llmCommitMessagePrompt,
            files,
          )
          if (generated) message = generated
          else addToast('生成提交信息失败，改用默认提交信息', 'warning')
        } else {
          addToast('未找到可用的 LLM，改用默认提交信息', 'warning')
        }
      } catch (error) {
        console.error('生成提交信息失败，改用默认信息:', error)
      }
    }

    const res = await approve(detailEntry, message)
    if (res.success) {
      addToast('审核通过', 'success')
      setDetailEntry(null)
    } else {
      addToast(`审核通过失败：${res.error || '未知错误'}`, 'error')
    }
  }

  const handleReject = async (reason: string) => {
    if (!rejectEntry) return
    const res = await reject(rejectEntry, reason)
    if (res.success) {
      addToast('已拒绝，快照保留在审核队列', 'success')
      setRejectEntry(null)
      setDetailEntry(null)
    } else {
      addToast(`拒绝失败：${res.error || '未知错误'}`, 'error')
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
            <p className="text-sm font-medium text-macos-text mb-1">尚未开启资产 git 托管</p>
            <p className="text-xs text-macos-text-tertiary mb-4">
              开启后，六类资产的创建与更新会先进入审核队列，通过后才落盘并产生提交
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReviewSubPage('settings')}
              className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg"
            >
              去设置
            </Button>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* 页面头部：状态切换 + 类型筛选 + 搜索 */}
      <div className="h-16 px-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-0.5 bg-gray-50 rounded-lg">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                statusFilter === tab.id
                  ? 'bg-white text-macos-text border border-gray-200'
                  : 'text-macos-text-secondary hover:text-macos-text'
              }`}
            >
              {tab.label}
              {tab.id === 'pending' && pending.length > 0 && (
                <span className="ml-1.5 text-xs text-amber-600">{pending.length}</span>
              )}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <Dropdown
            value={typeFilter}
            options={TYPE_OPTIONS}
            onChange={(v) => setTypeFilter(v as ReviewTypeFilter)}
            className="w-28"
          />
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
            onClick={load}
            disabled={loading}
            className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg px-3 py-2"
            title="刷新"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </Button>
        </div>
      </div>

      {/* 页面内容 */}
      <div className="flex-1 p-6 pt-0 overflow-y-auto">
        {statusFilter === 'pending' && status.pendingCommits > 0 && (
          <div className="max-w-6xl mx-auto mb-3 flex items-start gap-1.5 text-xs text-amber-600">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span>存在 {status.pendingCommits} 个未提交变更（多为提交失败留下的线上内容），再次通过审核即可补齐提交</span>
          </div>
        )}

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
                ? '暂无待审变更：资产的创建与更新会先进入这里'
                : statusFilter === 'rejected'
                  ? '暂无已拒绝的变更'
                  : '暂无已通过的提交'}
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