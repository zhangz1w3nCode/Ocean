import type { FC } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Database, RefreshCw } from 'lucide-react'
import { Button } from '../ui'
import { ToggleCard } from './ToggleCard'
import { useToastStore } from '../../stores/toastStore'
import {
  assetIndexProgressPercent,
  assetIndexDirtyLine,
  assetIndexStatusLine,
  type AssetIndexApi,
  type AssetIndexTranslate,
  type AssetIndexStatus,
  parseAssetIndexStatus,
} from '../../utils/assetIndex'

/** 构建中轮询间隔：进度来自真实 worker 消息，不做假进度。 */
const POLL_INTERVAL_MS = 400

/**
 * 设置 → 索引：一张「资产索引」卡片（与 工作流 → 设置 的 LLM 审核卡片同一组件/视觉）。
 *
 * 数据链路：IPC index-get-status / index-set-enabled / index-rebuild
 * → 主进程 assetIndex 管理器（worker_threads 构建）
 * → 开关持久化在 <项目>/.ocean/setting/general.json 的 assetIndex.enabled（read-merge-write）。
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
    const response = await api?.indexGetStatus?.()
    return applyResponse(response)
  }, [applyResponse])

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

  const enabled = status?.enabled === true
  const building = status?.state === 'building'
  const percent = assetIndexProgressPercent(status)
  const statusText = loading ? t('index.state.loading') : assetIndexStatusLine(translate, status)
  const dirtyText = loading ? null : status ? assetIndexDirtyLine(translate, status) : null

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
                  data-source-mode={status?.sourceMode ?? 'none'}
                  data-source-commit={status?.sourceCommit ?? ''}
                  data-source-fetched-at={status?.sourceFetchedAt ?? ''}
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
