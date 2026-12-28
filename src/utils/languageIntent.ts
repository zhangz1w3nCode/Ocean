import type { AppLanguage } from '../types'

/**
 * 语言写入意图：单调代号 + 内存回写钩子。
 *
 * - 每次界面语言「确定要变」（initI18n / changeAppLanguage）都推进代号。
 * - rememberLastLanguage() 这类异步写盘在发起时捕获当前代号；真正写盘/回写内存前若代号已前进，
 *   说明期间又发生了更新的语言变化（快速切换、切项目），本次旧写入必须放弃，避免旧值覆盖新值。
 * - 内存回写钩子由 projectStore 注册：语言成功写盘后把 lastLanguage 同步进内存 appConfig，
 *   避免后续侧边栏折叠/导航重排用旧快照整体覆盖掉 lastLanguage。
 */
let languageEpoch = 0

export const noteLanguageChanged = (): number => {
  languageEpoch += 1
  return languageEpoch
}

export const captureLanguageEpoch = (): number => languageEpoch

export const isLanguageEpochCurrent = (epoch: number): boolean => epoch === languageEpoch

let appConfigMemoryHandler: ((patch: { lastLanguage: AppLanguage }) => void) | null = null

/** projectStore 启动时注册：把落盘成功后的语言同步到内存 appConfig。 */
export const registerAppConfigMemoryHandler = (
  handler: ((patch: { lastLanguage: AppLanguage }) => void) | null,
): void => {
  appConfigMemoryHandler = handler
}

/** 把最后成功持久化的语言同步到内存配置（未注册时静默跳过）。 */
export const applyAppConfigMemoryPatch = (patch: { lastLanguage: AppLanguage }): void => {
  appConfigMemoryHandler?.(patch)
}
