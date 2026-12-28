import type { FC } from 'react'
import { AssetGraphModal } from './AssetGraph'
import { openAssetDetail } from '../../utils/assetNavigation'

/**
 * 资产图谱内嵌视图
 * 作为资产区域二级导航「资产图谱」的内容区，取代原先的自定义引用图画布。
 * 节点点击沿用 openAssetDetail 链路：跳到对应资产页面并用现有详情弹窗打开它。
 */
export const AssetGraphView: FC = () => {
  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <AssetGraphModal
        isOpen={false}
        embedded
        onClose={() => {}}
        onAssetClick={({ kind, name }) => openAssetDetail(kind, name)}
      />
    </div>
  )
}
