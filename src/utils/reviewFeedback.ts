// 写入被审核队列接收后的统一反馈：toast 提示 + 刷新审核列表。
// 放在 store 之外，避免六个资产 store 各写一遍同样的提示逻辑。
import type { AssetKind } from '../types'
import { useToastStore } from '../stores/toastStore'
import { useReviewStore } from '../stores/reviewStore'
import { reviewKindLabel } from './reviewFilters'
import i18n from '../i18n'

// 「无内容变更不入队」的统一措辞：与 CLI 完全同一句（electron/bin/ocean.ts 的 printWriteResult）。
// 托管态下剥离审核字段后与线上一致时，队列与线上都不动，UI 不能再报「已进入审核队列」。
// 必须在调用时求值：模块在 main.tsx 的静态 import 阶段被求值，早于 initI18n()，
// 顶层常量会把空串永久固化下来。
export const getUnchangedAssetMessage = (): string => i18n.t('review:feedback.unchanged')

export const notifyQueuedAsset = (kind: AssetKind, name: string): void => {
  useToastStore.getState().addToast(i18n.t('review:feedback.queued', { kind: reviewKindLabel(kind), name }), 'info')
  // 审核页数据靠队列列表驱动，入队后立即刷新（失败不影响主流程）
  void useReviewStore.getState().loadLists().catch(() => {})
}

/**
 * 托管态下「与线上无差异，未入队」：没有产生待审，不要刷新审核列表，也不加资产名（与 CLI 同一句）。
 */
export const notifyUnchangedAsset = (): void => {
  useToastStore.getState().addToast(getUnchangedAssetMessage(), 'info')
}

/**
 * 托管开启时，资产的创建/更新只会进入审核队列（store 已经弹过「已进入审核队列」），
 * 页面/弹窗不应再弹「创建成功 / 更新成功」这类与实际状态不符的提示。
 * 返回 true 表示调用方可以弹成功提示（未托管）。
 */
export const shouldShowAssetWriteSuccessToast = (managed: boolean): boolean => !managed
