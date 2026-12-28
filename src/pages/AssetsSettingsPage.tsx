import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FC } from 'react'
import { AlertCircle, Clock, Link2, Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { normalizeLanguage } from '../i18n'
import { useAppStore } from '../stores/appStore'
import type { AppLanguage, ReferenceInitCounts } from '../types'
import {
  formatLastRunAt,
  parseReferenceIndexSetting,
  referenceIndexMetrics,
} from '../utils/referenceIndex'
import { executeReferenceInit } from '../utils/referenceIndexRun'
import { referenceIndexErrorText } from '../utils/referenceIndexCopy'

type CardStatus = 'idle' | 'running' | 'done' | 'failed'

const ZERO_COUNTS: ReferenceInitCounts = { upToDate: 0, queued: 0, pendingExists: 0, failed: 0 }

/**
 * 资产设置页：只放一张「引用索引」卡片（owner 选定方案 A，不做抽屉/弹窗/向导）。
 *
 * 数据链路：reference-init IPC → #146 的 referenceInit(root)（只入审核队列）→
 * 页面把 { lastRunAt, counts } read-merge-write 进 general.json 的 reference.index。
 * 视觉：页底 #F5F5F7、白卡 + #E5E5E5 细描边、中性灰按钮；状态色只出现在 6px 圆点与数字。
 */
export const AssetsSettingsPage: FC = () => {
  const { setCurrentPage, setReviewSubPage } = useAppStore()
  const { t, i18n } = useTranslation('assets')

  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState<CardStatus>('idle')
  const [counts, setCounts] = useState<ReferenceInitCounts>(ZERO_COUNTS)
  const [lastRunAt, setLastRunAt] = useState<string | null>(null)
  const [errorSummary, setErrorSummary] = useState<string | null>(null)
  // 请求期间组件可能已卸载（切页）：用 ref 丢弃迟到的 setState
  const mountedRef = useRef(true)
  // 状态更新是异步的：双击时 status 可能还是旧值，用 ref 做同步防重入
  const busyRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const language: AppLanguage = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language)
  const copy = useMemo(() => ({
    title: t('referenceIndex.title'),
    subtitle: t('referenceIndex.subtitle'),
    badge: {
      notStarted: t('referenceIndex.badge.notStarted'),
      running: t('referenceIndex.badge.running'),
      completed: t('referenceIndex.badge.completed'),
      failed: t('referenceIndex.badge.failed'),
    },
    lastRun: {
      label: t('referenceIndex.lastRun.label'),
      never: t('referenceIndex.lastRun.never'),
    },
    hint: t('referenceIndex.hint'),
    metrics: {
      upToDate: t('referenceIndex.metrics.upToDate'),
      queued: t('referenceIndex.metrics.queued'),
      pendingExists: t('referenceIndex.metrics.pendingExists'),
      failed: t('referenceIndex.metrics.failed'),
    },
    action: {
      initialize: t('referenceIndex.action.initialize'),
      initializing: t('referenceIndex.action.initializing'),
      reviewQueue: t('referenceIndex.action.reviewQueue'),
    },
    running: {
      label: t('referenceIndex.running.label'),
      hint: t('referenceIndex.running.hint'),
    },
  }), [i18n.resolvedLanguage, t])
  const metrics = useMemo(() => referenceIndexMetrics(counts), [counts])
  const lastRunText = lastRunAt ? formatLastRunAt(lastRunAt) ?? copy.lastRun.never : copy.lastRun.never

  // 挂载时读 general.json 的 reference.index，回显「上次运行」与上次指标。
  // 文案语言统一由 main 的 assets 命名空间/i18next 管理，不再读取临时字典。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await window.electronAPI?.loadGeneralSettings?.()
        if (cancelled || !mountedRef.current) return
        const settings = res?.success ? res.settings : null
        const index = parseReferenceIndexSetting(settings)
        if (index) {
          setLastRunAt(index.lastRunAt)
          setCounts(index.counts)
          if (index.counts.failed > 0) {
            setStatus('failed')
            setErrorSummary(referenceIndexErrorText(language, 'lastRunFailed', index.counts.failed))
          } else {
            setStatus('done')
          }
        }
      } finally {
        if (!cancelled && mountedRef.current) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [language])

  const run = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    setStatus('running')
    setErrorSummary(null)
    try {
      const outcome = await executeReferenceInit(window.electronAPI, language)
      if (!mountedRef.current) return
      // 入口失败没有新账本：保留上一次成功的指标，只更新失败徽标与摘要
      if (outcome.lastRunAt) {
        setCounts(outcome.counts)
        setLastRunAt(outcome.lastRunAt)
      }
      setStatus(outcome.status)
      setErrorSummary(outcome.errorSummary)
    } finally {
      busyRef.current = false
    }
  }, [language])

  const openReviewQueue = useCallback(() => {
    setReviewSubPage('manage')
    setCurrentPage('review')
  }, [setCurrentPage, setReviewSubPage])

  // 读取中：保留原占位空态样式（图标 + 灰色 spinner）。
  // 此时 general.json 还没读出来，不放任何文案，避免首帧闪烁。
  if (loading) {
    return (
      <div className="h-full flex items-center justify-center bg-[#F5F5F7]">
        <div className="text-center">
          <Settings size={48} className="mx-auto mb-4 text-[#8E8E93]" strokeWidth={1.5} />
          <span
            className="mx-auto block h-5 w-5 animate-spin rounded-full border-2 border-[#E5E5E5] border-t-[#8E8E93]"
            aria-hidden="true"
          />
        </div>
      </div>
    )
  }

  const badge = status === 'running'
    ? { text: copy.badge.running, dot: '#8E8E93' }
    : status === 'done'
      ? { text: copy.badge.completed, dot: '#34C759' }
      : status === 'failed'
        ? { text: copy.badge.failed, dot: '#FF3B30' }
        : { text: copy.badge.notStarted, dot: '#8E8E93' }
  const running = status === 'running'
  const metricTone: Record<string, string> = {
    upToDate: counts.upToDate > 0 ? 'text-[#34C759]' : 'text-[#1D1D1F]',
    queued: counts.queued > 0 ? 'text-[#FF9500]' : 'text-[#1D1D1F]',
    pendingExists: 'text-[#1D1D1F]',
    failed: counts.failed > 0 ? 'text-[#FF3B30]' : 'text-[#1D1D1F]',
  }

  return (
    <div className="h-full overflow-y-auto bg-[#F5F5F7]">
      <div className="mx-auto w-full max-w-3xl px-6 py-6">
        <section
          className="rounded-xl border border-[#E5E5E5] bg-white shadow-sm"
          aria-label={copy.title}
          data-testid="reference-index-card"
        >
          {/* 标题区：左侧 Link 图标 + 标题/副标题，右上灰色状态徽标 */}
          <header className="flex items-start justify-between gap-4 border-b border-[#F0F0F0] px-5 py-4">
            <div className="flex min-w-0 items-start gap-3">
              <span className="flex h-[30px] w-[30px] flex-none items-center justify-center rounded-lg border border-[#D1D5DB] bg-white text-[#374151]">
                <Link2 size={16} strokeWidth={1.8} />
              </span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold leading-snug text-[#1D1D1F]">{copy.title}</h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-[#8E8E93]">{copy.subtitle}</p>
              </div>
            </div>
            <span
              className="inline-flex flex-none items-center gap-1 rounded-md bg-[#F0F0F2] px-2 py-0.5 text-[10.5px] leading-5 text-[#374151]"
              role="status"
              aria-live="polite"
              data-testid="reference-index-badge"
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: badge.dot }} />
              {badge.text}
            </span>
          </header>

          <div className="flex flex-col gap-3.5 px-5 py-4">
            {/* 状态行：上次运行 + 时间 / 从未运行 */}
            <div className="flex items-center gap-2 text-[12px] text-[#6E6E73]" data-testid="reference-index-last-run">
              <Clock size={13} strokeWidth={1.6} className="text-[#8E8E93]" />
              <span>{copy.lastRun.label}</span>
              <strong className="font-medium text-[#1D1D1F]">{lastRunText}</strong>
            </div>

            {running ? (
              <div className="flex flex-col gap-2" data-testid="reference-index-running">
                <div className="flex items-center justify-between gap-3 text-[12px]">
                  <span className="flex items-center gap-2 text-[#1D1D1F]">
                    <span
                      className="h-4 w-4 flex-none animate-spin rounded-full border-2 border-[#E5E5E5] border-t-[#8E8E93]"
                      aria-hidden="true"
                    />
                    <span className="font-medium">{copy.running.label}</span>
                  </span>
                </div>
                {/* 不确定进度：灰阶往返条，不伪造百分比 */}
                <div
                  className="relative h-1 overflow-hidden rounded-full bg-[#E5E5E5]"
                  role="progressbar"
                  aria-label={copy.running.label}
                  aria-valuetext={copy.running.label}
                  data-testid="reference-index-progress"
                >
                  <span className="absolute inset-y-0 left-0 w-1/3 rounded-full bg-[#8E8E93] animate-reference-indeterminate" />
                </div>
                <p className="text-[11px] leading-relaxed text-[#8E8E93]">{copy.running.hint}</p>
              </div>
            ) : (
              <p className="text-[12px] leading-relaxed text-[#6E6E73]" data-testid="reference-index-hint">
                {copy.hint}
              </p>
            )}

            {/* 四指标：横排四格，细边框分隔 */}
            <div className="grid grid-cols-4 overflow-hidden rounded-lg border border-[#F0F0F0]" data-testid="reference-index-metrics">
              {metrics.map((metric, i) => (
                <div
                  key={metric.key}
                  className={`min-w-0 bg-white px-3 py-3 ${i < metrics.length - 1 ? 'border-r border-[#F0F0F0]' : ''}`}
                  data-metric={metric.key}
                >
                  <div className="mb-1.5 truncate text-[10.5px] leading-none text-[#8E8E93]">
                    {copy.metrics[metric.key]}
                  </div>
                  <div
                    className={`text-xl font-semibold leading-none tracking-tight ${metricTone[metric.key]}`}
                    data-testid={`reference-index-metric-${metric.key}`}
                  >
                    {metric.value}
                  </div>
                </div>
              ))}
            </div>

            {/* 两个按钮：主 = 灰底灰描边（与各页「新建」一致），次 = 白底描边 */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void run()}
                disabled={running}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D1D5DB] bg-[#E5E7EB] px-3.5 py-2 text-sm font-medium text-[#374151] transition-colors hover:bg-[#E8EAED] disabled:cursor-not-allowed disabled:opacity-60"
                data-testid="reference-index-initialize"
              >
                {running ? (
                  <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-[#D1D5DB] border-t-[#8E8E93]" aria-hidden="true" />
                ) : (
                  <Link2 size={14} strokeWidth={1.8} aria-hidden="true" />
                )}
                {running ? copy.action.initializing : copy.action.initialize}
              </button>
              <button
                type="button"
                onClick={openReviewQueue}
                className="rounded-lg border border-[#D1D5DB] bg-white px-3.5 py-2 text-sm font-medium text-[#374151] transition-colors hover:bg-[#F0F0F2]"
                data-testid="reference-index-open-review"
              >
                {copy.action.reviewQueue}
              </button>
            </div>

            {/* 失败摘要：白底细边 + 小错误图标，一行；不做大色块 */}
            {status === 'failed' && errorSummary && (
              <div
                className="flex items-center gap-2 rounded-lg border border-[#E5E5E5] bg-white px-3 py-2 text-[11.5px] text-[#6E6E73]"
                data-testid="reference-index-error"
                title={errorSummary}
              >
                <AlertCircle size={13} strokeWidth={1.8} className="flex-none text-[#FF3B30]" aria-hidden="true" />
                <span className="min-w-0 truncate">{errorSummary}</span>
              </div>
            )}

            {/* 底部弱化提示（同说明文案） */}
            <p className="text-[11px] leading-relaxed text-[#8E8E93]">{copy.hint}</p>
          </div>
        </section>
      </div>
    </div>
  )
}
