import { describe, expect, it } from 'vitest'
import i18n, { initI18n } from './index'

// B7：Workflow → Apply → Skill 的默认 Skill 内容模板按语言生成（en 不含中文，zh 原文不变）。
describe('Apply 默认 Skill 内容（B7）', () => {
  it('zh 保持原文，en 为英文且保留路径与 $ARGUMENTS', async () => {
    await initI18n('zh-CN')
    const zh = i18n.getFixedT('zh-CN', 'flow')('apply.defaultSkillContent', { path: '.ocean/workflows/demo/WORKFLOW.md' }) as string
    expect(zh).toContain('# 用户需求')
    expect(zh).toContain('- 位置：`.ocean/workflows/demo/WORKFLOW.md`')
    expect(zh).toContain('- $ARGUMENTS')

    await initI18n('en-US')
    const en = i18n.getFixedT('en-US', 'flow')('apply.defaultSkillContent', { path: '.ocean/workflows/demo/WORKFLOW.md' }) as string
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain('# Workflow')
    expect(en).toContain('- Location: `.ocean/workflows/demo/WORKFLOW.md`')
    expect(en).toContain('- $ARGUMENTS')
    await initI18n('zh-CN')
  })
})
