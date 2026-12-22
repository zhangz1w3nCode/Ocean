import { describe, expect, it } from 'vitest'
import { reloadAssetStores } from './assetReload'
import { useNodeStore } from '../stores/nodeStore'
import { useKnowledgeStore } from '../stores/knowledgeStore'
import { useSkillStore } from '../stores/skillStore'
import { useWorkflowStore } from '../stores/workflowStore'
import { useResourceStore } from '../stores/resourceStore'
import { useAgentStore } from '../stores/agentStore'

describe('reloadAssetStores', () => {
  it('非桌面端（无 electronAPI）时六个 store 都走空数据降级且不抛错', async () => {
    // 预置脏数据，确认 reload 会把它们清回磁盘状态（这里是空）
    useNodeStore.setState({ nodeDefinitions: [{ id: 'x', name: '脏数据' } as never] })
    useKnowledgeStore.setState({ knowledgeFiles: [{ id: 'x', name: '脏数据' } as never] })
    useSkillStore.setState({ skillFiles: [{ id: 'x', name: '脏数据' } as never] })
    useWorkflowStore.setState({ workflows: [{ id: 'x', name: '脏数据' } as never] })
    useResourceStore.setState({ resourceFiles: [{ id: 'x', name: '脏数据' } as never] })
    useAgentStore.setState({ agentFiles: [{ id: 'x', name: '脏数据' } as never] })

    await expect(reloadAssetStores()).resolves.toBeUndefined()

    expect(useNodeStore.getState().nodeDefinitions).toEqual([])
    expect(useKnowledgeStore.getState().knowledgeFiles).toEqual([])
    expect(useSkillStore.getState().skillFiles).toEqual([])
    expect(useWorkflowStore.getState().workflows).toEqual([])
    expect(useResourceStore.getState().resourceFiles).toEqual([])
    expect(useAgentStore.getState().agentFiles).toEqual([])
  })
})
