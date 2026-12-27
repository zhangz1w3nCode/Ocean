import type { AssetKind } from '../types'
import { useAppStore } from '../stores/appStore'

/** 跳到对应资产所在页面，并请求该页面用现有详情弹窗打开它。 */
export function openAssetDetail(kind: AssetKind, name: string): void {
  useAppStore.getState().requestAssetDetail(kind, name)
}
