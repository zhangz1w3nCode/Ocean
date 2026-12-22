import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useWorkflowStore } from './workflowStore'

// 假的 electronAPI 走真实保存/加载链路：验证新建会话保存前后 id 一致
let savedMd = ''
let savedFlowJson = ''
let folders: string[] = []

const nodes = [
  { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
  { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
] as never[]

function installFakeElectron() {
  savedMd = ''
  savedFlowJson = ''
  folders = []
  const ok = async () => ({ success: true })
  ;(globalThis as unknown as { window: unknown }).window = {
    electronAPI: {
      loadAssetRoot: async () => ({ success: true, assetRoot: 'claude' }),
      saveWorkflowAsset: async (name: string, payload: { md: string; flowJson: string }) => {
        savedMd = payload.md
        savedFlowJson = payload.flowJson
        if (!folders.includes(name)) folders.push(name)
        // 未托管：直写线上（保存后 loadWorkflows 读到的就是刚写的内容）
        return { success: true, queued: false }
      },
      saveLocalNode: ok,
      loadAllWorkflowFolders: async () => ({ success: true, folders: [...folders] }),
      loadWorkflowMd: async () => ({ success: true, content: savedMd, mtime: '2026-12-01T00:00:00Z' }),
      loadWorkflowFlowJson: async () => ({ success: true, content: savedFlowJson, mtime: '2026-12-01T00:00:00Z' }),
    },
  }
}

beforeEach(() => {
  installFakeElectron()
  useWorkflowStore.setState({ workflows: [], isLoaded: false })
})

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window
})

describe('新建工作流会话：保存前后 id 一致', () => {
  it('saveWorkflowData(null) 落盘 id 以 wf- 开头，与 frontmatter 一致', async () => {
    const res = await useWorkflowStore.getState().saveWorkflowData(null, nodes, [], { name: '会话工作流', description: '' })
    expect(res.success).toBe(true)
    expect(savedMd).toMatch(/^---\ntype: workflow\nid: wf-\d+\nname: 会话工作流\n/)
    const workflows = useWorkflowStore.getState().workflows
    expect(workflows).toHaveLength(1)
    expect(workflows[0].id).toMatch(/^wf-\d+$/)
    expect(savedMd).toContain(`id: ${workflows[0].id}`)
  })

  it('保存后重新 loadWorkflows：id 不变成 name', async () => {
    await useWorkflowStore.getState().saveWorkflowData(null, nodes, [], { name: '会话工作流', description: '' })
    const afterSave = useWorkflowStore.getState().workflows[0].id
    expect(afterSave).not.toBe('会话工作流')

    await useWorkflowStore.getState().loadWorkflows()
    await useWorkflowStore.getState().loadWorkflows()
    expect(useWorkflowStore.getState().workflows[0].id).toBe(afterSave)
  })
})