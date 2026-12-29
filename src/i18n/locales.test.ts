import { afterEach, describe, expect, it } from 'vitest'
import i18n, { initI18n } from './index'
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

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

const leafPaths = (node: Json, prefix = ''): { path: string; value: Json }[] => {
  if (Array.isArray(node)) return [{ path: prefix, value: node }]
  if (node && typeof node === 'object') {
    return Object.keys(node).flatMap((key) =>
      leafPaths((node as { [key: string]: Json })[key], prefix ? `${prefix}.${key}` : key),
    )
  }
  return [{ path: prefix, value: node }]
}

const pathsOf = (node: Json) => leafPaths(node).map((leaf) => leaf.path)

// i18next 复数形态：en 用 `_one` / `_other` 后缀，zh 只有单一形式（缺后缀时回落基础 key）。
// 对齐检查时把 en 的复数后缀归一化回基础 key，并单独校验后缀成对出现。
const PLURAL_SUFFIX = /_(one|other)$/
const stripPluralSuffix = (path: string) => path.replace(PLURAL_SUFFIX, '')

const tokensOf = (value: string) =>
  [...value.matchAll(/\{\{\s*([^},]+?)\s*\}\}/g)].map((match) => match[1]).sort()

const expectPluralPairs = (en: Json) => {
  const paths = pathsOf(en)
  const values = new Map(leafPaths(en).map((leaf) => [leaf.path, String(leaf.value)]))
  const ones = paths.filter((path) => path.endsWith('_one')).map(stripPluralSuffix)
  const others = paths.filter((path) => path.endsWith('_other')).map(stripPluralSuffix)
  expect(others.sort()).toEqual(ones.sort())
  for (const base of ones) {
    expect(paths, base).toContain(`${base}_one`)
    expect(paths, base).toContain(`${base}_other`)
    // 单复数两份文案必须保留同样的插值 token（漏掉 {{files}} 之类会直接少字）
    expect(tokensOf(values.get(`${base}_one`)!), base).toEqual(tokensOf(values.get(`${base}_other`)!))
    if (values.has(base)) {
      expect(tokensOf(values.get(`${base}_one`)!), base).toEqual(tokensOf(values.get(base)!))
    }
  }
}

const expectParity = (zh: Json, en: Json) => {
  expect([...new Set(pathsOf(en).map(stripPluralSuffix))].sort()).toEqual(pathsOf(zh).sort())
  // 中文保持单一形式：不允许出现 _one/_other 后缀
  expect(pathsOf(zh).filter((path) => PLURAL_SUFFIX.test(path))).toEqual([])
  expectPluralPairs(en)
  for (const leaf of leafPaths(en)) {
    if (Array.isArray(leaf.value)) {
      expect(leaf.value.length, leaf.path).toBeGreaterThan(0)
      for (const item of leaf.value) expect(String(item).trim(), leaf.path).not.toBe('')
    } else {
      expect(String(leaf.value).trim(), leaf.path).not.toBe('')
    }
  }
}

const namespaces: Array<[string, Json, Json]> = [
  ['common', zhCNCommon as Json, enUSCommon as Json],
  ['settings', zhCNSettings as Json, enUSSettings as Json],
  ['ui', zhCNUi as Json, enUSUi as Json],
  ['agents', zhCNAgents as Json, enUSAgents as Json],
  ['skills', zhCNSkills as Json, enUSSkills as Json],
  ['knowledge', zhCNKnowledge as Json, enUSKnowledge as Json],
  ['assets', zhCNAssets as Json, enUSAssets as Json],
  ['workflows', zhCNWorkflows as Json, enUSWorkflows as Json],
  ['review', zhCNReview as Json, enUSReview as Json],
  ['tasks', zhCNTasks as Json, enUSTasks as Json],
  ['codebases', zhCNCodebases as Json, enUSCodebases as Json],
  ['resources', zhCNResources as Json, enUSResources as Json],
  ['nodes', zhCNNodes as Json, enUSNodes as Json],
  ['reference', zhCNReference as Json, enUSReference as Json],
  ['flow', zhCNFlow as Json, enUSFlow as Json],
  ['project', zhCNProject as Json, enUSProject as Json],
  ['agentic', zhCNAgentic as Json, enUSAgentic as Json],
  ['app', zhCNApp as Json, enUSApp as Json],
]

// zh / en 两份资源的 key 必须逐一对齐，避免漏翻后英文界面回落到中文 key。
describe('i18n 资源 zh-CN / en-US 对齐', () => {
  for (const [name, zh, en] of namespaces) {
    it(`${name} 命名空间 key 一致且无空文案`, () => {
      expectParity(zh, en)
    })
  }
})

// P2-3：33 个 count 调用里，凡英文文案含随数量屈折的名词/动词的键都补了 _one/_other。
// 其余 count 调用是「标签 + 数字」「数字 + 形容词」或缩写（如 1 min / Total 1 / 1 uncommitted），
// 英文语法不随 count 变化，保留基础 key。
const PLURAL_CASES: Array<{
  key: string
  options: Record<string, unknown>
  one: string
  other: string
}> = [
  {
    key: 'skills:modal.toast.skippedBinary',
    options: { files: 'a.bin' },
    one: '1 binary file was excluded from the review snapshot (originals unchanged): a.bin',
    other: '2 binary files were excluded from the review snapshot (originals unchanged): a.bin',
  },
  {
    key: 'skills:modal.skippedDraft',
    options: { files: 'a.bin' },
    one: '1 binary file was not added to the draft (originals unchanged): a.bin',
    other: '2 binary files were not added to the draft (originals unchanged): a.bin',
  },
  { key: 'agents:loop.stepsCount', options: {}, one: '1 step', other: '2 steps' },
  { key: 'review:card.fileCount', options: {}, one: '1 file', other: '2 files' },
  {
    key: 'review:detail.multiFiles',
    options: { name: 'a.md' },
    one: 'a.md and 1 file',
    other: 'a.md and 2 files',
  },
  {
    key: 'review:detail.notInSnapshot',
    options: {},
    one: '1 file is outside the snapshot and is kept on approval (not deleted):',
    other: '2 files are outside the snapshot and are kept on approval (not deleted):',
  },
  { key: 'review:detail.fileCount', options: {}, one: '1 file', other: '2 files' },
  {
    key: 'review:detail.deleteFilesSummary',
    options: {},
    one: 'Approval will delete 1 file (tracked, outside the snapshot)',
    other: 'Approval will delete 2 files (tracked, outside the snapshot)',
  },
  {
    key: 'review:detail.deleteFilesSummaryStale',
    options: {},
    one: 'This entry is stale; approval will be rejected. With --force, 1 file will be deleted (tracked, outside the snapshot)',
    other: 'This entry is stale; approval will be rejected. With --force, 2 files will be deleted (tracked, outside the snapshot)',
  },
  {
    key: 'workflows:editor.skippedBinary',
    options: { files: 'a.bin' },
    one: '1 binary file was excluded from the review snapshot (originals unchanged): a.bin',
    other: '2 binary files were excluded from the review snapshot (originals unchanged): a.bin',
  },
  {
    key: 'workflows:create.conflictNodes',
    options: {},
    one: '1 global node with the same name will also be overwritten, affecting other workflows that reference it',
    other: '2 global nodes with the same name will also be overwritten, affecting other workflows that reference them',
  },
  {
    key: 'workflows:legacy.prefix',
    options: {},
    one: 'Found 1 legacy single-file workflow (.ocean/workflows/*.md)',
    other: 'Found 2 legacy single-file workflows (.ocean/workflows/*.md)',
  },
  { key: 'reference:graph.moreRefs', options: {}, one: '1 more reference', other: '2 more references' },
  { key: 'agentic:executor.status.done', options: {}, one: 'Done · 1 step', other: 'Done · 2 steps' },
  {
    key: 'review:manage.pendingCommits',
    options: {},
    one: "1 uncommitted change (saving and queuing are unaffected; approval commits only that asset's changes)",
    other: "2 uncommitted changes (saving and queuing are unaffected; approval commits only that asset's changes)",
  },
]

const pluralState = { language: 'zh-CN' as 'zh-CN' | 'en-US' }
afterEach(async () => {
  if (pluralState.language !== 'zh-CN') {
    await initI18n('zh-CN')
    pluralState.language = 'zh-CN'
  }
})

describe('i18n 英文复数（P2-3）', () => {
  it('英文 count=1 用单数、count=2 用复数', async () => {
    await initI18n('en-US')
    pluralState.language = 'en-US'
    for (const item of PLURAL_CASES) {
      expect(i18n.t(item.key, { ...item.options, count: 1 }), item.key).toBe(item.one)
      expect(i18n.t(item.key, { ...item.options, count: 2 }), item.key).toBe(item.other)
    }
  })

  it('中文保持单一形式：同一批键在 count=1 仍解析为基础 key 文案', async () => {
    await initI18n('zh-CN')
    pluralState.language = 'zh-CN'
    expect(i18n.t('review:card.fileCount', { count: 1 })).toBe('1 个文件')
    expect(i18n.t('agents:loop.stepsCount', { count: 1 })).toBe('1 条记录')
    expect(i18n.t('review:manage.pendingCommits', { count: 1 })).toBe(
      '存在 1 个未提交变更（不影响保存与入队；审核通过只提交该资产范围内的变更）',
    )
    for (const item of PLURAL_CASES) {
      const text = i18n.t(item.key, { ...item.options, count: 1 })
      expect(text, item.key).not.toContain('{{')
      expect(text, item.key).not.toBe(item.key)
      expect(text.trim(), item.key).not.toBe('')
    }
  })
})
