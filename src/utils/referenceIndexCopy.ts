// 引用索引卡片的双语文案（key 结构与将来主分支 react-i18next 的 assets 命名空间一致：
// assets.referenceIndex.*）。分支基座（#146）尚未包含 UI i18n 基建，这里用同构的本地字典
// 承载文案；接入全局 i18n 时只需把两段对象搬进 locales/{zh-CN,en-US}/assets.json 并改用
// useTranslation('assets')，页面里的 key 不用改。
export type AppLanguage = 'zh-CN' | 'en-US'

export interface ReferenceIndexCopy {
  title: string
  subtitle: string
  badge: {
    notStarted: string
    running: string
    completed: string
    failed: string
  }
  lastRun: {
    label: string
    never: string
  }
  hint: string
  metrics: {
    upToDate: string
    queued: string
    pendingExists: string
    failed: string
  }
  action: {
    initialize: string
    initializing: string
    reviewQueue: string
  }
  running: {
    label: string
    hint: string
  }
  error: {
    itemsFailed: string
    lastRunFailed: string
    notManaged: string
    repoUnavailable: string
    headUnreadable: string
    unexpected: string
    unavailable: string
  }
}

export const normalizeAppLanguage = (value: unknown): AppLanguage =>
  value === 'en-US' ? 'en-US' : 'zh-CN'

const zh: ReferenceIndexCopy = {
  title: '引用索引',
  subtitle: '扫描资产之间的 @ / % 引用，并补齐待审核的引用关系。',
  badge: {
    notStarted: '待运行',
    running: '运行中',
    completed: '已完成',
    failed: '失败',
  },
  lastRun: {
    label: '上次运行',
    never: '从未运行',
  },
  hint: '首次运行会检查全部资产，完成后可在这里查看结果。',
  metrics: {
    upToDate: '已一致',
    queued: '新增待审',
    pendingExists: '已在队列',
    failed: '失败',
  },
  action: {
    initialize: '初始化引用',
    initializing: '正在初始化…',
    reviewQueue: '查看审核队列',
  },
  running: {
    label: '正在扫描引用',
    hint: '只会生成待审条目，不会改动已通过的内容。',
  },
  error: {
    itemsFailed: '{{count}} 项失败',
    lastRunFailed: '上次运行有 {{count}} 项失败',
    notManaged: '尚未开启资产托管，请先初始化资产托管',
    repoUnavailable: '资产托管仓库不可用，无法补齐引用',
    headUnreadable: '无法读取托管分支 HEAD，无法补齐引用',
    unexpected: '初始化引用失败',
    unavailable: '当前环境不支持初始化引用',
  },
}

const en: ReferenceIndexCopy = {
  title: 'Reference index',
  subtitle: 'Scan @ / % references between assets and fill missing reference relationships for review.',
  badge: {
    notStarted: 'Not run',
    running: 'Running',
    completed: 'Complete',
    failed: 'Failed',
  },
  lastRun: {
    label: 'Last run',
    never: 'Never run',
  },
  hint: 'The first run checks every asset. Results will appear here when it finishes.',
  metrics: {
    upToDate: 'Up to date',
    queued: 'New for review',
    pendingExists: 'Already queued',
    failed: 'Failed',
  },
  action: {
    initialize: 'Initialize references',
    initializing: 'Initializing…',
    reviewQueue: 'Open review queue',
  },
  running: {
    label: 'Scanning references',
    hint: 'Only pending items are created. Approved content is not changed.',
  },
  error: {
    itemsFailed: '{{count}} failed',
    lastRunFailed: '{{count}} failed in the last run',
    notManaged: 'Asset management is not enabled yet. Initialize asset management first.',
    repoUnavailable: 'The asset management repository is unavailable, so references cannot be filled.',
    headUnreadable: 'The managed branch HEAD cannot be read, so references cannot be filled.',
    unexpected: 'Reference initialization failed',
    unavailable: 'Reference initialization is not available in this environment.',
  },
}

export const referenceIndexCopy: Record<AppLanguage, ReferenceIndexCopy> = {
  'zh-CN': zh,
  'en-US': en,
}

export const getReferenceIndexCopy = (language: AppLanguage): ReferenceIndexCopy =>
  referenceIndexCopy[language]

// 简单的 {{name}} 插值（与 react-i18next 默认插值语法一致，便于日后原样搬进 locale json）
export const interpolate = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{\{(\w+)\}\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match)

export const referenceIndexErrorText = (
  language: AppLanguage,
  key: 'itemsFailed' | 'lastRunFailed',
  count: number,
): string => interpolate(getReferenceIndexCopy(language).error[key], { count })

/**
 * 把 core/主进程返回的错误文案压缩成一句摘要。
 * EN 模式不直接渲染中文原文（core 的错误文案是中文），只输出英文摘要；
 * ZH 模式保留原文，保证排查时信息不丢失。
 */
export const summarizeReferenceInitError = (
  rawError: string | null | undefined,
  language: AppLanguage,
): string => {
  const copy = getReferenceIndexCopy(language).error
  const raw = (rawError ?? '').trim()
  let headline = copy.unexpected
  let known = false
  if (raw.includes('尚未开启资产托管')) {
    headline = copy.notManaged
    known = true
  } else if (raw.includes('资产托管仓库不可用')) {
    headline = copy.repoUnavailable
    known = true
  } else if (raw.includes('无法读取托管分支 HEAD')) {
    headline = copy.headUnreadable
    known = true
  }
  // EN 只给英文摘要（core 原文是中文，直接展示会破坏零中文）
  if (language === 'en-US') return headline
  if (!raw) return headline
  // ZH：core 的分类文案已经是完整句子，直接展示；未知异常补上标题，避免只剩 "Error: ..."
  return known ? raw : `${headline}：${raw}`
}
