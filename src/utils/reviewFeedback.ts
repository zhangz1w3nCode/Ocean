// 写入被审核队列接收后的统一反馈：toast 提示 + 刷新待审角标。
// 放在 store 之外，避免六个资产 store 各写一遍同样的提示逻辑。
import type { AssetKind } from '../types'
import { useToastStore } from '../stores/toastStore'
import { useReviewStore } from '../stores/reviewStore'
import { REVIEW_KIND_LABELS } from './reviewFilters'

export const notifyQueuedAsset = (kind: AssetKind, name: string): void => {
  useToastStore.getState().addToast(`已进入审核队列：${REVIEW_KIND_LABELS[kind]} ${name}`, 'info')
  // 角标数据靠队列列表驱动，入队后立即刷新（失败不影响主流程）
  void useReviewStore.getState().loadLists().catch(() => {})
}

/** 删除等结构性操作在托管期间禁用时的统一提示语 */
export const MANAGED_STRUCTURAL_HINT = '审核托管已开启：改动会先进入审核队列，删除/重命名暂不可用'
