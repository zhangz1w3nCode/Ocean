// 审核通过 / 切换托管分支后，线上内容已变：六个资产 store 必须重新从磁盘读，
// 否则用户在资产页看到的还是入队前（或切换分支前）的旧内容。
//
// 用动态 import 而不是静态 import：六个 store 会经 reviewFeedback 反向依赖 reviewStore，
// 静态依赖会形成循环。
export const reloadAssetStores = async (): Promise<void> => {
  const [node, knowledge, skill, workflow, resource, agent] = await Promise.all([
    import('../stores/nodeStore'),
    import('../stores/knowledgeStore'),
    import('../stores/skillStore'),
    import('../stores/workflowStore'),
    import('../stores/resourceStore'),
    import('../stores/agentStore'),
  ])
  await Promise.all([
    node.useNodeStore.getState().loadNodeDefinitions(),
    knowledge.useKnowledgeStore.getState().loadKnowledgeFiles(),
    skill.useSkillStore.getState().loadSkillFiles(),
    workflow.useWorkflowStore.getState().loadWorkflows(),
    resource.useResourceStore.getState().loadResourceFiles(),
    agent.useAgentStore.getState().loadAgentFiles(),
  ])
}
