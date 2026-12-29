import type { ReactElement, Ref } from 'react'
import { useTranslation } from 'react-i18next'

/**
 * 分页列表底部唯一的视觉增量：一行加载态 + “已加载 x / y”。
 * 卡片与栅格本身不改。
 */
export function AssetListFooter({
  kind,
  loaded,
  total,
  loading,
  sentinelRef,
}: {
  kind: string
  loaded: number
  total: number
  loading: boolean
  sentinelRef?: Ref<HTMLDivElement>
}): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div
      ref={sentinelRef}
      className="mt-4 flex h-8 items-center justify-center gap-2 text-xs text-macos-text-tertiary"
      data-testid="asset-list-footer"
      data-asset-page={kind}
    >
      {loading ? <span data-testid="asset-list-loading">{t('assetList.loading')}</span> : null}
      <span data-testid="asset-list-count" data-asset-page={kind} data-loaded={loaded} data-total={total}>
        {t('assetList.loaded', { loaded, total })}
      </span>
    </div>
  )
}
