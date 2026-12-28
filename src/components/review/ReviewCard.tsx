import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock, FileText, GitCommitHorizontal, History, ShieldCheck } from 'lucide-react'
import { Card } from '../ui'
import type { AssetKind, ReviewCommitEntry, ReviewEntry } from '../../types'
import { reviewKindLabel, entryFileCount, formatRelativeTime } from '../../utils/reviewFilters'

interface ReviewCardProps {
  entry: ReviewEntry
  onClick?: () => void
}

const kindTone: Record<AssetKind, string> = {
  nodes: 'bg-blue-50 text-blue-600',
  resources: 'bg-emerald-50 text-emerald-600',
  agents: 'bg-violet-50 text-violet-600',
  knowledges: 'bg-amber-50 text-amber-600',
  skills: 'bg-cyan-50 text-cyan-600',
  workflows: 'bg-indigo-50 text-indigo-600',
}

/** 待审 / 已拒绝卡片：类型徽章 + 资产名 + 时间 + 来源 + 文件数（已拒绝额外显示原因） */
export const ReviewCard: FC<ReviewCardProps> = ({ entry, onClick }) => {
  const { t } = useTranslation('review')
  const isRejected = entry.status === 'rejected'
  return (
    <Card className="p-4 h-full flex flex-col" hoverable={!!onClick} onClick={onClick}>
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${kindTone[entry.kind]}`}>
            {reviewKindLabel(entry.kind)}
          </span>
          <h3 className="text-sm font-medium text-macos-text truncate" title={entry.name}>
            {entry.name}
          </h3>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {/* 基线已落后于线上：标出来，不静默禁用通过（点击时后端会给出原文错误） */}
          {entry.stale && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs whitespace-nowrap bg-orange-50 text-orange-600"
              title={t('card.staleTitle')}
            >
              <History size={12} />
              {t('card.stale')}
            </span>
          )}
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs whitespace-nowrap ${
              isRejected ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'
            }`}
          >
            {isRejected ? t('card.rejected') : t('card.pending')}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-macos-text-tertiary mb-3">
        <span className="inline-flex items-center gap-1">
          <Clock size={12} />
          {formatRelativeTime(entry.timestamp)}
        </span>
        <span>{entry.source === 'create' ? t('card.create') : t('card.update')}</span>
        <span className="inline-flex items-center gap-1">
          <FileText size={12} />
          {t('card.fileCount', { count: entryFileCount(entry) })}
        </span>
      </div>

      <div className="flex-1 rounded-lg bg-gray-50 p-3">
        <p className="text-xs text-macos-text-tertiary leading-relaxed line-clamp-3">
          {isRejected
            ? t('card.rejectReason', { reason: entry.reviewReason || '-' })
            : t('card.primaryFile', { path: entry.primaryRelPath || t('card.dataOnly') })}
        </p>
      </div>
    </Card>
  )
}

interface ReviewCommitCardProps {
  commit: ReviewCommitEntry
}

/** 已通过卡片：一条 commit 一张卡（hash / 提交信息 / 时间 / 类型与资产名） */
export const ReviewCommitCard: FC<ReviewCommitCardProps> = ({ commit }) => {
  const { t } = useTranslation('review')
  return (
  <Card className="p-4 h-full flex flex-col" hoverable={false}>
    <div className="flex items-start justify-between gap-2 mb-2">
      <div className="flex items-center gap-2 min-w-0">
        <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${kindTone[commit.kind]}`}>
          {reviewKindLabel(commit.kind)}
        </span>
        <h3 className="text-sm font-medium text-macos-text truncate" title={commit.name}>
          {commit.name}
        </h3>
      </div>
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs whitespace-nowrap shrink-0 bg-gray-100 text-gray-600">
        <ShieldCheck size={12} />
        {t('card.approved')}
      </span>
    </div>

    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-macos-text-tertiary mb-3">
      <span className="inline-flex items-center gap-1">
        <GitCommitHorizontal size={12} />
        <span className="font-mono">{commit.hash}</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <Clock size={12} />
        {formatRelativeTime(commit.date)}
      </span>
    </div>

    <div className="flex-1 rounded-lg bg-gray-50 p-3">
      <p className="text-xs text-macos-text-tertiary leading-relaxed line-clamp-3 break-all">
        {commit.message}
      </p>
    </div>
  </Card>
)
}
