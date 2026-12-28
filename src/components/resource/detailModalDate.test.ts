import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ResourceFile, SkillFile } from '../../types'
import i18n, { initI18n } from '../../i18n'
import { SkillDetailModal } from '../skill/SkillDetailModal'
import { ResourceDetailModal } from './ResourceDetailModal'

// Modal 用 window.innerWidth 计算初始尺寸（SSR 无 DOM），这里给最小桩。
;(globalThis as unknown as { window: unknown }).window = { innerWidth: 1200, innerHeight: 800 }

const resource: ResourceFile = {
  id: 'r-1',
  name: 'coding-guide',
  type: 'rule',
  description: '编码规范',
  content: '# 编码规范',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-28T02:30:00.000Z',
}

const skill: SkillFile = {
  id: 's-1',
  name: 'ocean-cli',
  type: 'skill',
  description: '技能说明',
  content: '# 技能',
  scripts: [],
  references: [],
  examples: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-28T02:30:00.000Z',
}

// P2-1：Skill / Resource 详情弹窗日期必须跟随界面语言，不能写死 zh-CN。
describe('详情弹窗日期 locale', () => {
  it('英文界面显示 en-US 日期而不是「年/月/日」', async () => {
    await initI18n('en-US')

    const resourceHtml = renderToStaticMarkup(
      createElement(ResourceDetailModal, { isOpen: true, onClose: () => {}, onEdit: () => {}, resource }),
    )
    // month: 'long' → December 28, 2026
    expect(resourceHtml).toContain('December 28, 2026')
    expect(resourceHtml).not.toContain('年')

    const skillHtml = renderToStaticMarkup(
      createElement(SkillDetailModal, { isOpen: true, onClose: () => {}, onEdit: () => {}, skill }),
    )
    // month: 'short' → Dec 28, 2026
    expect(skillHtml).toContain('Dec 28, 2026')
    expect(skillHtml).not.toContain('年')
  })

  it('中文界面保持 zh-CN 日期', async () => {
    await initI18n('zh-CN')

    const resourceHtml = renderToStaticMarkup(
      createElement(ResourceDetailModal, { isOpen: true, onClose: () => {}, onEdit: () => {}, resource }),
    )
    expect(resourceHtml).toContain('2026年12月28日')

    const skillHtml = renderToStaticMarkup(
      createElement(SkillDetailModal, { isOpen: true, onClose: () => {}, onEdit: () => {}, skill }),
    )
    expect(skillHtml).toContain('2026年12月28日')
  })
})
