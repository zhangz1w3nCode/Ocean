import { describe, expect, it } from 'vitest'
import i18n, { initI18n } from '../i18n'
import {
  INITIAL_CONTEXT_NAME,
  localizeTaskContextPath,
  taskContextDisplayName,
  taskContextDisplayPath,
} from './taskContextName'

const fixedT = (language: 'zh-CN' | 'en-US') => i18n.getFixedT(language, 'tasks')

describe('taskContextName：初始上下文按语言渲染', () => {
  it('en：哨兵映射为 Initial context，卡片/弹窗路径同样映射', async () => {
    await initI18n('en-US')
    const t = fixedT('en-US')
    expect(INITIAL_CONTEXT_NAME).toBe('初始上下文')
    expect(taskContextDisplayName('初始上下文', t)).toBe('Initial context')
    expect(taskContextDisplayPath('research', '初始上下文', t)).toBe('research/Initial context')
    expect(taskContextDisplayPath('', '初始上下文', t)).toBe('Initial context')
    expect(localizeTaskContextPath('research/初始上下文', t)).toBe('research/Initial context')
    expect(localizeTaskContextPath('初始上下文', t)).toBe('Initial context')
  })

  it('zh：保持中文原文', async () => {
    await initI18n('zh-CN')
    const t = fixedT('zh-CN')
    expect(taskContextDisplayName('初始上下文', t)).toBe('初始上下文')
    expect(taskContextDisplayPath('research', '初始上下文', t)).toBe('research/初始上下文')
  })

  it('用户自建主题原样保留', async () => {
    await initI18n('en-US')
    const t = fixedT('en-US')
    expect(taskContextDisplayName('background', t)).toBe('background')
    expect(taskContextDisplayName('背景资料', t)).toBe('背景资料')
    expect(localizeTaskContextPath('research/background', t)).toBe('research/background')
  })
})
