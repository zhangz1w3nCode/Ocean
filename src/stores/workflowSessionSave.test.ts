import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { useWorkflowStore } from './workflowStore'
import { useAppStore } from './appStore'

// 用一个假的 electronAPI 走真实保存链路：验证「提交才写盘/入队、未提交零写入」
const calls: Array<{ channel: string; args: unknown[] }> = []
let tmpRoot = ''

function installFakeElectron() {
  calls.length = 0
  const api: Record<string, unknown> = {}
  const record = (channel: string) => (...args: unknown[]) => {
    calls.push({ channel, args })
    if (channel === 'load-asset-root') return Promise.resolve({ success: true, assetRoot: 'claude' })
    if (channel === 'load-all-workflow-folders') return Promise.resolve({ success: true, folders: [] })
    if (channel === 'save-workflow-asset') return Promise.resolve({ success: true, queued: true, timestamp: '1796135000000' })
    return Promise.resolve({ success: true })
  }
  api.loadAssetRoot = record('load-asset-root')
  api.loadAllWorkflowFolders = record('load-all-workflow-folders')
  api.saveWorkflowAsset = record('save-workflow-asset')
  api.createWorkflowFolder = record('create-workflow-folder')
  api.saveLocalNode = record('save-local-node')
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-wfsession-'))
  fs.mkdirSync(path.join(tmpRoot, '.ocean', 'workflows'), { recursive: true })
  installFakeElectron()
  useWorkflowStore.setState({ workflows: [], isLoaded: false })
  useAppStore.setState({ isEditing: false, editingWorkflowId: null, editingNewWorkflow: null })
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete (globalThis as unknown as { window?: unknown }).window
})

describe('工作流新建会话（编辑器=唯一写入口）', () => {
  it('打开编辑会话不产生任何写入', () => {
    useAppStore.getState().startEditing(null, { name: '会话工作流', description: '' })
    expect(useAppStore.getState().editingNewWorkflow).toEqual({ name: '会话工作流', description: '' })
    expect(calls).toHaveLength(0)
    expect(useWorkflowStore.getState().workflows).toEqual([])
    expect(fs.readdirSync(path.join(tmpRoot, '.ocean', 'workflows'))).toEqual([])
  })

  it('提交保存只调用一次 save-workflow-asset，且同时带 WORKFLOW.md 与 flow.json', async () => {
    const nodes = [
      { id: 'start-1', type: 'start', position: { x: 200, y: 250 }, data: { label: '开始' } },
      { id: 'end-1', type: 'end', position: { x: 500, y: 250 }, data: { label: '结束' } },
      { id: 'process-2', type: 'process', position: { x: 800, y: 250 }, data: { label: '处理', content: '步骤' } },
    ] as never[]
    const res = await useWorkflowStore.getState().saveWorkflowData(null, nodes, [], { name: '会话工作流', description: '说明' })
    expect(res.success).toBe(true)
    expect(res.queued).toBe(true)
    const saves = calls.filter((c) => c.channel === 'save-workflow-asset')
    expect(saves).toHaveLength(1)
    const payload = saves[0].args[1] as { md?: string; flowJson?: string }
    expect(typeof payload.md).toBe('string')
    expect(payload.md).toContain('会话工作流')
    expect(typeof payload.flowJson).toBe('string')
    expect(JSON.parse(payload.flowJson!).nodes.some((n: { id: string }) => n.id === 'process-2')).toBe(true)
    // 未通过审核：不进列表
    expect(useWorkflowStore.getState().workflows).toEqual([])
  })
})
