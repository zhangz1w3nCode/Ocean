import { describe, expect, it } from 'vitest'
import { generateWorkflowMd } from '../../electron/core/workflow-md-generator'
import { generateWorkflowMdContent } from './workflow-generator'

const CJK = /[\u4e00-\u9fff]/

const workflow = {
  id: 'wf-1',
  name: 'release-flow',
  description: 'Ship a release',
  inputs: ['Change list'],
  outputs: ['Release notes'],
  customFields: [{ name: 'Acceptance', value: 'All checks pass' }],
}

const nodes: any[] = [
  { id: 's', type: 'start', data: { label: 'Start' } },
  { id: 'p', type: 'process', data: { label: 'Build' } },
  { id: 'd', type: 'decision', data: { label: 'Quality gate', condition: 'All tests pass', branches: [
    { id: 'b1', name: 'Pass' },
    { id: 'b2', name: 'Fail' },
  ] } },
  { id: 'b', type: 'business', data: { nodeDefName: 'release-node' } },
  { id: 'e', type: 'end', data: { label: 'End' } },
]

const edges: any[] = [
  { id: 'e1', source: 's', target: 'p' },
  { id: 'e2', source: 'p', target: 'd' },
  { id: 'e3', source: 'd', target: 'b', branchId: 'b1' },
  { id: 'e4', source: 'd', target: 'e', branchId: 'b2' },
  { id: 'e5', source: 'b', target: 'e' },
]

describe('WORKFLOW.md 生成器：双端一致 + 双语', () => {
  it('渲染层入口与主进程/CLL 入口逐字节一致（同一份实现）', () => {
    for (const language of ['zh-CN', 'en-US'] as const) {
      const fromRenderer = generateWorkflowMdContent(structuredClone(workflow), nodes, edges, language)
      const fromCore = generateWorkflowMd(structuredClone(workflow), nodes, edges, language)
      expect(fromRenderer).toBe(fromCore)
    }
  })

  it('zh-CN 保持改造前模板原文', () => {
    const md = generateWorkflowMd(structuredClone(workflow), nodes, edges, 'zh-CN')
    for (const line of [
      '## 描述',
      '## 输入物料',
      '## 输出产物',
      '## 流程',
      '## 节点',
      '| 节点名称 | 执行内容 |',
      '## 强制事项',
      '- 强制创建一个`TodoList`列表来跟踪整个`流程`',
      '## 禁止事项',
      '- 禁止编造/假设/伪造/杜撰/猜测/说谎一切信息',
      '## 最佳实践',
      '### 执行流程',
      '- 1.查看WORKFLOW.md文件',
      '    %% 节点定义',
      '    %% 流程连接',
      'start_node(["开始"])',
    ]) {
      expect(md, line).toContain(line)
    }
  })

  it('en-US 生成英文模板且不含中文', () => {
    const md = generateWorkflowMd(structuredClone(workflow), nodes, edges, 'en-US')
    expect(md).not.toMatch(CJK)
    for (const line of [
      '## Description',
      '## Inputs',
      '## Outputs',
      '## Flow',
      '## Nodes',
      '| Node | Execution content |',
      '## Mandatory',
      '- Create a `TodoList` to track the entire `flow`',
      '## Prohibited',
      '## Best practices',
      '### Execution flow',
      '- 1. Read the WORKFLOW.md file',
      '%% node definitions',
      '%% flow connections',
      'start_node(["Start"])',
      'Condition: All tests pass',
    ]) {
      expect(md, line).toContain(line)
    }
  })

  it('用户数据（工作流名/节点名/自定义字段）按原样保留，两种语言一致', () => {
    const zh = generateWorkflowMd(structuredClone(workflow), nodes, edges, 'zh-CN')
    const en = generateWorkflowMd(structuredClone(workflow), nodes, edges, 'en-US')
    for (const md of [zh, en]) {
      expect(md).toContain('name: release-flow')
      expect(md).toContain('| release-node | `nodes/release-node.md` |')
      expect(md).toContain('## Acceptance')
      expect(md).toContain('All checks pass')
    }
  })
})

// 回归：决策节点的兜底分支在数据里固定用中文哨兵 '其他'（GUI/CLI 共同约定），
// 生成 WORKFLOW.md 时必须按语言渲染成「其他 / Other」，不能让 en 文档残留中文。
describe('WORKFLOW.md 兜底分支：内部哨兵按语言渲染', () => {
  const fallbackNodes: any[] = [
    { id: 's', type: 'start', data: { label: 'Start' } },
    { id: 'd', type: 'decision', data: { label: 'Quality gate', condition: 'All tests pass', branches: [
      { id: 'b1', name: 'Pass' },
      { id: 'bo', name: '其他' },
    ] } },
    { id: 'e', type: 'end', data: { label: 'End' } },
  ]
  const fallbackEdges: any[] = [
    { id: 'e1', source: 's', target: 'd' },
    { id: 'e2', source: 'd', target: 'e', branchId: 'b1' },
    { id: 'e3', source: 'd', target: 'e', branchId: 'bo' },
  ]
  const fallbackWorkflow = { id: 'wf-fallback', name: 'branch-demo', description: 'Branch demo' }

  it('en-US 输出 Other，不残留中文哨兵', () => {
    const md = generateWorkflowMd(structuredClone(fallbackWorkflow), fallbackNodes, fallbackEdges, 'en-US')
    expect(md).toContain('-->|Other|')
    expect(md).not.toContain('其他')
    expect(md).not.toMatch(CJK)
  })

  it('zh-CN 仍输出 其他（保持改造前行为）', () => {
    const md = generateWorkflowMd(structuredClone(fallbackWorkflow), fallbackNodes, fallbackEdges, 'zh-CN')
    expect(md).toContain('-->|其他|')
  })

  it('渲染层入口与主进程/CLI 入口逐字节一致', () => {
    for (const language of ['zh-CN', 'en-US'] as const) {
      expect(generateWorkflowMdContent(structuredClone(fallbackWorkflow), fallbackNodes, fallbackEdges, language))
        .toBe(generateWorkflowMd(structuredClone(fallbackWorkflow), fallbackNodes, fallbackEdges, language))
    }
  })
})
