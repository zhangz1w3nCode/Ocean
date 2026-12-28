import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ReferenceItem } from '../types'

const state = vi.hoisted(() => ({
  agentFiles: [],
  nodeDefinitions: [],
  workflows: [{ id: 'workflow-1', name: 'standard-task-pipeline', description: '工作流说明' }],
  resourceFiles: [],
  skillFiles: [{ id: 'skill-1', name: 'ocean-cli', description: '技能说明' }],
  knowledgeFiles: [],
  codebases: [],
}))

vi.mock('../stores/agentStore', () => ({
  useAgentStore: (selector: (value: typeof state) => unknown) => selector(state),
}))
vi.mock('../stores/nodeStore', () => ({
  useNodeStore: (selector: (value: typeof state) => unknown) => selector(state),
}))
vi.mock('../stores/workflowStore', () => ({
  useWorkflowStore: (selector: (value: typeof state) => unknown) => selector(state),
}))
vi.mock('../stores/resourceStore', () => ({
  useResourceStore: (selector: (value: typeof state) => unknown) => selector(state),
}))
vi.mock('../stores/skillStore', () => ({
  useSkillStore: (selector: (value: typeof state) => unknown) => selector(state),
}))
vi.mock('../stores/knowledgeStore', () => ({
  useKnowledgeStore: (selector: (value: typeof state) => unknown) => selector(state),
}))
vi.mock('../stores/codebaseStore', () => ({
  useCodebaseStore: (selector: (value: typeof state) => unknown) => selector(state),
}))

import { useReferenceItems } from './useReferenceItems'

describe('useReferenceItems path', () => {
  it('引用选择器 7 个库名称渲染非空（模块加载期不固化 i18n 文案）', () => {
    let items: ReferenceItem[] = []
    const Probe = () => {
      items = useReferenceItems()
      return null
    }

    renderToStaticMarkup(React.createElement(Probe))

    const libraryNames = items.filter((item) => item.isLibrary).map((item) => item.name)
    expect(libraryNames).toEqual(['智能体库', '节点库', '工作流库', '资源文件库', '技能库', '知识库', '代码库'])
    expect(libraryNames.every((name) => name.trim() !== '')).toBe(true)
  })

  it('技能和工作流具体项带 kind 前缀，库条目保持目录形式', () => {
    let items: ReferenceItem[] = []
    const Probe = () => {
      items = useReferenceItems()
      return null
    }

    renderToStaticMarkup(React.createElement(Probe))

    expect(items.find((item) => item.id === 'skill-1')?.path).toBe('skills/ocean-cli')
    expect(items.find((item) => item.id === 'workflow-1')?.path).toBe('workflows/standard-task-pipeline')
    expect(items.find((item) => item.id === 'library-skills')?.path).toBe('skills/')
    expect(items.find((item) => item.id === 'library-workflows')?.path).toBe('workflows/')
  })
})
