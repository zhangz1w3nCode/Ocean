import { describe, expect, it } from 'vitest'
import i18n, { initI18n } from '../i18n'
import type { TaskTraceEvent } from '../types'
import { TASK_STATUS_VALUES, taskStatusLabel } from './taskStatus'
import { formatTaskTraceMessage, taskTraceFieldLabel } from './taskTrace'

const fixedT = (language: 'zh-CN' | 'en-US') => i18n.getFixedT(language, 'tasks')

const evt = (over: Partial<TaskTraceEvent> & Pick<TaskTraceEvent, 'type'>): TaskTraceEvent => ({
  ts: '2026-12-28T00:00:00.000Z',
  ...over,
})

describe('任务状态展示文案', () => {
  it('四个内部状态在 zh / en 下都映射成产品文案，绝不直出内部值', async () => {
    await initI18n('zh-CN')
    expect(TASK_STATUS_VALUES.map((s) => taskStatusLabel(fixedT('zh-CN'), s))).toEqual(['等待处理', '处理中', '已完成', '已取消'])
    await initI18n('en-US')
    expect(TASK_STATUS_VALUES.map((s) => taskStatusLabel(fixedT('en-US'), s))).toEqual(['Pending', 'In progress', 'Completed', 'Cancelled'])
  })

  it('未知状态原样返回（旧数据/扩展值不崩）', () => {
    expect(taskStatusLabel(fixedT('en-US'), '自定义状态')).toBe('自定义状态')
    expect(taskStatusLabel(fixedT('en-US'), null)).toBe('')
  })
})

describe('任务时间线事件说明（结构化存储 + 旧数据兼容）', () => {
  it('新事件按当前语言组装：zh 与迁移前原文逐字一致', async () => {
    await initI18n('zh-CN')
    const t = fixedT('zh-CN')
    expect(formatTaskTraceMessage(evt({ type: 'task-created' }), t)).toBe('创建任务')
    expect(formatTaskTraceMessage(evt({ type: 'task-updated', fields: ['handler'] }), t)).toBe('更新字段：处理人')
    expect(formatTaskTraceMessage(evt({ type: 'task-updated', fields: ['tags', 'workflow'] }), t)).toBe('更新字段：标签、绑定工作流')
    expect(formatTaskTraceMessage(evt({ type: 'status-changed', from: '等待处理', to: '处理中' }), t)).toBe('状态变更：等待处理 → 处理中')
    expect(formatTaskTraceMessage(evt({ type: 'context-created', folder: 'research', name: 'background' }), t)).toBe('新增上下文：research/background')
    expect(formatTaskTraceMessage(evt({ type: 'context-updated', folder: 'research', name: 'background' }), t)).toBe('更新上下文：research/background')
  })

  it('新事件在 en 下不含中文', async () => {
    await initI18n('en-US')
    const t = fixedT('en-US')
    const texts = [
      formatTaskTraceMessage(evt({ type: 'task-created' }), t),
      formatTaskTraceMessage(evt({ type: 'task-updated', fields: ['handler', 'related-codebases'] }), t),
      formatTaskTraceMessage(evt({ type: 'status-changed', from: '等待处理', to: '处理中' }), t),
      formatTaskTraceMessage(evt({ type: 'context-created', folder: 'research', name: 'background' }), t),
      formatTaskTraceMessage(evt({ type: 'context-updated', folder: 'research', name: 'background' }), t),
    ]
    expect(texts).toEqual([
      'Task created',
      'Fields updated: Assignee, Codebases',
      'Status changed: Pending → In progress',
      'Context added: research/background',
      'Context updated: research/background',
    ])
    for (const text of texts) expect(text).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('旧数据：只有中文 message 时按模式映射翻译（en 下不出中文）', async () => {
    await initI18n('en-US')
    const t = fixedT('en-US')
    const legacy: TaskTraceEvent[] = [
      evt({ type: 'task-created', message: '创建任务' }),
      evt({ type: 'task-updated', message: '更新字段：处理人、关联仓库' }),
      evt({ type: 'status-changed', message: '状态变更：等待处理 → 处理中' }),
      evt({ type: 'context-created', message: '新增上下文：research/background' }),
      evt({ type: 'context-updated', message: '更新上下文：research/background' }),
    ]
    expect(legacy.map((e) => formatTaskTraceMessage(e, t))).toEqual([
      'Task created',
      'Fields updated: Assignee, Codebases',
      'Status changed: Pending → In progress',
      'Context added: research/background',
      'Context updated: research/background',
    ])
  })

  it('旧事件的 fields 是中文标签时同样映射；未知事件保留 message 原文', async () => {
    await initI18n('en-US')
    const t = fixedT('en-US')
    expect(taskTraceFieldLabel(t, '任务内容')).toBe('Task content')
    expect(taskTraceFieldLabel(t, '绑定实例')).toBe('Instance binding')
    expect(formatTaskTraceMessage(evt({ type: 'task-updated', fields: ['处理人', '标签'] }), t)).toBe('Fields updated: Assignee, Tags')
    expect(formatTaskTraceMessage(evt({ type: 'custom-event', message: '自定义事件' }), t)).toBe('自定义事件')
  })
})

// A4 回归：初始上下文在存储层固定为中文哨兵 '初始上下文'（文件名 + trace 字段），
// 展示层必须按当前语言渲染；旧数据（只有中文 message）也不能在 en 下出中文。
describe('初始上下文哨兵按当前语言渲染（A4）', () => {
  it('en：新建与旧事件里的 初始上下文 都渲染为 Initial context', async () => {
    await initI18n('en-US')
    const t = fixedT('en-US')
    expect(formatTaskTraceMessage(evt({ type: 'context-created', folder: 'research', name: '初始上下文' }), t))
      .toBe('Context added: research/Initial context')
    expect(formatTaskTraceMessage(evt({ type: 'context-updated', folder: 'research', name: '初始上下文' }), t))
      .toBe('Context updated: research/Initial context')
    expect(formatTaskTraceMessage(evt({ type: 'context-created', message: '新增上下文：research/初始上下文' }), t))
      .toBe('Context added: research/Initial context')
    expect(formatTaskTraceMessage(evt({ type: 'context-updated', message: '更新上下文：初始上下文' }), t))
      .toBe('Context updated: Initial context')
    for (const text of [
      formatTaskTraceMessage(evt({ type: 'context-created', folder: 'research', name: '初始上下文' }), t),
      formatTaskTraceMessage(evt({ type: 'context-created', message: '新增上下文：research/初始上下文' }), t),
    ]) expect(text).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('zh：初始上下文 保持中文原文', async () => {
    await initI18n('zh-CN')
    const t = fixedT('zh-CN')
    expect(formatTaskTraceMessage(evt({ type: 'context-created', folder: 'research', name: '初始上下文' }), t))
      .toBe('新增上下文：research/初始上下文')
  })

  it('用户自建的主题名不被改写', async () => {
    await initI18n('en-US')
    const t = fixedT('en-US')
    expect(formatTaskTraceMessage(evt({ type: 'context-created', folder: 'research', name: '背景资料' }), t))
      .toBe('Context added: research/背景资料')
  })
})
