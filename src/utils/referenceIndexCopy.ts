import i18n from '../i18n'
import type { AppLanguage } from '../types'

// 引用索引的固定错误摘要。页面正文统一由 useTranslation('assets') 提供；
// 这里保留非 React 流程可直接调用的错误本地化入口，避免在工具层复制字典。
const fixedT = (language: AppLanguage) => i18n.getFixedT(language, 'assets')

type CountErrorKey = 'itemsFailed' | 'lastRunFailed'
type PlainErrorKey = 'notManaged' | 'repoUnavailable' | 'headUnreadable' | 'unexpected' | 'unavailable'

export const referenceIndexErrorText = (
  language: AppLanguage,
  key: CountErrorKey,
  count: number,
): string => String(fixedT(language)(`referenceIndex.error.${key}`, { count }))

export const referenceIndexError = (language: AppLanguage, key: PlainErrorKey): string =>
  String(fixedT(language)(`referenceIndex.error.${key}`))

/**
 * 把 core/主进程返回的错误文案压缩成一句摘要。
 * EN 模式不直接渲染中文原文（core 的错误文案是中文），只输出英文摘要；
 * ZH 模式保留原文，保证排查时信息不丢失。
 */
export const summarizeReferenceInitError = (
  rawError: string | null | undefined,
  language: AppLanguage,
): string => {
  const raw = (rawError ?? '').trim()
  let headline = referenceIndexError(language, 'unexpected')
  let known = false
  if (raw.includes('尚未开启资产托管')) {
    headline = referenceIndexError(language, 'notManaged')
    known = true
  } else if (raw.includes('资产托管仓库不可用')) {
    headline = referenceIndexError(language, 'repoUnavailable')
    known = true
  } else if (raw.includes('无法读取托管分支 HEAD')) {
    headline = referenceIndexError(language, 'headUnreadable')
    known = true
  }
  // EN 只给英文摘要（core 原文是中文，直接展示会破坏零中文）
  if (language === 'en-US') return headline
  if (!raw) return headline
  // ZH：core 的分类文案已经是完整句子，直接展示；未知异常补上标题，避免只剩 "Error: ..."
  return known ? raw : `${headline}：${raw}`
}
