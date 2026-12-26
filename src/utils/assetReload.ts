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
  // force：审核通过后必须读到最新线上内容，不能被启动预热中的 single-flight 旧结果顶掉
  await Promise.all([
    node.useNodeStore.getState().loadNodeDefinitions({ force: true }),
    knowledge.useKnowledgeStore.getState().loadKnowledgeFiles({ force: true }),
    skill.useSkillStore.getState().loadSkillFiles({ force: true }),
    workflow.useWorkflowStore.getState().loadWorkflows({ force: true }),
    resource.useResourceStore.getState().loadResourceFiles({ force: true }),
    agent.useAgentStore.getState().loadAgentFiles({ force: true }),
  ])
}
