import type { FC } from 'react'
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
export const AssetHistoryModal: FC<AssetHistoryModalProps> = ({ isOpen, onClose, kind, name }) => (
  <Modal
    layoutKey={`asset-history-${kind}`}
    isOpen={isOpen}
    onClose={onClose}
    title={`变更历史 · ${name}`}
    size="xl"
  >
    <AssetHistorySection kind={kind} name={name} />
  </Modal>
)
