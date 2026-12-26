import type { FC } from 'react'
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
  compact?: boolean
}

export const ReviewReferenceImpact: FC<ReviewReferenceImpactProps> = ({ kind, name, compact = false }) => {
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
    <div className={compact
      ? 'rounded-md border border-gray-200 bg-white px-2.5 py-1.5'
      : 'mb-2 rounded-lg border border-gray-100 bg-gray-50 px-3 py-2'}
    >
      <div className="flex min-w-0 items-center gap-2 text-xs">
        {loading ? (
          <>
            <Loader2 size={13} className="animate-spin text-gray-400" />
            <span className="text-macos-text-tertiary">正在读取已通过版本的引用关系…</span>
          </>
        ) : error ? (
          <>
            <AlertCircle size={13} className="shrink-0 text-red-500" />
            <span className="min-w-0 flex-1 truncate text-red-600" title={error}>引用影响读取失败：{error}</span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                setReloadKey((value) => value + 1)
              }}
              className="shrink-0 text-gray-500 hover:text-gray-700"
              title="重试"
            >
              <RefreshCw size={13} />
            </button>
          </>
        ) : (
          <>
            <span className="font-medium text-macos-text">{referenceImpactText(impact.count)}</span>
            <span className="text-macos-text-tertiary">（基于已通过版本）</span>
            {impact.count > 0 && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  setExpanded((value) => !value)
                }}
                className="ml-auto inline-flex shrink-0 items-center gap-1 text-gray-500 hover:text-gray-700"
              >
                {expanded ? '收起' : '展开列表'}
                {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            )}
          </>
        )}
      </div>
      {!compact && (
        <p className="mt-1 text-[11px] text-macos-text-tertiary">按直接入向资产去重；线上数据不包含本条待审改动</p>
      )}
      {expanded && impact.count > 0 && (
        <div className="mt-2 overflow-hidden rounded-lg border border-gray-200 bg-white">
          {impact.references.map((reference) => (
            <button
              key={`${reference.kind}/${reference.name}`}
              type="button"
              disabled={reference.missing}
              onClick={(event) => {
                event.stopPropagation()
                openAssetDetail(reference.kind, reference.name)
              }}
              className="flex w-full min-w-0 items-center gap-2 border-b border-gray-100 px-3 py-2 text-left last:border-b-0 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <ReferenceKindChip kind={reference.kind} />
              <span className="min-w-0 flex-1 truncate text-xs text-macos-text">{reference.name}</span>
              {reference.relation && (
                <span className="max-w-[42%] shrink-0 truncate rounded-full bg-gray-100 px-2 py-0.5 text-[10px] text-gray-500">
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
