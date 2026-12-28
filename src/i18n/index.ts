import i18n, { type Resource } from 'i18next'
import { initReactI18next } from 'react-i18next'
import type { AppLanguage } from '../types'
import { noteLanguageChanged } from '../utils/languageIntent'
import zhCNCommon from './locales/zh-CN/common.json'
import zhCNSettings from './locales/zh-CN/settings.json'
import zhCNUi from './locales/zh-CN/ui.json'
import zhCNAgents from './locales/zh-CN/agents.json'
import zhCNSkills from './locales/zh-CN/skills.json'
import zhCNKnowledge from './locales/zh-CN/knowledge.json'
import zhCNAssets from './locales/zh-CN/assets.json'
import zhCNWorkflows from './locales/zh-CN/workflows.json'
import zhCNReview from './locales/zh-CN/review.json'
import zhCNTasks from './locales/zh-CN/tasks.json'
import zhCNCodebases from './locales/zh-CN/codebases.json'
import zhCNResources from './locales/zh-CN/resources.json'
import zhCNNodes from './locales/zh-CN/nodes.json'
import zhCNReference from './locales/zh-CN/reference.json'
import zhCNFlow from './locales/zh-CN/flow.json'
import zhCNProject from './locales/zh-CN/project.json'
import zhCNAgentic from './locales/zh-CN/agentic.json'
import zhCNApp from './locales/zh-CN/app.json'
import enUSCommon from './locales/en-US/common.json'
import enUSSettings from './locales/en-US/settings.json'
import enUSUi from './locales/en-US/ui.json'
import enUSAgents from './locales/en-US/agents.json'
import enUSSkills from './locales/en-US/skills.json'
import enUSKnowledge from './locales/en-US/knowledge.json'
import enUSAssets from './locales/en-US/assets.json'
import enUSWorkflows from './locales/en-US/workflows.json'
import enUSReview from './locales/en-US/review.json'
import enUSTasks from './locales/en-US/tasks.json'
import enUSCodebases from './locales/en-US/codebases.json'
import enUSResources from './locales/en-US/resources.json'
import enUSNodes from './locales/en-US/nodes.json'
import enUSReference from './locales/en-US/reference.json'
import enUSFlow from './locales/en-US/flow.json'
import enUSProject from './locales/en-US/project.json'
import enUSAgentic from './locales/en-US/agentic.json'
import enUSApp from './locales/en-US/app.json'

/**
 * 界面语言基础设施。
 * - 资源按命名空间拆分：common（侧边栏、动作、通用状态）+ settings + 各业务页面/弹窗/共享组件。
 * - 首屏前由 main.tsx 先加载语言配置再 initI18n()，避免先渲染中文再闪切成英文。
 * - en-US 缺失的 key 会按 fallbackLng 回落到中文；迁移完成的命名空间应有完整 en-US。
 */
export const SUPPORTED_LANGUAGES: readonly AppLanguage[] = ['zh-CN', 'en-US']
export const DEFAULT_LANGUAGE: AppLanguage = 'zh-CN'

export const isAppLanguage = (value: unknown): value is AppLanguage =>
  value === 'zh-CN' || value === 'en-US'

/** 缺失或非法值一律回落默认中文，避免历史配置把界面打到未知语言。 */
export const normalizeLanguage = (value: unknown): AppLanguage =>
  isAppLanguage(value) ? value : DEFAULT_LANGUAGE

const namespaces = [
  'common',
  'settings',
  'ui',
  'agents',
  'skills',
  'knowledge',
  'assets',
  'workflows',
  'review',
  'tasks',
  'codebases',
  'resources',
  'nodes',
  'reference',
  'flow',
  'project',
  'agentic',
  'app',
] as const

const resources: Resource = {
  'zh-CN': {
    common: zhCNCommon,
    settings: zhCNSettings,
    ui: zhCNUi,
    agents: zhCNAgents,
    skills: zhCNSkills,
    knowledge: zhCNKnowledge,
    assets: zhCNAssets,
    workflows: zhCNWorkflows,
    review: zhCNReview,
    tasks: zhCNTasks,
    codebases: zhCNCodebases,
    resources: zhCNResources,
    nodes: zhCNNodes,
    reference: zhCNReference,
    flow: zhCNFlow,
    project: zhCNProject,
    agentic: zhCNAgentic,
    app: zhCNApp,
  },
  'en-US': {
    common: enUSCommon,
    settings: enUSSettings,
    ui: enUSUi,
    agents: enUSAgents,
    skills: enUSSkills,
    knowledge: enUSKnowledge,
    assets: enUSAssets,
    workflows: enUSWorkflows,
    review: enUSReview,
    tasks: enUSTasks,
    codebases: enUSCodebases,
    resources: enUSResources,
    nodes: enUSNodes,
    reference: enUSReference,
    flow: enUSFlow,
    project: enUSProject,
    agentic: enUSAgentic,
    app: enUSApp,
  },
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
      ns: [...namespaces],
      defaultNS: 'common',
      initAsync: false,
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    })
  } else if (i18n.language !== lng) {
    await i18n.changeLanguage(lng)
  }
  syncDocumentLanguage(lng)
  // 记录一次语言变化意图，使此前发起、尚未落盘的 lastLanguage 旧写入作废。
  noteLanguageChanged()
}

/** 切换渲染层语言并同步 <html lang>；持久化由调用方负责写回当前项目 general.json。 */
export const changeAppLanguage = async (language: AppLanguage): Promise<void> => {
  const lng = normalizeLanguage(language)
  await i18n.changeLanguage(lng)
  syncDocumentLanguage(lng)
  // 切语言/切项目都会经过这里：推进代号，避免旧的异步写盘覆盖新值。
  noteLanguageChanged()
}

export default i18n
