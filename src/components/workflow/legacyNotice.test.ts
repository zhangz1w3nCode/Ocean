import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { LegacyWorkflowNotice } from './LegacyWorkflowNotice'

describe('LegacyWorkflowNotice（P2-24 桌面端提示）', () => {
  it('列出旧文件名并给出 migrate-legacy 命令', () => {
    const html = renderToString(createElement(LegacyWorkflowNotice, {
      files: ['old-a', 'old-b'],
      onDismiss: () => {},
    }))
    // SSR 会在文本表达式之间插入 <!-- -->，这里只断言关键片段
    expect(html).toContain('检测到')
    expect(html).toContain('个旧单文件工作流')
    expect(html).toContain('old-a')
    expect(html).toContain('old-b')
    expect(html).toContain('ocean workflow migrate-legacy')
    expect(html).toContain('aria-label="关闭提示"')
  })

  it('没有旧文件时不渲染', () => {
    expect(renderToString(createElement(LegacyWorkflowNotice, { files: [], onDismiss: () => {} }))).toBe('')
  })
})