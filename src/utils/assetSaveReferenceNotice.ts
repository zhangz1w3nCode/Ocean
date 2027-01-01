import i18n from '../i18n'
import type { AssetSaveOutcome } from '../types'

// unresolved reason 的展示文案；未知 reason 原样展示，避免主进程新增分类时丢提示。
const unresolvedReason = (reason: string): string => {
  const key = `reference:saveNotice.reason.${reason}`
  return i18n.exists(key) ? i18n.t(key) : reason
}

/**
 * 把保存结果里「没进入引用图」的链接转成可直接 addToast 的 warning 文案。
 *
 * - malformed-wikilink 已由 referenceUnresolved 逐条给出，跳过 warning 防止一条链接两次提示；
 * - library/codebase/index/局部节点属于设计内忽略，只有 non-asset 需要提醒；
 * - 按最终展示文案去重，relation 不同但展示相同的重复项只提示一次。
 */
export function assetSaveReferenceNotices(
  outcome: Pick<AssetSaveOutcome, 'referenceUnresolved' | 'referenceIgnored' | 'referenceWarnings'>,
): string[] {
  const notices: string[] = []
  const seen = new Set<string>()
  const push = (message: unknown): void => {
    const text = String(message ?? '').trim()
    if (!text || seen.has(text)) return
    seen.add(text)
    notices.push(text)
  }

  for (const warning of outcome.referenceWarnings ?? []) {
    if (warning.code === 'malformed-wikilink') continue
    push(warning.message)
  }
  for (const link of outcome.referenceUnresolved ?? []) {
    push(i18n.t('reference:saveNotice.unresolved', { raw: link.raw, reason: unresolvedReason(link.reason) }))
  }
  for (const link of outcome.referenceIgnored ?? []) {
    if (link.reason !== 'non-asset') continue
    push(i18n.t('reference:saveNotice.ignoredNonAsset', { raw: link.raw }))
  }
  return notices
}
