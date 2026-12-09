import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadAllWorkflowFolders, loadWorkflowFromFolder } from './storage'

const FLOW_JSON = JSON.stringify({
  nodes: [
    { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
    { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
  ],
  edges: [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }],
})

let mdContent = ''

function installFakeElectron(folders: string[]) {
  ;(globalThis as unknown as { window: unknown }).window = {
    electronAPI: {
      loadWorkflowMd: async () => ({ success: true, content: mdContent, mtime: '2026-12-01T00:00:00Z' }),
      loadWorkflowFlowJson: async () => ({ success: true, content: FLOW_JSON, mtime: '2026-12-01T00:00:00Z' }),
      loadAllWorkflowFolders: async () => ({ success: true, folders }),
    },
  }
}

beforeEach(() => {
  mdContent = ''
})

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window
})

describe('从文件夹加载工作流：id 稳定', () => {
  it('WORKFLOW.md 有 id: 时以它为 id', async () => {
    installFakeElectron(['demo'])
    mdContent = '---\ntype: workflow\nid: wf-123\nname: demo\n---\n\n# demo\n'
    const wf = await loadWorkflowFromFolder('demo')
    expect(wf?.id).toBe('wf-123')
  })

  it('旧 WORKFLOW.md（无 id:）退化为工作流名，且重复加载 id 不变', async () => {
    installFakeElectron(['demo'])
    mdContent = '---\ntype: workflow\nname: demo\n---\n\n# demo\n'
    const first = await loadWorkflowFromFolder('demo')
    const second = await loadWorkflowFromFolder('demo')
    expect(first?.id).toBe('demo')
    expect(second?.id).toBe(first?.id)
  })

  it('loadAllWorkflowFolders 多次加载 id 一致', async () => {
    installFakeElectron(['demo'])
    mdContent = '---\ntype: workflow\nid: wf-123\nname: demo\n---\n\n# demo\n'
    const first = await loadAllWorkflowFolders()
    const second = await loadAllWorkflowFolders()
    expect(first.map((w) => w.id)).toEqual(['wf-123'])
    expect(second.map((w) => w.id)).toEqual(first.map((w) => w.id))
  })
})