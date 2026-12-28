import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import { AlertCircle, ArrowDownLeft, ArrowUpRight, Loader2, RefreshCw } from 'lucide-react'
import type { AssetKind, ReferenceNode } from '../../types'
import { fetchReferenceIn, fetchReferenceOut } from '../../utils/referenceApi'
import { openAssetDetail } from '../../utils/assetNavigation'
import { ReferenceKindChip } from './ReferenceKindChip'

interface AssetReferencesPanelProps {
  kind: AssetKind
  name: string
  className?: string
}

interface ReferenceState {
  incoming: ReferenceNode[]
  outgoing: ReferenceNode[]
}

const ReferenceRows: FC<{
  items: ReferenceNode[]
  empty: string
}> = ({ items, empty }) => {
  const { t } = useTranslation('review')
  if (items.length === 0) {
    return <p className="px-3 py-5 text-center text-xs text-macos-text-tertiary">{empty}</p>
  }
  return (
    <div className="divide-y divide-macos-border">
      {items.map((item) => (
        <button
          key={`${item.kind}/${item.name}`}
          type="button"
          disabled={item.missing}
          onClick={() => openAssetDetail(item.kind, item.name)}
          title={item.missing ? t('assetReferences.targetMissing', { path: item.path }) : item.path}
          className="flex w-full min-w-0 items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-macos-bg disabled:cursor-not-allowed disabled:opacity-60"
        >
          <ReferenceKindChip kind={item.kind} />
          <span className="min-w-0 flex-1 truncate text-sm text-macos-text">{item.name}</span>
          {item.missing && (
            <span className="shrink-0 rounded-md bg-macos-error/10 px-1.5 py-0.5 text-[11px] font-medium text-macos-error">
              {t('assetReferences.missing')}
            </span>
          )}
          {item.relation && (
            <span className="max-w-[42%] shrink-0 truncate rounded-full bg-macos-bg px-2 py-0.5 text-[11px] text-macos-text-secondary" title={item.relation}>
              {item.relation}
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

/** 六类资产详情共用的「被引用 / 引用」两栏。每次都实时读取线上已通过版本。 */
export const AssetReferencesPanel: FC<AssetReferencesPanelProps> = ({ kind, name, className = '' }) => {
  const { t } = useTranslation('review')
  const [referenceState, setReferenceState] = useState<ReferenceState>({ incoming: [], outgoing: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    Promise.all([fetchReferenceIn(kind, name), fetchReferenceOut(kind, name)])
      .then(([incoming, outgoing]) => {
        if (!cancelled) setReferenceState({ incoming, outgoing })
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [kind, name, reloadKey])

  return (
    <section className={`rounded-macos border border-macos-border bg-macos-card ${className}`}>
      <div className="flex items-center justify-between border-b border-macos-border px-3 py-2.5">
        <div>
          <h3 className="text-sm font-medium text-macos-text">{t('assetReferences.title')}</h3>
          <p className="mt-0.5 text-[11px] text-macos-text-tertiary">{t('assetReferences.hint')}</p>
        </div>
        <button
          type="button"
          onClick={() => setReloadKey((value) => value + 1)}
          disabled={loading}
          className="rounded-md p-1.5 text-macos-text-tertiary transition-colors hover:bg-macos-bg hover:text-macos-text-secondary disabled:cursor-not-allowed"
          title={t('assetReferences.reload')}
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 px-3 py-8 text-sm text-macos-text-tertiary">
          <Loader2 size={15} className="animate-spin" />
          {t('assetReferences.loading')}
        </div>
      ) : error ? (
        <div className="flex items-start gap-2 px-3 py-4 text-xs text-macos-error">
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-all">{error}</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-px bg-macos-border md:grid-cols-2">
          <div className="min-w-0 bg-macos-card">
            <div className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-macos-text-secondary">
              <ArrowDownLeft size={14} className="text-macos-text-tertiary" />
              {t('assetReferences.incoming')}
              <span className="text-macos-text-tertiary">({referenceState.incoming.length})</span>
            </div>
            <ReferenceRows items={referenceState.incoming} empty={t('assetReferences.incomingEmpty')} />
          </div>
          <div className="min-w-0 bg-macos-card">
            <div className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-macos-text-secondary">
              <ArrowUpRight size={14} className="text-macos-text-tertiary" />
              {t('assetReferences.outgoing')}
              <span className="text-macos-text-tertiary">({referenceState.outgoing.length})</span>
            </div>
            <ReferenceRows items={referenceState.outgoing} empty={t('assetReferences.outgoingEmpty')} />
          </div>
        </div>
      )}
    </section>
  )
}
