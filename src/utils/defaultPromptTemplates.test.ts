import { describe, expect, it } from 'vitest'
import fixture from './__fixtures__/builtinPromptTemplates.zh.json'
import {
  EN_BUILTIN_PROMPT_TEMPLATES,
  getBuiltinPromptTemplate,
  ZH_BUILTIN_PROMPT_TEMPLATES,
  type BuiltinPromptTemplateKind,
} from './defaultPromptTemplates'

const KINDS: BuiltinPromptTemplateKind[] = [
  'skill-llm-create',
  'skill-agentic-create',
  'skill-llm-optimize',
  'knowledge-agentic-create',
]

const KIND_TO_FIXTURE: Record<BuiltinPromptTemplateKind, string> = {
  'skill-llm-create': 'skillLlmCreate',
  'skill-agentic-create': 'skillAgenticCreate',
  'skill-llm-optimize': 'skillLlmOptimize',
  'knowledge-agentic-create': 'knowledgeAgenticCreate',
}

const CJK = /[\u4e00-\u9fff]/
const tokensOf = (value: string) => [...value.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()

describe('内置 Prompt 模板：双语', () => {
  it('zh-CN 与改造前原文逐字一致（fixture 来自 ca79fd5 的 storage.ts）', () => {
    for (const kind of KINDS) {
      expect(ZH_BUILTIN_PROMPT_TEMPLATES[kind], kind).toBe((fixture as Record<string, string>)[KIND_TO_FIXTURE[kind]])
    }
  })

  it('en-US 不含中文，且插值占位符与 zh 完全一致', () => {
    for (const kind of KINDS) {
      const en = EN_BUILTIN_PROMPT_TEMPLATES[kind]
      expect(en.trim().length, kind).toBeGreaterThan(0)
      expect(en, kind).not.toMatch(CJK)
      expect(tokensOf(en), kind).toEqual(tokensOf(ZH_BUILTIN_PROMPT_TEMPLATES[kind]))
    }
  })

  it('按语言选择：en-US 取英文版，其余（含非法值）取中文原文', () => {
    for (const kind of KINDS) {
      expect(getBuiltinPromptTemplate(kind, 'en-US')).toBe(EN_BUILTIN_PROMPT_TEMPLATES[kind])
      expect(getBuiltinPromptTemplate(kind, 'zh-CN')).toBe(ZH_BUILTIN_PROMPT_TEMPLATES[kind])
      expect(getBuiltinPromptTemplate(kind, 'fr-FR')).toBe(ZH_BUILTIN_PROMPT_TEMPLATES[kind])
    }
  })
})
