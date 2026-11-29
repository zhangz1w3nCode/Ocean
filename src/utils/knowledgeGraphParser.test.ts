import { describe, expect, it } from 'vitest'
import { parseKnowledgeLinks } from './knowledgeGraphParser'

describe('parseKnowledgeLinks', () => {
  it('识别项目根 .workflows 引用为工作流关系', () => {
    const [link] = parseKnowledgeLinks('请参考 `.workflows/example/WORKFLOW.md`。')

    expect(link).toMatchObject({
      targetName: '.workflows/example/WORKFLOW',
      relation: '引用工作流',
    })
  })
})

describe('去点形式的资产引用', () => {
  it('knowledges/ 开头解析为相对知识根', () => {
    const [link] = parseKnowledgeLinks('[[`knowledges/ocean/api.md`|API]]')
    expect(link.targetName).toBe('ocean/api')
  })

  it('nodes/ 开头识别为引用节点', () => {
    const [link] = parseKnowledgeLinks('请参考 `nodes/代码审核.md`。')
    expect(link.relation).toBe('引用节点')
  })

  it('backtick 形式的其他资产去点引用同样识别', () => {
    expect(parseKnowledgeLinks('`workflows/审批流/WORKFLOW.md`')[0].relation).toBe('引用工作流')
    expect(parseKnowledgeLinks('`resources/规范.md`')[0].relation).toBe('引用资源')
    expect(parseKnowledgeLinks('`knowledges/ocean/api.md`')[0].relation).toBe('引用知识')
    expect(parseKnowledgeLinks('`agents/检索员.md`')[0].relation).toBe('引用智能体')
    expect(parseKnowledgeLinks('`skills/timeline/SKILL.md`')[0].relation).toBe('引用技能')
  })

  it('带点形式仍然工作（存量兼容）', () => {
    const [link] = parseKnowledgeLinks('[[`.knowledges/ocean/api.md`|API]]')
    expect(link.targetName).toBe('ocean/api')
  })
})
