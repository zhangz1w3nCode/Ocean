// 导航菜单项
export interface NavItem {
  id: string
  label: string
  icon: string
}

// 项目定义
export interface Project {
  id: string                    // 唯一标识（路径 hash）
  name: string                  // 项目名称（文件夹名）
  path: string                  // 项目绝对路径
  lastOpenedAt: string          // 最后打开时间
}

// 知识图谱配置
export interface KnowledgeGraphConfig {
  nodeSize: number           // 节点大小 (3-10)
  linkDistance: number       // 连线长度
  linkWidth: number          // 连线粗细 (0.30-1.0)
  labelSize: number          // 节点标签大小 (4-10)
  relationLabelSize: number  // 关系标签大小 (3-7)
  showRelationLabel: boolean // 是否展示节点关系标签
  centerForce: number        // 向心力 (0-0.1)
  linkStrength: number       // 相连节点吸引力 (0-1)
  chargeStrength: number     // 节点互斥力 (0-200)
}

// 资产图谱配置（结构与知识图谱一致，独立持久化，互不影响）
export interface AssetGraphConfig {
  nodeSize: number           // 节点大小 (3-10)
  linkDistance: number       // 连线长度
  linkWidth: number          // 连线粗细 (0.30-1.0)
  labelSize: number          // 节点标签大小 (4-10)
  relationLabelSize: number  // 关系标签大小 (3-7)
  showRelationLabel: boolean // 是否展示节点关系标签
  centerForce: number        // 向心力 (0-0.1)
  linkStrength: number       // 相连节点吸引力 (0-1)
  chargeStrength: number     // 节点互斥力 (0-200)
}

// 资产来源：决定 agent frontmatter 读取/写入哪一侧块（pi / claude / codex）
export type AssetRoot = 'claude' | 'pi' | 'codex'

// 界面语言（项目级偏好，持久化在当前项目 .ocean/setting/general.json）
export type AppLanguage = 'zh-CN' | 'en-US'

// 应用配置
export interface AppConfig {
  recentProjects: Project[]     // 最近打开的项目列表
  lastProjectPath: string | null  // 上次打开的项目路径
  // 上次使用的界面语言：仅当没有可用的 lastProjectPath（或该项目没有语言记录）时作为冷启动回落。
  // 每次项目语言变化都会同步更新，保证「项目管理页」这类无项目界面沿用上次语言。
  lastLanguage?: AppLanguage
  maxRecentProjects: number     // 最大最近项目数
  sidebarNavOrder?: string[]    // 侧边栏导航项顺序（存储 PageType 的 id）
  knowledgeGraphConfig?: KnowledgeGraphConfig  // 知识图谱配置
  assetRoot?: AssetRoot          // 资产来源（决定 agent YAML 的 pi/claude/codex 分块）
  sidebarCollapsed?: boolean     // 侧边栏是否折叠隐藏
}

// 导入 React Flow 类型用于 Workflow
import type { ReactFlowNode, ReactFlowEdge } from './flow'

// 工作流
export interface Workflow {
  id: string
  name: string
  description?: string
  createdAt: string
  updatedAt: string
  nodes: ReactFlowNode[]
  edges: ReactFlowEdge[]
  nodeCount?: number
  thumbnail?: string
  // 新增字段：支持文件夹结构
  folderPath?: string // 工作流文件夹路径（相对于项目根 .ocean/workflows/）
  hasMetadata?: boolean // 是否有meta-data目录
  inputs?: string[] // 输入物料
  outputs?: string[] // 输出产物
  requiredActions?: string[] // 强制同时必须要做的事
  forbiddenActions?: string[] // 禁止同时严禁不能做的事
  customFields?: CustomField[] // 自定义字段
}

// 流程图画板节点 (旧类型，保留兼容)
export interface FlowNode {
  id: string
  type: 'start' | 'process' | 'decision' | 'end' | 'business'
  position: { x: number; y: number }
  data: NodeData
}

// 流程图画板连线 (旧类型，保留兼容)
export interface FlowEdge {
  id: string
  source: string
  target: string
  label?: string
  type?: 'default' | 'smoothstep' | 'straight' | 'bezier' | 'step'
}

// 节点数据
export interface NodeData {
  label: string
  description?: string
  // 业务节点特有配置
  businessType?: string
  config?: Record<string, any>
  inputs?: string[]
  outputs?: string[]
}

// 自定义字段
export interface CustomField {
  id: string
  name: string
  value: string
}

// 分支配置
export interface Branch {
  id: string
  name: string
  description?: string
}

// 工作流流程数据 (存储在 flow.json)
export interface FlowData {
  nodes: ReactFlowNode[] // 节点数据
  edges: ReactFlowEdge[] // 边数据
  viewport?: {
    // 视口数据
    x: number
    y: number
    zoom: number
  }
}

// 资源文件类型
export type ResourceFileType = 'rule' | 'reference' | 'tool'

// 资源文件定义
export interface ResourceFile {
  id: string
  name: string
  type: ResourceFileType
  description?: string
  content?: string
  createdAt: string
  updatedAt: string
}

// 节点文件类型
export type NodeFileType = 'process' | 'business'

// 节点文件定义（与其他业务模块保持一致：名称、类型、描述、内容）
export interface NodeDefinition {
  id: string
  name: string // 从 frontmatter 的 name 字段读取
  type: NodeFileType // 从 frontmatter 的 type 字段读取
  description: string // 从 frontmatter 的 description 字段读取
  content: string // frontmatter 后的内容
  createdAt: string
  updatedAt: string // 从文件系统获取
}

// 智能体文件类型
export type AgentFileType = 'sub-agent' | 'mcp'

// 智能体文件定义
export interface AgentFile {
  id: string
  name: string // 从 frontmatter 的 name 字段读取
  type: AgentFileType // 固定为 'sub-agent'
  description: string // 从 frontmatter 的 description 字段读取
  model: string // 从 frontmatter 的 model 字段读取
  color: string // 从 frontmatter 的 color 字段读取（Pi 格式无此字段，默认 blue）
  rawFrontmatter?: Record<string, any> // 原始 frontmatter 全量快照（保存时以它为基础只更新编辑过的字段，不覆盖未编辑的 key）
  content: string // frontmatter 后的内容
  createdAt: string
  updatedAt: string // 从文件系统获取
}
// 知识库文件类型
export type KnowledgeFileType = 'knowledge'

// 知识库文件定义
export interface KnowledgeFile {
  id: string
  name: string // 从 frontmatter 的 name 字段读取
  type: KnowledgeFileType // 固定为 'knowledge'
  summary: string // 从 frontmatter 的 summary 字段读取（历史 description 字段兼容读取）
  content: string // frontmatter 后的内容
  tags: string[] // 标签数组
  category?: string // 分类路径（如 "backend" 或 "backend/v2"），对应子目录结构
  filepath?: string // 完整文件相对路径（如 "backend/api"），用于文件系统操作
  rawFrontmatter?: Record<string, any> // 解析出的完整 frontmatter 快照，保存时用于合并保留未知字段
  createdAt: string
  updatedAt: string // 从文件系统获取
}

// 引用分类类型
export type ReferenceCategory = 'agents' | 'nodes' | 'workflows' | 'resources' | 'knowledges' | 'skills' | 'codebases'

// 引用项定义
export interface ReferenceItem {
  id: string
  name: string
  category: ReferenceCategory
  path: string  // 相对路径，如 "agents/智能体名.md" 或 "nodes/节点名.md"
  description?: string
  isLibrary?: boolean  // 是否引用整个库
}

// ========== 设置模块类型定义 ==========

// Token 使用情况
export interface Usage {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
  totalTokens: number
  cost: {
    input: number
    output: number
    cacheRead?: number
    cacheWrite?: number
    total: number
  }
}

// LLM 提供商类型
export type LLMProviderType = 'openai' | 'anthropic' | 'azure' | 'custom'

// LLM 提供商配置
// LLM 模型参数配置
export interface LLMModelParams {
  temperature?: number           // 温度 (0-2),默认 0.7
  maxTokens?: number             // 最大输出 token 数,默认 4096
  topP?: number                  // Top-p 采样 (0-1)
  topK?: number                  // Top-k 采样
  frequencyPenalty?: number      // 频率惩罚 (0-2)
  presencePenalty?: number       // 存在惩罚 (0-2)
  stopSequences?: string[]       // 停止序列
}

export interface LLMProvider {
  id: string                     // 唯一标识
  name: string                   // 提供商名称
  type: LLMProviderType          // 提供商类型
  baseUrl: string                // Base URL
  apiKey: string                 // API Key
  defaultModel: string           // 默认模型
  availableModels: string[]      // 可用模型列表
  modelParams?: LLMModelParams   // 模型参数配置
  isEnabled: boolean             // 是否启用
  createdAt: string              // 创建时间
  updatedAt: string              // 更新时间
  lastTestedAt?: string          // 最后测试时间
  testStatus?: 'success' | 'failed' | 'testing'  // 测试状态
}

// CLI Agent 类型
export type CLIAgentType = 'claude-cli' | 'cursor-cli' | 'custom'

// CLI Agent 配置
export interface CLIAgent {
  id: string                     // 唯一标识
  name: string                   // Agent 名称
  type: CLIAgentType             // Agent 类型
  executablePath: string         // 可执行文件路径
  description: string            // 描述
  isDefault: boolean             // 是否默认
  isEnabled: boolean             // 是否启用
  createdAt: string              // 创建时间
  updatedAt: string              // 更新时间
  lastTestedAt?: string          // 最后测试时间
  testStatus?: 'success' | 'failed' | 'testing'  // 测试状态
}

// 设置分类
export type SettingsCategory = 'llm' | 'agentic' | 'skill' | 'knowledge' | 'asset' | 'index' | 'general'

// 设置项接口
export interface SettingsItem {
  id: SettingsCategory
  label: string
  icon: string  // Lucide 图标名称
  description: string
}

// ========== Agentic 配置类型定义 ==========

// Agentic 工具类型
export type AgenticToolType =
  | 'file-read'      // 读取文件内容
  | 'file-write'     // 写入文件
  | 'file-edit'      // 编辑文件（查找替换）
  | 'bash-execute'   // 执行终端命令

// Agentic 工具配置
export interface AgenticToolConfig {
  type: AgenticToolType
  enabled: boolean
  description: string
}

// Agentic 模式配置
export interface AgenticConfig {
  enabled: boolean           // 是否启用 Agentic 模式
  providerId?: string        // 指定使用的 LLM 提供商 ID（可选，默认使用启用的第一个）
  modelId?: string           // 指定使用的模型 ID（可选，默认使用提供商的默认模型）
  tools: AgenticToolConfig[] // 启用的工具列表
  maxIterations: number      // 最大迭代次数
  timeout: number            // 超时时间（秒）
  updatedAt: string          // 更新时间
}

// LLM 智能审核产物配置（complete 时写入前把关）
export interface LlmReviewParams {
  temperature: number        // 温度（默认 0，保证校验确定性）
  maxTokens: number          // 最大输出 token（默认 1024）
  timeoutMs: number          // 审核请求超时（毫秒，默认 90000；思考型模型长产物实测 37-44s）
}

export interface LlmReviewConfig {
  enabled: boolean           // 是否启用 workflow next 产物智能审核
  providerId: string         // 引用 llm-config.json 的提供商 id（空则用第一个）
  model: string              // 模型（空则用提供商默认模型）
  prompt: string             // 审核提示词模板，占位符 {{node_task}} {{artifact}}
  params: LlmReviewParams
}

// ========== Agent Loop 类型定义 ==========

// Agent Loop 事件类型
export type AgentLoopEventType =
  | 'agent_start'      // Agent 开始执行
  | 'agent_end'        // Agent 执行结束
  | 'turn_start'       // 单轮开始
  | 'turn_end'         // 单轮结束
  | 'thinking'         // LLM 正在思考
  | 'tool_call'        // 工具调用
  | 'tool_result'      // 工具执行结果
  | 'message'          // LLM 消息
  | 'error'            // 错误

// Agent Loop 事件
export interface AgentLoopEvent {
  type: AgentLoopEventType
  timestamp: string
  data: {
    // agent_start / agent_end
    task?: string
    success?: boolean
    result?: string
    totalTurns?: number
    totalToolCalls?: number
    duration?: number
    // turn_start / turn_end
    turnNumber?: number
    // thinking
    content?: string
    // tool_call
    toolName?: string
    toolArgs?: Record<string, unknown>
    // tool_result
    toolOutput?: string
    toolSuccess?: boolean
    // error
    error?: string
  }
}

// Agent Loop 配置
export interface AgentLoopConfig {
  provider: LLMProvider      // LLM 提供商配置
  model: string              // 模型 ID
  tools: AgenticToolConfig[] // 启用的工具列表
  maxIterations: number      // 最大迭代次数
  timeout: number            // 超时时间（秒）
  projectPath: string        // 项目路径
  task: string               // 用户任务
}

// ========== 技能模块类型定义 ==========

// 技能文件类型
export type SkillFileType = 'skill'

// 技能资源文件
export interface SkillResource {
  name: string          // 文件名
  path: string          // 相对路径
  type: 'scripts' | 'references' | 'examples'
  content?: string      // 文件内容（编辑时使用）
}

// 技能文件定义
export interface SkillFile {
  id: string
  name: string              // 从 frontmatter 的 name 字段读取
  type: SkillFileType       // 固定为 'skill'
  description: string       // 从 frontmatter 的 description 字段读取
  content: string           // SKILL.md frontmatter 后的内容
  scripts: string[]         // scripts 目录下的文件列表
  references: string[]      // references 目录下的文件列表
  examples: string[]        // examples 目录下的文件列表
  createdAt: string
  updatedAt: string         // 从文件系统获取
}

// 创建技能时的输入数据
export interface CreateSkillInput {
  name: string
  description?: string
  content: string
  scripts?: { name: string; content: string }[]
  references?: { name: string; content: string }[]
  examples?: { name: string; content: string }[]
}

// 工作流实例
export interface WorkflowInstance {
  instanceId: string
  workflowName: string
  createdAt: string
  updatedAt: string
  status: string
  initialInput?: string
  currentName?: string
  step?: number
  loopCount?: number
  retryCount?: number
  lastNode?: string
  completedNodes?: string[]
  artifactCount: number
}

export interface InstanceArtifact {
  nodeName: string
  invokeId: string
  version: string
  content: string
  updatedAt: string
}

export interface InstanceTraceEvent {
  status: string
  node: string
  invoke: string
  branch?: string
  time: string
  completedTime?: string | null
}

export interface InstanceDetail {
  trace: InstanceTraceEvent[]
  artifacts: InstanceArtifact[]
  traceLog: string
  instanceMd: string
}

// ==================== 任务管理 ====================
// 数据落盘在 .ocean/tasks/{task-name}/：
//   TASK.md（YAML frontmatter + 正文=任务内容）、context/*.md、trace/trace.jsonl

// 任务状态（仅前进：等待处理 → 处理中 →（已完成 | 已取消）；终态锁定）
export type TaskStatus = '等待处理' | '处理中' | '已完成' | '已取消'

// 任务列表项（对应 .ocean/tasks/{task-name}/TASK.md frontmatter）
export interface TaskSummary {
  name: string
  status: TaskStatus
  handler: string
  relatedCodebases: string[]
  tags: string[]
  relatedTasks: string[]
  /** 绑定的 Ocean 工作流名称（空串 = 未绑定，可选） */
  workflow: string
  /** 绑定的工作流实例 ID（空串 = 未绑定，可选） */
  workflowInstance: string
  createdAt: string
  updatedAt: string
}

// 任务上下文（.ocean/tasks/{task-name}/context/*.md 或 context/{folder}/*.md）
export interface TaskContextFile {
  name: string
  /** 所属文件夹（文件夹是唯一合法布局） */
  folder: string
  content: string
  updatedAt: string
}

// 任务 trace 事件（.ocean/tasks/{task-name}/trace/trace.jsonl，紧凑 JSON 行）
export interface TaskTraceEvent {
  ts: string
  type: string
  /** 历史字段：仅改造前的旧事件有中文说明；新事件只写 type + 参数，展示层按语言组装。 */
  message?: string
  from?: string
  to?: string
  fields?: string[]
  name?: string
  folder?: string | null
}

// 任务详情（renderer 直连 core 返回）
export interface TaskDetail {
  task: TaskSummary & { content: string }
  contexts: TaskContextFile[]
  trace: TaskTraceEvent[]
}

// 创建任务入参（名称/内容必填，其余选填；context 为初始上下文内容）
export interface CreateTaskPayload {
  name: string
  content: string
  handler?: string
  relatedCodebases?: string[]
  tags?: string[]
  relatedTasks?: string[]
  workflow?: string
  workflowInstance?: string
  context?: string
}

// 更新任务入参（状态仅处理中时可选改为已完成/已取消）
export interface UpdateTaskPayload {
  name: string
  content: string
  handler?: string
  relatedCodebases?: string[]
  tags?: string[]
  relatedTasks?: string[]
  workflow?: string
  workflowInstance?: string
  status?: TaskStatus
}

// ==================== 代码库 ====================

// 代码库创建来源（与 electron/core/codebases.ts 契约一致）
export type CodebaseSource = 'url' | 'blank' | 'local'

// 代码库信息（名称=目录名，preview=README 内容预览）
export interface CodebaseInfo {
  name: string
  preview: string
}

// 代码库创建入参（content 为空项目创建时直接写入 README 的初始内容）
export interface CreateCodebasePayload {
  type: CodebaseSource
  url?: string
  description?: string
  content?: string
  sourcePath?: string
}

// 统一返回契约：成功（携带数据）或失败（携带错误信息）
export type CodebaseResult<T> = ({ success: true } & T) | { success: false; error: string }

// 检索命中（行号+前后文）
export interface CodebaseSearchHit {
  name: string
  line: number
  text: string
  before: string[]
  after: string[]
}
// ===== 资产审核与本地托管（.ocean/.git + reviewQueue） =====

// 六类托管资产
export type AssetKind = 'nodes' | 'resources' | 'agents' | 'knowledges' | 'skills' | 'workflows'

// ===== 资产引用图（与 electron/core/reference-graph.ts 的只读 IPC 返回一致）=====
export interface ReferenceNode {
  kind: AssetKind
  name: string
  // 相对 .ocean/ 的主文档路径；悬空目标使用规范路径。
  path: string
  missing?: true
  // 查询直接入向/出向邻居时，对应边的 relation。
  relation?: string
  // impact 的传递深度（审核详情只取直接入向，通常不出现）。
  depth?: number
}

export interface ReferenceEdge {
  from: string
  to: string
  relation?: string
}

export interface ReferenceGraphData {
  nodes: ReferenceNode[]
  edges: ReferenceEdge[]
}

export interface ReferenceImpactData {
  count: number
  references: ReferenceNode[]
}

// ===== 引用索引初始化（IPC: reference-init，返回 electron/core/reference-init-result.ts）=====
// 四类动作与 core 一致：up-to-date / queued / pending-exists / failed
export interface ReferenceInitCounts {
  upToDate: number
  queued: number
  pendingExists: number
  failed: number
}

export interface ReferenceInitResultItem {
  kind: AssetKind
  name: string
  action: 'up-to-date' | 'queued' | 'pending-exists' | 'failed'
  reason?: string
  warning?: string
  timestamp?: string
}

export interface ReferenceInitData {
  total: number
  counts: ReferenceInitCounts
  results: ReferenceInitResultItem[]
}

export interface ReferenceInitResult {
  success: boolean
  data?: ReferenceInitData
  error?: string
}

export type ReviewStatus = 'pending' | 'approved' | 'rejected'

// 审核来源（只影响卡片展示：新建 = 全新增）
export type ReviewSource = 'create' | 'update'

export interface ReviewEntry {
  kind: AssetKind
  name: string
  timestamp: string
  status: ReviewStatus
  reviewReason?: string
  // 主 Markdown 在快照内的相对路径；纯数据快照（如只改 meta-data/flow.json）为 null
  primaryRelPath: string | null
  files: Array<{ relPath: string; content: string }>
  source: ReviewSource
  // 入队时该资产在托管分支 HEAD 的基线标识（blob / tree SHA，或 absent）
  baseRef?: string
  // 快照基线已落后于线上 HEAD（主进程在列队列时标注）：通过会被后端拒绝，审核页要标「已过时」
  stale?: boolean
}

// 已通过列表来自 git log（一次通过 = 该资产一条 commit）
export interface ReviewCommitEntry {
  hash: string
  date: string
  message: string
  kind: AssetKind
  name: string
}

// 审核详情：同一文件的线上内容与快照内容（新建资产 liveContent 为 null）
export type ReviewFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'unchanged'

export interface ReviewFileDiff {
  path: string
  // 仅重命名文件：路径变更前的旧路径
  oldPath?: string
  liveContent: string | null
  snapshotContent: string
  // 快照内容不是合法 UTF-8 时置 true（正常链路不会出现：二进制不进快照）
  binary?: boolean
  status: ReviewFileStatus
  adds: number
  dels: number
}

// 审核详情：逐文件 diff + 线上被排除在 diff 之外的二进制文件
// + 通过时会被删除的文件 + 不会被删的线上文件
export interface ReviewDetail {
  files: ReviewFileDiff[]
  // 二进制文件（不参与 diff）：进不了快照，通过时也不会被改写/删除
  binaryFiles: string[]
  // 不在快照内、HEAD 里快照域内的文本文件：通过时会从线上删除（点「通过」之前就展示）
  deletedFiles: string[]
  // 快照之外的 HEAD 文本文件里不会被删的部分（快照域之外的路径如 instance 段）；工作区未跟踪文件不在 HEAD、不列入
  skippedPruneFiles: string[]
}

// 首次同步门禁状态（与 electron/core/review-git.ts 的 SyncGateState 一致）
// unmanaged = 未托管；first = 选中分支 tip == 初始化提交（可首次同步）；
// synced = 已完成首次同步；error = 仓库不可用 / 校验失败
export type ReviewSyncGateState = 'unmanaged' | 'first' | 'synced' | 'error'

export interface ReviewGitStatus {
  managed: boolean
  branch: string | null
  hasCommits: boolean
  // 未提交变更数
  pendingCommits: number
  // 待审条数
  pendingReviews: number
  // 是否存在待迁移的旧知识库仓库 .ocean/knowledges/.git
  legacyKnowledgeRepo: boolean
  // 有 .ocean/.git 但 git 不可用/仓库损坏时的错误（此时 managed=false 但不能当「未托管」处理）
  error?: string
  // 首次同步门禁（设置中选中的托管分支的判定）
  syncState: ReviewSyncGateState
  syncBranch: string
  syncError?: string
}

export interface ReviewConfig {
  branch: string
  // 首次同步门禁的初始化提交 hash（40 位全 SHA，由主进程 init 时写入；老项目可能为空串）
  initialCommit?: string
  llmCommitMessageEnabled: boolean
  llmCommitMessagePrompt: string
  llmProviderId: string
  llmModel: string
}

// ========== 一键同步资产（review sync）==========
// 与 electron/core/review-sync.ts 的 AssetSync* 类型逐一对应（主进程直接返回 core 结果）

export type AssetSyncSkipReason =
  | 'instance'
  | 'git-dir'
  | 'ds-store'
  | 'review-meta'
  | 'outside-snapshot'

export interface ReviewSyncSkippedFile {
  // 相对 .ocean/ 的路径
  path: string
  kind: AssetKind
  reason: AssetSyncSkipReason
}

// 按类型的文件计数（维度可重叠：untracked/modified 是 git 状态，normalize 是 frontmatter 状态）
export interface ReviewSyncKindCount {
  kind: AssetKind
  total: number
  untracked: number
  modified: number
  normalize: number
  unchanged: number
}

export interface ReviewSyncNormalizeFile {
  path: string
  kind: AssetKind
  name: string
  // 将补齐的字段名（reviewStatus / reviewedAt）
  fields: string[]
}

// 同步计划（纯读，不写盘不提交）
export interface ReviewSyncPlan {
  success: boolean
  error?: string
  counts: Record<AssetKind, ReviewSyncKindCount>
  total: number
  untrackedFiles: string[]
  modifiedFiles: string[]
  normalizeFiles: ReviewSyncNormalizeFile[]
  hasChanges: boolean
  // 受本次同步影响的过期待审条数（只统计，不删除不改写队列条目）
  stalePending: number
  // 原样入库的非文本文件（二进制 / 不合法 UTF-8）：不写、不补审核标记，内容一字不改
  binaryFiles: string[]
  // 被排除、不参与同步的文件（不写、不 stage、不删除）
  skipped: ReviewSyncSkippedFile[]
  skippedCounts: Record<AssetSyncSkipReason, number>
  // 首次同步门禁（选中分支 config.branch 的 tip 是否等于初始化提交）
  syncState: ReviewSyncGateState
  syncBranch: string
  syncInitialCommit?: string
  syncTip?: string
  syncError?: string
}

// 同步结果（已执行）
export interface ReviewSyncResult {
  success: boolean
  error?: string
  changed: boolean
  // 当前分支已完成首次同步：本次未写盘、未提交（changed 必为 false）
  alreadySynced?: boolean
  commitHash?: string
  commitMessage?: string
  normalizedFiles: string[]
  addedFiles: string[]
  modifiedFiles: string[]
  counts: Record<AssetKind, ReviewSyncKindCount>
  total: number
  stalePending: number
  // 原样入库的非文本文件（未规范化、字节未改）
  binaryFiles: string[]
  skipped: ReviewSyncSkippedFile[]
  skippedCounts: Record<AssetSyncSkipReason, number>
  // 首次同步门禁（与 plan 同源）
  syncState: ReviewSyncGateState
  syncBranch: string
  syncInitialCommit?: string
  syncTip?: string
  syncError?: string
}

// 正文/flow.json 中未进入引用图的链接，与 electron/core/reference.ts 的结构化结果同构。
// reason 保留 string 兜底：主进程新增 reason 时不至于让旧渲染端类型编译失败。
export type ReferenceUnresolvedReason =
  | 'ambiguous-bare-name'
  | 'unknown-bare-name'
  | 'invalid-path'
  | 'malformed-wikilink'
export interface ReferenceUnresolvedLink {
  raw: string
  reason: ReferenceUnresolvedReason | string
  relation?: string
  candidates?: Array<{ type: AssetKind; name: string }>
}

export type ReferenceIgnoredReason =
  | 'library'
  | 'codebase'
  | 'index'
  | 'local-workflow-node'
  | 'non-asset'
export interface ReferenceIgnoredLink {
  raw: string
  reason: ReferenceIgnoredReason | string
  relation?: string
}

export interface ReferenceWarning {
  code?: string
  message: string
}

// 资产写入结果：queued 表示内容已进入审核队列（线上文件保持已审版本不变）
export interface AssetSaveOutcome {
  success: boolean
  queued?: boolean
  timestamp?: string
  error?: string
  // 托管态下「剥离审核字段后与线上已通过内容完全一致」：什么都没入队，队列与线上都不动。
  // UI 要提示「与线上无差异，未入队」（与 CLI 同一句），且不能再说成「已进入审核队列/保存成功」
  unchanged?: boolean
  // 目录型资产里被丢弃的非文本文件（二进制 / 非 UTF-8 文本）：不写入、不进快照，磁盘原文件保持不变。
  // UI/CLI 必须提示，否则用户会以为编辑已保存（P1-A / P2-R2）
  skippedBinaryFiles?: string[]
  // 未进入引用图的链接：桌面端保存必须与 CLI 一样给出非阻断 warning，否则用户以为引用生效。
  referenceUnresolved?: ReferenceUnresolvedLink[]
  // 只透传 reason=non-asset 的 ignored（library/codebase/index/局部节点属于设计内忽略）
  referenceIgnored?: ReferenceIgnoredLink[]
  // 不阻断保存的诊断；malformed 已在 referenceUnresolved 中逐条给出，调用方不应重复展示
  referenceWarnings?: ReferenceWarning[]
}

// 审核提交信息可用的 LLM 提供商（pi 来源与 app 自带 provider 同构）
export interface ReviewLlmProvider {
  id: string
  name: string
  type: LLMProviderType
  baseUrl: string
  apiKey: string
  defaultModel: string
  availableModels: string[]
  isEnabled: boolean
  // pi 来源：是否为 pi settings.json 的默认 provider
  isDefault?: boolean
}

// 单个资产的变更历史（托管分支上触及该资产的提交）
export interface ReviewAssetCommit {
  hash: string
  date: string
  message: string
}

// 某次提交里该资产的逐文件变更（before/after 全文，交给 diff 组件）
export interface ReviewAssetDiffFile {
  path: string
  before: string
  after: string
}
