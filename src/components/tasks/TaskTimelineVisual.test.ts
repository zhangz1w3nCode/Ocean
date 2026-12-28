// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { ReactFlowProvider } from '@xyflow/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import i18n, { initI18n } from '../../i18n'
import type { TaskTraceEvent } from '../../types'
import { TaskTimelineVisual } from './TaskTimelineVisual'

// React 19 的 act 需要显式声明测试环境；这里直接挂载真实组件，不引入 testing-library。
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// ReactFlow 依赖 ResizeObserver 做节点测量；jsdom 没有实现，给最小桩。
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub

const event = (type: string, message: string): TaskTraceEvent => ({
  ts: '2026-12-28T02:00:00.000Z',
  type,
  message,
})

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await initI18n('zh-CN')
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const renderAndSelectEvent = async (trace: TaskTraceEvent[]) => {
  await act(async () => {
    root.render(
      createElement(
        I18nextProvider,
        { i18n },
        createElement(ReactFlowProvider, null, createElement(TaskTimelineVisual, { trace })),
      ),
    )
  })

  const eventNode = container.querySelector<HTMLElement>('.react-flow__node-timeline')
  expect(eventNode).not.toBeNull()

  await act(async () => {
    eventNode!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  // 详情面板此时应该已经展开（面板里用「发生时间」标题标记）
  expect(container.textContent).toContain('发生时间')
}

describe('TaskTimelineVisual 选中事件详情', () => {
  it('详情面板显示翻译后的类型，不出现内部 i18n key', async () => {
    await renderAndSelectEvent([event('task-created', '任务已创建')])

    expect(container.textContent).toContain('创建任务')
    expect(container.textContent).not.toContain('timeline.eventType.')
  })

  it('未知事件类型回落显示原始值，不出现内部 i18n key', async () => {
    await renderAndSelectEvent([event('custom-event', '自定义事件')])

    expect(container.textContent).toContain('custom-event')
    expect(container.textContent).not.toContain('timeline.eventType.')
  })
})
