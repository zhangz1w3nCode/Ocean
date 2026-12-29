// 开发模式 preload 脚本
const { ipcRenderer } = require('electron')

// 暴露 API 到渲染进程
const electronAPI = {
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),

  // 工作流文件夹操作 API（新版文件夹结构）
  createWorkflowFolder: (name) => ipcRenderer.invoke('create-workflow-folder', name),
  loadWorkflowMd: (name) => ipcRenderer.invoke('load-workflow-md', name),
  saveWorkflowMd: (name, content) => ipcRenderer.invoke('save-workflow-md', name, content),
  loadWorkflowFlowJson: (name) => ipcRenderer.invoke('load-workflow-flow-json', name),
  saveWorkflowFlowJson: (name, content) => ipcRenderer.invoke('save-workflow-flow-json', name, content),
  saveWorkflowAsset: (name, payload) => ipcRenderer.invoke('save-workflow-asset', name, payload),
  loadAllWorkflowFolders: () => ipcRenderer.invoke('load-all-workflow-folders'),
  loadLegacyWorkflows: () => ipcRenderer.invoke('load-legacy-workflows'),
  deleteWorkflowFolder: (name) => ipcRenderer.invoke('delete-workflow-folder', name),
  renameWorkflowFolder: (oldName, newName) => ipcRenderer.invoke('rename-workflow-folder', oldName, newName),

  // 工作流导入/导出：仅选路径，打包/解压与写盘由渲染进程直连 dist/source/desktop/workflowPackage.js
  pickWorkflowPackageExportPath: (defaultFileName) =>
    ipcRenderer.invoke('pick-workflow-package-export-path', defaultFileName),
  pickWorkflowPackageImportPath: () => ipcRenderer.invoke('pick-workflow-package-import-path'),

  // 工作流实例操作 API
  listWorkflowInstances: () => ipcRenderer.invoke('list-workflow-instances'),
  readInstanceFile: (workflowName, instanceId, fileName) =>
    ipcRenderer.invoke('read-instance-file', workflowName, instanceId, fileName),
  readInstanceDetail: (workflowName, instanceId) =>
    ipcRenderer.invoke('read-instance-detail', workflowName, instanceId),
  // 实例详情实时推送：fs.watch 监听文件变化，主进程主动推增量 delta
  subscribeInstanceDetail: (workflowName, instanceId) =>
    ipcRenderer.invoke('subscribe-instance-detail', workflowName, instanceId),
  unsubscribeInstanceDetail: () =>
    ipcRenderer.invoke('unsubscribe-instance-detail'),
  onInstanceDetailDelta: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('instance-detail-delta', listener)
    return () => ipcRenderer.removeListener('instance-detail-delta', listener)
  },

  // 节点文件数据持久化（Markdown 格式，以名称命名文件）
  saveNodeFile: (name, content) => ipcRenderer.invoke('save-node-file', name, content),
  loadNodeFile: (name) => ipcRenderer.invoke('load-node-file', name),
  deleteNodeFile: (name) => ipcRenderer.invoke('delete-node-file', name),
  loadAllNodeFiles: () => ipcRenderer.invoke('load-all-node-files'),

  // 局部节点文件数据持久化（存储在工作流的nodes目录下）
  saveLocalNode: (workflowName, nodeName, content) => ipcRenderer.invoke('save-local-node', workflowName, nodeName, content),
  loadLocalNode: (workflowName, nodeName) => ipcRenderer.invoke('load-local-node', workflowName, nodeName),
  loadAllLocalNodes: (workflowName) => ipcRenderer.invoke('load-all-local-nodes', workflowName),
  deleteLocalNode: (workflowName, nodeName) => ipcRenderer.invoke('delete-local-node', workflowName, nodeName),

  // 资源文件数据持久化（Markdown 格式，以名称命名文件）
  saveResourceFile: (name, content) => ipcRenderer.invoke('save-resource-file', name, content),
  loadResourceFile: (name) => ipcRenderer.invoke('load-resource-file', name),
  deleteResourceFile: (name) => ipcRenderer.invoke('delete-resource-file', name),
  loadAllResourceFiles: () => ipcRenderer.invoke('load-all-resource-files'),

  // 智能体文件数据持久化（Markdown 格式，存储在 agents 目录）
  saveAgentFile: (name, content) => ipcRenderer.invoke('save-agent-file', name, content),
  loadAgentFile: (name) => ipcRenderer.invoke('load-agent-file', name),
  deleteAgentFile: (name) => ipcRenderer.invoke('delete-agent-file', name),
  loadAllAgentFiles: () => ipcRenderer.invoke('load-all-agent-files'),

  // 知识库文件数据持久化（Markdown 格式，存储在 knowledges 目录）
  saveKnowledgeFile: (name, content) => ipcRenderer.invoke('save-knowledge-file', name, content),
  loadKnowledgeFile: (name) => ipcRenderer.invoke('load-knowledge-file', name),
  deleteKnowledgeFile: (name) => ipcRenderer.invoke('delete-knowledge-file', name),
  loadAllKnowledgeFiles: () => ipcRenderer.invoke('load-all-knowledge-files'),
  listKnowledgeFolders: () => ipcRenderer.invoke('list-knowledge-folders'),

  // 技能文件数据持久化（目录结构，存储在 skills 目录）
  createSkillDirectory: (name, input) => ipcRenderer.invoke('create-skill-directory', name, input),
  // 技能编辑器草稿一次提交：SKILL.md + 全部资源文件（一次入队/一次落盘）
  saveSkillDirectory: (name, files) => ipcRenderer.invoke('save-skill-directory', name, files),
  saveSkillFile: (name, content) => ipcRenderer.invoke('save-skill-file', name, content),
  loadSkillFile: (name) => ipcRenderer.invoke('load-skill-file', name),
  deleteSkillDirectory: (name) => ipcRenderer.invoke('delete-skill-directory', name),
  loadAllSkillDirectories: () => ipcRenderer.invoke('load-all-skill-directories'),
  // 技能资源文件操作
  saveSkillResource: (skillName, resourceType, fileName, content) =>
    ipcRenderer.invoke('save-skill-resource', skillName, resourceType, fileName, content),
  loadSkillResource: (skillName, resourceType, fileName) =>
    ipcRenderer.invoke('load-skill-resource', skillName, resourceType, fileName),
  deleteSkillResource: (skillName, resourceType, fileName) =>
    ipcRenderer.invoke('delete-skill-resource', skillName, resourceType, fileName),
  listSkillResources: (skillName, resourceType) =>
    ipcRenderer.invoke('list-skill-resources', skillName, resourceType),

  // 项目相关 API
  openFolderDialog: () => ipcRenderer.invoke('open-folder-dialog'),
  loadAppConfig: () => ipcRenderer.invoke('load-app-config'),
  saveAppConfig: (config) => ipcRenderer.invoke('save-app-config', config),
  initProjectDir: (projectPath) => ipcRenderer.invoke('init-project-dir', projectPath),
  setProjectPath: (projectPath) => ipcRenderer.invoke('set-project-path', projectPath),

  // 知识图谱配置 API（存储在 .ocean 目录）
  loadKnowledgeGraphConfig: () => ipcRenderer.invoke('load-knowledge-graph-config'),
  saveKnowledgeGraphConfig: (config) => ipcRenderer.invoke('save-knowledge-graph-config', config),
  loadAssetGraphConfig: () => ipcRenderer.invoke('load-asset-graph-config'),
  saveAssetGraphConfig: (config) => ipcRenderer.invoke('save-asset-graph-config', config),

  // 资产加载来源 API（存储在 .ocean/asset-root.json）
  loadAssetRoot: () => ipcRenderer.invoke('load-asset-root'),
  saveAssetRoot: (assetRoot) => ipcRenderer.invoke('save-asset-root', assetRoot),

  // 设置模块 API
  testLLMConnection: (provider) => ipcRenderer.invoke('test-llm-connection', provider),
  testExecutablePath: (filePath) => ipcRenderer.invoke('test-executable-path', filePath),

  // workflow-cli 安装管理 API
  checkCliInstalled: () => ipcRenderer.invoke('check-cli-installed'),
  installCli: () => ipcRenderer.invoke('install-cli'),
  // LLM 调用 API (绑过 CORS)
  callLLMApi: (provider, prompt, model) => ipcRenderer.invoke('call-llm-api', { provider, prompt, model }),
  // LLM 配置文件 API
  saveLLMConfig: (config) => ipcRenderer.invoke('save-llm-config', config),
  loadLLMConfig: () => ipcRenderer.invoke('load-llm-config'),
  // Agentic 配置文件 API
  saveAgenticConfig: (config) => ipcRenderer.invoke('save-agentic-config', config),
  loadAgenticConfig: () => ipcRenderer.invoke('load-agentic-config'),
  saveLlmReviewConfig: (config) => ipcRenderer.invoke('save-llm-review-config', config),
  loadLlmReviewConfig: () => ipcRenderer.invoke('load-llm-review-config'),
  // Agentic 工具执行 API
  executeAgenticTool: (params) => ipcRenderer.invoke('execute-agentic-tool', params),
  // Agent Loop API（真正的 LLM 驱动工具调用）
  runAgentLoop: (config) => ipcRenderer.invoke('run-agent-loop', config),
  abortAgentLoop: () => ipcRenderer.invoke('abort-agent-loop'),
  // Agent Loop 事件监听
  onAgentLoopEvent: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('agent-loop-event', listener)
    return () => ipcRenderer.removeListener('agent-loop-event', listener)
  },

  // 技能模块模板文件 API
  saveSkillTemplateFile: (templateType, content) =>
    ipcRenderer.invoke('save-skill-template-file', templateType, content),
  loadSkillTemplateFile: (templateType) =>
    ipcRenderer.invoke('load-skill-template-file', templateType),

  // 项目级通用设置 API（<项目>/.ocean/setting/general.json）
  loadGeneralSettings: (projectPath) => ipcRenderer.invoke('load-general-settings', projectPath),
  saveGeneralSettings: (settings, projectPath) => ipcRenderer.invoke('save-general-settings', settings, projectPath),

  // 网页端宿主 API（仅桌面端主进程提供；网页端经 HTTP 访问会被拒绝）
  webServerStatus: () => ipcRenderer.invoke('web-server-status'),
  webServerStart: (projectPath) => ipcRenderer.invoke('web-server-start', projectPath),
  webServerStop: () => ipcRenderer.invoke('web-server-stop'),

  // 知识模块模板文件 API
  saveKnowledgeTemplateFile: (templateType, content) =>
    ipcRenderer.invoke('save-knowledge-template-file', templateType, content),
  loadKnowledgeTemplateFile: (templateType) =>
    ipcRenderer.invoke('load-knowledge-template-file', templateType),

  // 审核托管 API（.ocean/.git + 审核队列；P1 只暴露内核能力，页面属 P2）
  reviewGitStatus: () => ipcRenderer.invoke('review-git-status'),
  reviewGitInit: () => ipcRenderer.invoke('review-git-init'),
  reviewGitBranchSet: (branch) => ipcRenderer.invoke('review-git-branch-set', branch),
  reviewGitLegacyRemove: () => ipcRenderer.invoke('review-git-legacy-remove'),
  reviewList: () => ipcRenderer.invoke('review-list'),
  reviewDetail: (kind, name, timestamp) => ipcRenderer.invoke('review-detail', kind, name, timestamp),
  reviewApprove: (kind, name, timestamp, message) =>
    ipcRenderer.invoke('review-approve', kind, name, timestamp, message),
  reviewReject: (kind, name, timestamp, reason) =>
    ipcRenderer.invoke('review-reject', kind, name, timestamp, reason),
  reviewLlmOptions: () => ipcRenderer.invoke('review-llm-options'),
  reviewAssetHistory: (kind, name) => ipcRenderer.invoke('review-asset-history', kind, name),
  reviewAssetDiff: (kind, name, hash) => ipcRenderer.invoke('review-asset-diff', kind, name, hash),
  loadReviewConfig: () => ipcRenderer.invoke('load-review-config'),
  saveReviewConfig: (config) => ipcRenderer.invoke('save-review-config', config),
  // 一键同步资产：plan 只读（预览）、apply 写盘 + 提交
  reviewSyncPlan: () => ipcRenderer.invoke('review-sync-plan'),
  reviewSyncApply: () => ipcRenderer.invoke('review-sync-apply'),

  // 资产引用图（只读，读线上 .ocean，每次重新扫描）
  referenceIn: (kind, name) => ipcRenderer.invoke('reference-in', kind, name),
  referenceOut: (kind, name) => ipcRenderer.invoke('reference-out', kind, name),
  referenceGraph: (options) => ipcRenderer.invoke('reference-graph', options),
  referenceImpact: (kind, name) => ipcRenderer.invoke('reference-impact', kind, name),
  // 引用索引初始化（core 只入审核队列；结果 { success, data: { total, counts, results }, error? }）
  referenceInit: () => ipcRenderer.invoke('reference-init'),

  // 资产索引（设置 → 索引）：开关与同步状态持久化在 .ocean/setting/index.json
  indexGetStatus: () => ipcRenderer.invoke('index-get-status'),
  indexSetEnabled: (enabled) => ipcRenderer.invoke('index-set-enabled', enabled),
  indexRebuild: () => ipcRenderer.invoke('index-rebuild'),
  indexSetAutoSync: (enabled, intervalMinutes) => ipcRenderer.invoke('index-set-auto-sync', enabled, intervalMinutes),
  // 六类列表/搜索的索引取数；source='unavailable' 时渲染层回落旧 loader
  assetsListByKind: (kind, options) => ipcRenderer.invoke('assets-list-by-kind', kind, options),
  assetsSearch: (kind, query, options) => ipcRenderer.invoke('assets-search', kind, query, options),

}

// 通过 window 暴露
window.electronAPI = electronAPI
