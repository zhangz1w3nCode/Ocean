import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '../ui'
import type { AssetKind } from '../../types'
import { AssetHistorySection } from './AssetHistorySection'

interface AssetHistoryModalProps {
  isOpen: boolean
  onClose: () => void
  kind: AssetKind
  name: string
}

/** 资产卡片上的「历史版本」入口：弹窗内即 AssetHistorySection */
export const AssetHistoryModal: FC<AssetHistoryModalProps> = ({ isOpen, onClose, kind, name }) => {
  const { t } = useTranslation('review')
  return (
  <Modal
    layoutKey={`asset-history-${kind}`}
    isOpen={isOpen}
    onClose={onClose}
    title={t('history.title', { name })}
    size="xl"
  >
    <AssetHistorySection kind={kind} name={name} />
  </Modal>
)
}
