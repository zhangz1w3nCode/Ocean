import i18n, { type Resource } from 'i18next'
import { initReactI18next } from 'react-i18next'
import type { AppLanguage } from '../types'
import zhCNCommon from './locales/zh-CN/common.json'
import zhCNSettings from './locales/zh-CN/settings.json'
import enUSCommon from './locales/en-US/common.json'
import enUSSettings from './locales/en-US/settings.json'

/**
 * 界面语言基础设施。
 * - 资源按命名空间拆分：common（主侧边栏等全局文案）+ settings（设置模块）。
 * - 首屏前由 main.tsx 先 loadAppConfig() 再 initI18n()，避免先渲染中文再闪切成英文。
 * - 本 PR 未迁移的业务页面在 en-US 下按 fallbackLng 回落到中文，不做半截翻译。
 */
export const SUPPORTED_LANGUAGES: readonly AppLanguage[] = ['zh-CN', 'en-US']
export const DEFAULT_LANGUAGE: AppLanguage = 'zh-CN'

export const isAppLanguage = (value: unknown): value is AppLanguage =>
  value === 'zh-CN' || value === 'en-US'

/** 缺失或非法值一律回落默认中文，避免历史配置把界面打到未知语言。 */
export const normalizeLanguage = (value: unknown): AppLanguage =>
  isAppLanguage(value) ? value : DEFAULT_LANGUAGE

const resources: Resource = {
  'zh-CN': { common: zhCNCommon, settings: zhCNSettings },
  'en-US': { common: enUSCommon, settings: enUSSettings },
}

const syncDocumentLanguage = (language: AppLanguage) => {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language
  }
}

/** 初始化 i18n 并同步 <html lang>。重复调用等价于切换语言。 */
export const initI18n = async (language: AppLanguage): Promise<void> => {
  const lng = normalizeLanguage(language)
  if (!i18n.isInitialized) {
    await i18n.use(initReactI18next).init({
      resources,
      lng,
      fallbackLng: DEFAULT_LANGUAGE,
      supportedLngs: [...SUPPORTED_LANGUAGES],
      ns: ['common', 'settings'],
      defaultNS: 'common',
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    })
  } else if (i18n.language !== lng) {
    await i18n.changeLanguage(lng)
  }
  syncDocumentLanguage(lng)
}

/** 切换渲染层语言并同步 <html lang>；持久化由调用方负责写回当前项目 general.json。 */
export const changeAppLanguage = async (language: AppLanguage): Promise<void> => {
  const lng = normalizeLanguage(language)
  await i18n.changeLanguage(lng)
  syncDocumentLanguage(lng)
}

export default i18n
