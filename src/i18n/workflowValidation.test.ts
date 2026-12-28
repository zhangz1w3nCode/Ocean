import { describe, expect, it } from 'vitest'
import { validateFlow } from '../../electron/core/workflow-validate'
import { localizeMainErrorMessage } from './mainErrorMessages'

// A5：Workflow 保存校验的 8 条错误文案必须能按当前语言翻译（zh 原样、en 不含中文）。
// 校验器本身与 CLI 共用，返回值保持中文原文；界面在 toast 前调用同一份错误词典。

const node = (id: string, type: string, data: any = {}) => ({ id, type, data })
const edge = (source: string, target: string, extra: any = {}) => ({ source, target, ...extra })

const CASES: Array<{ name: string; graph: { nodes: any[]; edges: any[] }; zh: string }> = [
  { name: 'empty', graph: { nodes: [], edges: [] }, zh: '工作流不能为空，请添加节点' },
  { name: 'missing start', graph: { nodes: [node('e', 'end')], edges: [] }, zh: '缺少起始节点，请添加一个起始节点' },
  { name: 'missing end', graph: { nodes: [node('s', 'start')], edges: [] }, zh: '缺少结束节点，请添加一个结束节点' },
  { name: 'start unconnected', graph: { nodes: [node('s', 'start'), node('e', 'end')], edges: [] }, zh: '起始节点没有连接到其他节点' },
  {
    name: 'end unconnected',
    graph: { nodes: [node('s', 'start'), node('p', 'process'), node('e', 'end')], edges: [edge('s', 'p')] },
    zh: '结束节点没有连接到其他节点',
  },
  {
    name: 'isolated',
    graph: { nodes: [node('s', 'start'), node('p', 'process'), node('e', 'end')], edges: [edge('s', 'e')] },
    zh: '存在没有连接到任何其他节点的孤立节点',
  },
  {
    name: 'branch unconnected',
    graph: {
      nodes: [node('s', 'start'), node('d', 'decision', { branches: [{ id: 'b1', name: 'Pass' }] }), node('e', 'end')],
      edges: [edge('s', 'd'), edge('d', 'e')],
    },
    zh: '存在分支节点的分支未连接，请检查分支连线',
  },
  {
    name: 'unreachable',
    graph: {
      nodes: [node('s', 'start'), node('a', 'process'), node('e', 'end')],
      edges: [edge('s', 'e'), edge('a', 'e')],
    },
    zh: '存在无法从起始节点到达的节点，请检查节点连线',
  },
]

describe('Workflow 保存校验错误文案（A5）', () => {
  it('8 条校验分支都能触发', () => {
    expect(CASES.map((c) => validateFlow(c.graph) ?? '')).toEqual(CASES.map((c) => c.zh))
  })

  it('zh 原样返回；en 下每条都翻译且不含中文', () => {
    for (const testCase of CASES) {
      const raw = validateFlow(testCase.graph)!
      expect(localizeMainErrorMessage(raw, 'zh-CN'), testCase.name).toBe(testCase.zh)
      const en = localizeMainErrorMessage(raw, 'en-US')
      expect(en, testCase.name).not.toMatch(/[\u4e00-\u9fff]/)
      expect(en, testCase.name).not.toBe(raw)
    }
  })

  it('workflow import 包错误（A6）同样有英文', () => {
    for (const raw of [
      '不是有效的 Ocean 工作流导出包：无法解压（文件不是 zip 或已损坏）',
      '不是有效的 Ocean 工作流导出包：缺少 manifest.json',
      '不是有效的 Ocean 工作流导出包：manifest.json 无法解析',
      '不是有效的 Ocean 工作流导出包：格式标识不匹配',
    ]) {
      const en = localizeMainErrorMessage(raw, 'en-US')
      expect(en).not.toBe(raw)
      expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('codebase clone 失败（A7）同样有英文，嵌套兜底文案也被翻译', () => {
    const en = localizeMainErrorMessage('git clone 失败: git clone 失败（退出码 128）', 'en-US')
    expect(en).toBe('git clone failed: git clone failed (exit code 128)')
    expect(localizeMainErrorMessage('git clone 失败: fatal: repository not found', 'en-US'))
      .toBe('git clone failed: fatal: repository not found')
  })
})
