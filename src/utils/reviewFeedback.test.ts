import { beforeEach, describe, expect, it } from 'vitest'
import { getUnchangedAssetMessage, notifyQueuedAsset, notifyUnchangedAsset, shouldShowAssetWriteSuccessToast } from './reviewFeedback'
import { useToastStore } from '../stores/toastStore'

beforeEach(() => {
  useToastStore.setState({ toasts: [] })
})

describe('reviewFeedback', () => {
  it('托管开启时不再弹「创建/更新成功」，未托管时保留原成功提示', () => {
    expect(shouldShowAssetWriteSuccessToast(true)).toBe(false)
    expect(shouldShowAssetWriteSuccessToast(false)).toBe(true)
  })

  it('入队只产生一条 toast（弹窗不应再叠加成功提示）', () => {
    notifyQueuedAsset('nodes', '验收节点A')
    const toasts = useToastStore.getState().toasts
    expect(toasts).toHaveLength(1)
    expect(toasts[0].message).toBe('已进入审核队列：节点 验收节点A')
    expect(toasts[0].type).toBe('info')
  })

  it('无内容变更只弹「与线上无差异，未入队」（与 CLI 同一句），不能同时弹入队', () => {
    notifyUnchangedAsset()
    const toasts = useToastStore.getState().toasts
    expect(toasts).toHaveLength(1)
    expect(toasts[0].message).toBe(getUnchangedAssetMessage())
    expect(toasts[0].message).toBe('与线上无差异，未入队')
    expect(toasts.some((t) => t.message.includes('已进入审核队列'))).toBe(false)
  })
})
