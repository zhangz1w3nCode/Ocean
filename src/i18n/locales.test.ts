import { describe, expect, it } from 'vitest'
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

const expectParity = (zh: Json, en: Json) => {
  expect(pathsOf(en).sort()).toEqual(pathsOf(zh).sort())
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
