import type { FC } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Database, RefreshCw } from 'lucide-react'
import { Button, Switch } from '../ui'
import { ToggleCard } from './ToggleCard'
import { useToastStore } from '../../stores/toastStore'
import {
  assetIndexProgressPercent,
  assetIndexDirtyLine,
  assetIndexStatusLine,
  formatIndexTimestamp,
  type AssetIndexApi,
  type AssetIndexTranslate,
  type AssetIndexStatus,
  parseAssetIndexStatus,
} from '../../utils/assetIndex'

/** 构建中轮询间隔：进度来自真实 worker 消息，不做假进度。 */
const POLL_INTERVAL_MS = 400
const STATUS_POLL_INTERVAL_MS = 2_000

/**
 * 设置 → 索引：一张「资产索引」卡片（与 工作流 → 设置 的 LLM 审核卡片同一组件/视觉）。
 *
 * 数据链路：IPC index-get-status / index-set-enabled / index-rebuild / index-set-auto-sync
 * → 主进程 assetIndex 管理器（worker_threads 构建）
 * → 开关/自动同步/最近同步持久化在 <项目>/.ocean/setting/index.json。
 */
export const AssetIndexSettings: FC = () => {
  const { t } = useTranslation('settings')
  const { addToast } = useToastStore()
  const api = window.electronAPI as unknown as AssetIndexApi | undefined
  const translate = t as unknown as AssetIndexTranslate
  const [status, setStatus] = useState<AssetIndexStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const mountedRef = useRef(true)
  const busyRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const applyResponse = useCallback((response: any): AssetIndexStatus | null => {
    if (response?.success && response.status) {
      const parsed = parseAssetIndexStatus(response.status)
      if (mountedRef.current) setStatus(parsed)
      return parsed
    }
    if (mountedRef.current) {
      // 主进程不可用（网页端/未构建 dist）：页面显示不可用，不冒成功态
      setStatus((prev) => prev ?? null)
      const code = typeof response?.error === 'string' ? response.error : 'unavailable'
      addToast(t('index.error.toast', { detail: code }), 'error')
    }
    return null
  }, [addToast, translate])

  const refresh = useCallback(async (): Promise<AssetIndexStatus | null> => {
    try {
      const response = await api?.indexGetStatus?.()
      if (response?.success && response.status) {
        const parsed = parseAssetIndexStatus(response.status)
        if (mountedRef.current) setStatus(parsed)
        return parsed
      }
      return null
    } catch {
      // 轮询失败不弹 toast；用户主动操作仍走 applyResponse 的可见错误提示。
      return null
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await api?.indexGetStatus?.()
        if (cancelled || !mountedRef.current) return
        if (response?.success) {
          setStatus(parseAssetIndexStatus(response.status))
        } else {
          setStatus(null)
        }
      } finally {
        if (!cancelled && mountedRef.current) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 构建中轮询：worker 真实进度 → 状态行/进度条
  useEffect(() => {
    if (status?.state !== 'building') return
    const timer = setInterval(() => {
      void refresh()
    }, POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [status?.state, refresh])

  // 非构建态也低频刷新，确保 CLI 改 index.json 后桌面端无需重启即可看到。
  useEffect(() => {
    if (loading || status?.state === 'building') return
    const timer = setInterval(() => {
      void refresh()
    }, STATUS_POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [loading, status?.state, refresh])

  const handleToggle = useCallback(async (next: boolean) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const response = await api?.indexSetEnabled?.(next)
      applyResponse(response)
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }, [applyResponse])

  const handleRebuild = useCallback(async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const response = await api?.indexRebuild?.()
      const next = applyResponse(response)
      if (next?.state === 'building') {
        addToast(t('index.toast.rebuildStarted'), 'success')
      }
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }, [addToast, applyResponse, translate])

  const handleAutoToggle = useCallback(async (next: boolean) => {
    if (busyRef.current || !status) return
    busyRef.current = true
    setBusy(true)
    try {
      const response = await api?.indexSetAutoSync?.(next, status.autoSync.intervalMinutes)
      applyResponse(response)
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }, [applyResponse, status])

  const handleIntervalChange = useCallback(async (intervalMinutes: number) => {
    if (busyRef.current || !status) return
    busyRef.current = true
    setBusy(true)
    try {
      const response = await api?.indexSetAutoSync?.(status.autoSync.enabled, intervalMinutes)
      applyResponse(response)
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }, [applyResponse, status])

  const enabled = status?.enabled === true
  const building = status?.state === 'building'
  const percent = assetIndexProgressPercent(status)
  const statusText = loading ? t('index.state.loading') : assetIndexStatusLine(translate, status)
  const dirtyText = loading ? null : status ? assetIndexDirtyLine(translate, status) : null
  const intervals = [...new Set([1, 5, 15, 30, 60, status?.autoSync.intervalMinutes ?? 15])].sort((a, b) => a - b)

  return (
    <>
      <div className="h-16 px-6 flex items-center justify-end" />

      <div className="flex-1 p-6 overflow-y-auto">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center gap-2 mb-6">
            <Database size={20} className="text-macos-text-secondary" strokeWidth={1.5} />
            <h2 className="text-base font-medium text-macos-text">{t('nav.index')}</h2>
          </div>

          <div className="flex flex-col gap-4">
            <ToggleCard
              testId="asset-index-card"
              switchTestId="asset-index-switch"
              icon={<Database size={16} className="text-macos-text-secondary" />}
              title={t('index.title')}
              description={t('index.description')}
              checked={enabled}
              onToggle={handleToggle}
              disabled={busy || building}
            >
              <div className="mt-3 flex flex-col gap-2">
                <div
                  className="flex items-center gap-2 text-xs text-macos-text-secondary"
                  data-testid="asset-index-status"
                  data-state={status?.state ?? 'unavailable'}
                  data-source-mode={status?.lastSync.mode ?? status?.sourceMode ?? 'none'}
                  data-source-commit={status?.lastSync.commit ?? status?.sourceCommit ?? ''}
                  data-source-fetched-at={status?.lastSync.syncedAt ?? status?.sourceFetchedAt ?? ''}
                >
                  {status?.state === 'failed' && (
                    <AlertCircle size={13} strokeWidth={1.8} className="flex-none text-[#FF3B30]" aria-hidden="true" />
                  )}
                  <span className="min-w-0 break-words">{statusText}</span>
                </div>

                {dirtyText && (
                  <div
                    className="flex items-start gap-2 text-xs text-macos-text-secondary"
                    data-testid="asset-index-dirty-warning"
                  >
                    <AlertCircle size={13} strokeWidth={1.8} className="mt-px flex-none text-[#FF9F0A]" aria-hidden="true" />
                    <span className="min-w-0 break-words">{dirtyText}</span>
                  </div>
                )}

                {status && (
                  <div
                    className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-macos-text-secondary"
                    data-testid="asset-index-sync-meta"
                    data-branch={status.lastSync.branch ?? status.sourceBranch ?? ''}
                    data-commit={status.lastSync.commit ?? status.sourceCommit ?? ''}
                    data-synced-at={status.lastSync.syncedAt ?? status.sourceFetchedAt ?? ''}
                    data-mode={status.lastSync.mode ?? status.sourceMode ?? ''}
                  >
                    <span>{t('index.branch')}</span><span className="min-w-0 break-all">{status.lastSync.branch ?? status.sourceBranch ?? '—'}</span>
                    <span>{t('index.commit')}</span><span className="font-mono">{(status.lastSync.commit ?? status.sourceCommit)?.slice(0, 7) ?? '—'}</span>
                    <span>{t('index.lastSync')}</span><span>{formatIndexTimestamp(status.lastSync.syncedAt ?? status.sourceFetchedAt) ?? '—'}</span>
                    <span>{t('index.mode')}</span><span>{status.lastSync.mode ?? status.sourceMode ?? '—'}</span>
                  </div>
                )}

                {status?.warning && (
                  <div className="flex items-start gap-2 text-xs text-macos-text-secondary" data-testid="asset-index-warning">
                    <AlertCircle size={13} strokeWidth={1.8} className="mt-px flex-none text-[#FF9F0A]" aria-hidden="true" />
                    <span className="min-w-0 break-words">{t('index.warning.syncDegraded')}</span>
                  </div>
                )}

                {enabled && status && (
                  <div className="mt-2 rounded-md border border-gray-100 p-3" data-testid="asset-index-auto-sync">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-sm text-macos-text">{t('index.autoSync.title')}</div>
                        <div className="mt-1 text-xs text-macos-text-tertiary">{t('index.autoSync.description')}</div>
                      </div>
                      <Switch
                        checked={status.autoSync.enabled}
                        onChange={(next) => void handleAutoToggle(next)}
                        size="sm"
                        disabled={busy || building}
                      />
                    </div>
                    <label className="mt-3 flex items-center gap-2 text-xs text-macos-text-secondary">
                      <span>{t('index.autoSync.interval')}</span>
                      <select
                        className="rounded border border-gray-200 bg-transparent px-2 py-1 text-xs text-macos-text"
                        value={status.autoSync.intervalMinutes}
                        onChange={(event) => void handleIntervalChange(Number(event.target.value))}
                        disabled={busy || building}
                        data-testid="asset-index-auto-interval"
                      >
                        {intervals.map((minutes) => (
                          <option key={minutes} value={minutes}>{t('index.autoSync.minutes', { count: minutes })}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}

                {building && (
                  <div
                    className="h-1 w-full overflow-hidden rounded-full bg-[#E5E5E5]"
                    role="progressbar"
                    aria-label={t('index.progressLabel')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    data-testid="asset-index-progress"
                    data-percent={percent}
                  >
                    <span
                      className="block h-full rounded-full bg-[#8E8E93] transition-[width] duration-300"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                )}

                {enabled && (
                  <div className="mt-1 flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleRebuild()}
                      disabled={busy || building}
                      data-testid="asset-index-rebuild"
                    >
                      <RefreshCw size={14} className="mr-1.5" />
                      {building ? t('index.rebuilding') : t('index.rebuild')}
                    </Button>
                  </div>
                )}
              </div>
            </ToggleCard>
          </div>
        </div>
      </div>
    </>
  )
}
