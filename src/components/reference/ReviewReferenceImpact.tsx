import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import { AlertCircle, ChevronDown, ChevronUp, Loader2, RefreshCw } from 'lucide-react'
import type { AssetKind, ReferenceImpactData } from '../../types'
import { fetchReferenceImpact } from '../../utils/referenceApi'
import { openAssetDetail } from '../../utils/assetNavigation'
import { ReferenceKindChip } from './ReferenceKindChip'
import { referenceImpactText } from './referenceGraphModel'

interface ReviewReferenceImpactProps {
  kind: AssetKind
  name: string
}

export const ReviewReferenceImpact: FC<ReviewReferenceImpactProps> = ({ kind, name }) => {
  const { t } = useTranslation('review')
  const [impact, setImpact] = useState<ReferenceImpactData>({ count: 0, references: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setExpanded(false)
    fetchReferenceImpact(kind, name)
      .then((next) => {
        if (!cancelled) setImpact(next)
      })
      .catch((reason) => {
        if (!cancelled) {
          setImpact({ count: 0, references: [] })
          setError(reason instanceof Error ? reason.message : String(reason))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [kind, name, reloadKey])

  return (
    <div className="mb-2 rounded-macos border border-macos-border bg-macos-card px-3 py-2">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        {loading ? (
          <>
            <Loader2 size={13} className="animate-spin text-macos-text-tertiary" />
            <span className="text-macos-text-tertiary">{t('referenceImpact.loading')}</span>
          </>
        ) : error ? (
          <>
            <AlertCircle size={13} className="shrink-0 text-macos-error" />
            <span className="min-w-0 flex-1 truncate text-macos-error" title={error}>{t('referenceImpact.readFailed', { error })}</span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                setReloadKey((value) => value + 1)
              }}
              className="shrink-0 text-macos-text-tertiary hover:text-macos-text"
              title={t('referenceImpact.retry')}
            >
              <RefreshCw size={13} />
            </button>
          </>
        ) : (
          <>
            <span className="font-medium text-macos-text">{referenceImpactText(impact.count)}</span>
            <span className="text-macos-text-tertiary">{t('referenceImpact.basedOnApproved')}</span>
            {impact.count > 0 && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  setExpanded((value) => !value)
                }}
                className="ml-auto inline-flex shrink-0 items-center gap-1 text-macos-text-secondary hover:text-macos-text"
              >
                {expanded ? t('referenceImpact.collapse') : t('referenceImpact.expand')}
                {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            )}
          </>
        )}
      </div>
      <p className="mt-1 text-[11px] text-macos-text-tertiary">{t('referenceImpact.hint')}</p>
      {expanded && impact.count > 0 && (
        <div className="mt-2 overflow-hidden rounded-macos border border-macos-border bg-macos-card">
          {impact.references.map((reference) => (
            <button
              key={`${reference.kind}/${reference.name}`}
              type="button"
              disabled={reference.missing}
              onClick={(event) => {
                event.stopPropagation()
                openAssetDetail(reference.kind, reference.name)
              }}
              className="flex w-full min-w-0 items-center gap-2 border-b border-macos-border px-3 py-2 text-left last:border-b-0 hover:bg-macos-bg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <ReferenceKindChip kind={reference.kind} />
              <span className="min-w-0 flex-1 truncate text-xs text-macos-text">{reference.name}</span>
              {reference.relation && (
                <span className="max-w-[42%] shrink-0 truncate rounded-full bg-macos-bg px-2 py-0.5 text-[10px] text-macos-text-secondary">
                  {reference.relation}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
