// 写入被审核队列接收后的统一反馈：toast 提示 + 刷新审核列表。
// 放在 store 之外，避免六个资产 store 各写一遍同样的提示逻辑。
import type { AssetKind } from '../types'
import { useToastStore } from '../stores/toastStore'
import { useReviewStore } from '../stores/reviewStore'
import { REVIEW_KIND_LABELS } from './reviewFilters'

export const notifyQueuedAsset = (kind: AssetKind, name: string): void => {
  useToastStore.getState().addToast(`已进入审核队列：${REVIEW_KIND_LABELS[kind]} ${name}`, 'info')
  // 审核页数据靠队列列表驱动，入队后立即刷新（失败不影响主流程）
  void useReviewStore.getState().loadLists().catch(() => {})
}

/**
 * 托管开启时，资产的创建/更新只会进入审核队列（store 已经弹过「已进入审核队列」），
 * 页面/弹窗不应再弹「创建成功 / 更新成功」这类与实际状态不符的提示。
 * 返回 true 表示调用方可以弹成功提示（未托管）。
 */
export const shouldShowAssetWriteSuccessToast = (managed: boolean): boolean => !managed
