// Electron 本地存储工具

import type { AppConfig, AssetGraphConfig, KnowledgeGraphConfig, AgenticConfig, AgenticToolConfig, LlmReviewConfig, Usage, AgentLoopEvent, AssetRoot, AppLanguage, TaskSummary, TaskDetail, CreateTaskPayload, UpdateTaskPayload, AssetKind, ReferenceNode, ReferenceGraphData, ReferenceImpactData, ReferenceInitResult, ReviewEntry, ReviewCommitEntry, ReviewFileDiff, ReviewDetail, ReviewGitStatus, ReviewSyncGateState, ReviewConfig, AssetSaveOutcome, ReferenceUnresolvedLink, ReferenceIgnoredLink, ReferenceWarning, ReviewAssetCommit, ReviewAssetDiffFile, ReviewLlmProvider, ReviewSyncPlan, ReviewSyncResult } from '../types'
import { generateWorkflowMdContent, ensureWorkflowId } from './workflow-generator'
import { updateCachedAssetRoot } from './asset-config'
import { parse, Document, isMap, isScalar, isSeq } from 'yaml'
import { DEFAULT_LANGUAGE, isAppLanguage, normalizeLanguage } from '../i18n'
import { assetRootToSide, composeAgentView, generateSubAgentMarkdown, type Side } from './subAgentView'
import { generateKnowledgeIndex } from '../../electron/core/knowledge-index'
import { DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT } from './reviewPrompt'
import { getBuiltinPromptTemplate } from './defaultPromptTemplates'
import { SKILL_RESOURCE_TYPES, buildSkillAssetFiles, type SkillDraftInput } from './skillDraft'
import { normalizeReviewSyncPlan, normalizeReviewSyncResult, emptyReviewSyncPlan, emptyReviewSyncResult } from './reviewSync'
import type { CliCheckResult } from './cliStatus'
import i18n from '../i18n'
import { applyAppConfigMemoryPatch, captureLanguageEpoch, isLanguageEpochCurrent } from './languageIntent'

// 内置模板（Prompt 模板 / 生成内容）跟随当前界面语言；界面语言本身跟随当前项目。
const builtinTemplateLanguage = (): AppLanguage => normalizeLanguage(i18n.resolvedLanguage ?? i18n.language)

// 重新导出工作流生成器函数
export { generateWorkflowMdContent }

// 知识库文件夹树节点
export interface KnowledgeFolder {
  name: string
  path: string
  children: KnowledgeFolder[]
}

// IPC 保存结果：core 的 reference* 字段必须原样回到渲染进程，否则桌面端仍会静默丢弃。
type IpcAssetSaveResult = {
  success: boolean
  queued?: boolean
  timestamp?: string
  unchanged?: boolean
  skippedBinaryFiles?: string[]
  referenceUnresolved?: ReferenceUnresolvedLink[]
  referenceIgnored?: ReferenceIgnoredLink[]
  referenceWarnings?: ReferenceWarning[]
  error?: string
}

// 声明全局 window.electronAPI
declare global {
  interface Window {
    electronAPI?: {
      getAppVersion: () => Promise<string>
      // 工作流文件相关（Markdown 格式，以名称命名文件）
      // 工作流文件夹操作（新版文件夹结构）
      createWorkflowFolder: (name: string) => Promise<{ success: boolean; folderPath?: string; error?: string }>
      loadWorkflowMd: (name: string) => Promise<{ success: boolean; content: string | null; mtime: string | null; error?: string }>
      saveWorkflowMd: (name: string, content: string) => Promise<IpcAssetSaveResult>
      loadWorkflowFlowJson: (name: string) => Promise<{ success: boolean; content: string | null; mtime: string | null; error?: string }>
      saveWorkflowFlowJson: (name: string, content: string) => Promise<IpcAssetSaveResult>
      saveWorkflowAsset: (name: string, payload: { md?: string; flowJson?: string; localNodes?: { name: string; content: string }[] }) => Promise<IpcAssetSaveResult>
      loadAllWorkflowFolders: () => Promise<{ success: boolean; folders?: string[]; error?: string }>
      loadLegacyWorkflows: () => Promise<{ success: boolean; files?: string[]; error?: string }>
      deleteWorkflowFolder: (name: string) => Promise<{ success: boolean; error?: string }>
      renameWorkflowFolder: (oldName: string, newName: string) => Promise<{ success: boolean; error?: string }>
      // 工作流导入/导出：仅选路径（打包/解压由渲染进程直连 dist 模块完成）
      pickWorkflowPackageExportPath: (defaultFileName?: string) => Promise<{ success: boolean; path?: string | null; error?: string }>
      pickWorkflowPackageImportPath: () => Promise<{ success: boolean; path?: string | null; error?: string }>
      // 工作流实例相关
      listWorkflowInstances: () => Promise<{ success: boolean; instances?: any[]; error?: string }>
      readInstanceFile: (workflowName: string, instanceId: string, fileName: string) => Promise<{ success: boolean; content?: string; error?: string }>
      readInstanceDetail: (workflowName: string, instanceId: string) => Promise<{ success: boolean; detail?: any; error?: string }>
      // 实例详情实时推送（fs.watch → 增量 delta）
      subscribeInstanceDetail: (workflowName: string, instanceId: string) => Promise<{ success: boolean; detail?: any; error?: string }>
      unsubscribeInstanceDetail: () => Promise<{ success: boolean }>
      onInstanceDetailDelta: (callback: (delta: Record<string, any>) => void) => () => void
      // 任务管理（存储在 .ocean/tasks/ 目录）
      listTasks: () => Promise<{ success: boolean; tasks?: TaskSummary[]; error?: string }>
      readTaskDetail: (taskName: string) => Promise<{ success: boolean; detail?: TaskDetail; error?: string }>
      createTask: (payload: CreateTaskPayload) => Promise<{ success: boolean; task?: TaskSummary; error?: string }>
      updateTask: (payload: UpdateTaskPayload) => Promise<{ success: boolean; task?: TaskSummary; error?: string }>
      saveTaskContext: (payload: { taskName: string; contextName: string; content: string }) => Promise<{ success: boolean; isUpdate?: boolean; error?: string }>
      // 节点文件相关（Markdown 格式，以名称命名文件）
      saveNodeFile: (name: string, content: string) => Promise<IpcAssetSaveResult>
      loadNodeFile: (name: string) => Promise<{ success: boolean; content: string | null; mtime: string | null; error?: string }>
      deleteNodeFile: (name: string) => Promise<{ success: boolean; error?: string }>
      loadAllNodeFiles: () => Promise<{ success: boolean; files?: string[]; error?: string }>
      // 局部节点文件相关（存储在工作流的nodes目录下）
      saveLocalNode: (workflowName: string, nodeName: string, content: string) => Promise<{ success: boolean; error?: string }>
      loadLocalNode: (workflowName: string, nodeName: string) => Promise<{ success: boolean; content: string | null; mtime: string | null; error?: string }>
      loadAllLocalNodes: (workflowName: string) => Promise<{ success: boolean; files?: string[]; error?: string }>
      deleteLocalNode: (workflowName: string, nodeName: string) => Promise<{ success: boolean; error?: string }>
      // 资源文件相关（Markdown 格式，以名称命名文件）
      saveResourceFile: (name: string, content: string) => Promise<IpcAssetSaveResult>
      loadResourceFile: (name: string) => Promise<{ success: boolean; content: string | null; mtime: string | null; error?: string }>
      deleteResourceFile: (name: string) => Promise<{ success: boolean; error?: string }>
      loadAllResourceFiles: () => Promise<{ success: boolean; files?: string[]; error?: string }>
      // 智能体文件相关（Markdown 格式，存储在 .ocean/agents/ 目录）
      saveAgentFile: (name: string, content: string) => Promise<IpcAssetSaveResult>
      loadAgentFile: (name: string) => Promise<{ success: boolean; content: string | null; mtime: string | null; error?: string }>
      deleteAgentFile: (name: string) => Promise<{ success: boolean; error?: string }>
      loadAllAgentFiles: () => Promise<{ success: boolean; files?: string[]; error?: string }>
      // 知识库文件相关（Markdown 格式，存储在 knowledges 目录）
      saveKnowledgeFile: (name: string, content: string) => Promise<IpcAssetSaveResult>
      loadKnowledgeFile: (name: string) => Promise<{ success: boolean; content: string | null; mtime: string | null; error?: string }>
      deleteKnowledgeFile: (name: string) => Promise<{ success: boolean; error?: string }>
      loadAllKnowledgeFiles: () => Promise<{ success: boolean; files?: string[]; error?: string }>
      listKnowledgeFolders: () => Promise<{ success: boolean; folders?: KnowledgeFolder[]; error?: string }>
      // 资产审核托管（.ocean/.git + reviewQueue；P1 只提供内核能力）
      reviewGitStatus: () => Promise<{ success: boolean; managed?: boolean; branch?: string | null; hasCommits?: boolean; pendingCommits?: number; pendingReviews?: number; legacyKnowledgeRepo?: boolean; syncState?: ReviewSyncGateState; syncBranch?: string; syncError?: string; error?: string }>
      reviewGitInit: () => Promise<{ success: boolean; alreadyManaged?: boolean; branch?: string; hasCommits?: boolean; error?: string }>
      reviewGitBranchSet: (branch: string) => Promise<{ success: boolean; error?: string }>
      reviewGitLegacyRemove: () => Promise<{ success: boolean; error?: string }>
      reviewList: () => Promise<{ success: boolean; pending?: ReviewEntry[]; rejected?: ReviewEntry[]; approved?: ReviewCommitEntry[]; error?: string }>
      reviewDetail: (kind: AssetKind, name: string, timestamp: string) => Promise<{ success: boolean; entry?: ReviewEntry | null; files?: ReviewFileDiff[]; binaryFiles?: string[]; deletedFiles?: string[]; skippedPruneFiles?: string[]; error?: string }>
      reviewApprove: (kind: AssetKind, name: string, timestamp: string, message?: string) => Promise<{ success: boolean; hash?: string; message?: string; error?: string }>
      reviewReject: (kind: AssetKind, name: string, timestamp: string, reason: string) => Promise<{ success: boolean; error?: string }>
      reviewLlmOptions: () => Promise<{ success: boolean; piProviders?: ReviewLlmProvider[]; error?: string }>
      reviewAssetHistory: (kind: AssetKind, name: string) => Promise<{ success: boolean; managed?: boolean; commits?: ReviewAssetCommit[]; error?: string }>
      reviewAssetDiff: (kind: AssetKind, name: string, hash: string) => Promise<{ success: boolean; files?: ReviewAssetDiffFile[]; error?: string }>
      loadReviewConfig: () => Promise<{ success: boolean; config?: ReviewConfig | null; error?: string }>
      saveReviewConfig: (config: ReviewConfig) => Promise<{ success: boolean; error?: string }>
      // 一键同步资产：plan 只读（预览），apply 写盘 + 一条总提交
      reviewSyncPlan: () => Promise<Partial<ReviewSyncPlan>>
      reviewSyncApply: () => Promise<Partial<ReviewSyncResult>>
      // 技能文件相关（目录结构，存储在 .ocean/skills/ 目录）
      createSkillDirectory: (name: string, input: any) => Promise<{ success: boolean; queued?: boolean; error?: string }>
      saveSkillDirectory: (name: string, files: { relPath: string; content: string }[]) => Promise<IpcAssetSaveResult>
      saveSkillFile: (name: string, content: string) => Promise<IpcAssetSaveResult>
      loadSkillFile: (name: string) => Promise<{ success: boolean; content: string | null; mtime: string | null; error?: string }>
      deleteSkillDirectory: (name: string) => Promise<{ success: boolean; error?: string }>
      loadAllSkillDirectories: () => Promise<{ success: boolean; directories?: string[]; error?: string }>
      // 技能资源文件操作
      saveSkillResource: (skillName: string, resourceType: string, fileName: string, content: string) => Promise<IpcAssetSaveResult>
      loadSkillResource: (skillName: string, resourceType: string, fileName: string) => Promise<{ success: boolean; content: string | null; error?: string }>
      deleteSkillResource: (skillName: string, resourceType: string, fileName: string) => Promise<{ success: boolean; error?: string }>
      listSkillResources: (skillName: string, resourceType: string) => Promise<{ success: boolean; files?: string[]; textFiles?: string[]; nonTextFiles?: string[]; error?: string }>
      // 项目相关 API
      openFolderDialog: () => Promise<{ success: boolean; path: string | null; error?: string }>
      loadAppConfig: () => Promise<{ success: boolean; config: AppConfig; error?: string }>
      saveAppConfig: (config: AppConfig) => Promise<{ success: boolean; error?: string }>
      initProjectDir: (projectPath: string) => Promise<{ success: boolean; projectId?: string; projectName?: string; error?: string }>
      setProjectPath: (projectPath: string | null) => Promise<{ success: boolean; projectId?: string; projectName?: string; error?: string }>
      // 知识图谱配置 API（存储在 .ocean 目录）
      loadKnowledgeGraphConfig: () => Promise<{ success: boolean; config: KnowledgeGraphConfig | null; error?: string }>
      saveKnowledgeGraphConfig: (config: KnowledgeGraphConfig) => Promise<{ success: boolean; error?: string }>
      // 资产图谱配置 API（存储在 .ocean 目录，与知识图谱配置互相独立）
      loadAssetGraphConfig: () => Promise<{ success: boolean; config: AssetGraphConfig | null; error?: string }>
      saveAssetGraphConfig: (config: AssetGraphConfig) => Promise<{ success: boolean; error?: string }>
      // 资产加载来源 API（存储在 .ocean/asset-root.json）
      loadAssetRoot: () => Promise<{ success: boolean; assetRoot: AssetRoot; error?: string }>
      saveAssetRoot: (assetRoot: AssetRoot) => Promise<{ success: boolean; error?: string }>
      // 设置模块 API
      testLLMConnection: (provider: any) => Promise<{ success: boolean; status?: number; statusText?: string; body?: string; json?: any; usage?: Usage; error?: string }>
      testExecutablePath: (filePath: string) => Promise<{ success: boolean; exists?: boolean; isExecutable?: boolean; path?: string; error?: string }>
      // workflow-cli 安装管理 API
      checkCliInstalled: () => Promise<CliCheckResult>
      installCli: () => Promise<{ success: boolean; path?: string; note?: string; error?: string }>
      // LLM 调用 API
      callLLMApi: (provider: any, prompt: string, model?: string) => Promise<{ success: boolean; content?: string; usage?: Usage; error?: string }>
      // LLM 配置文件 API
      saveLLMConfig: (config: any) => Promise<{ success: boolean; error?: string }>
      loadLLMConfig: () => Promise<{ success: boolean; config: any; error?: string }>
      // Agentic 配置文件 API
      saveAgenticConfig: (config: any) => Promise<{ success: boolean; error?: string }>
      loadAgenticConfig: () => Promise<{ success: boolean; config: any; error?: string }>
      // LLM 智能审核配置文件 API
      saveLlmReviewConfig: (config: any) => Promise<{ success: boolean; error?: string }>
      loadLlmReviewConfig: () => Promise<{ success: boolean; config: any; error?: string }>
      // Agentic 工具执行 API
      executeAgenticTool: (params: {
        type: 'read' | 'write' | 'edit' | 'bash'
        cwd?: string
        path?: string
        content?: string
        offset?: number
        limit?: number
        oldText?: string
        newText?: string
        pattern?: string
        glob?: string
        ignoreCase?: boolean
        command?: string
        timeout?: number
      }) => Promise<{ success: boolean; output?: string; error?: string }>
      // Agent Loop API（真正的 LLM 驱动工具调用）
      runAgentLoop: (config: {
        provider: any
        model: string
        tools: AgenticToolConfig[]
        maxIterations: number
        timeout: number
        projectPath: string
        task: string
      }) => Promise<{
        success: boolean
        result?: string
        error?: string
        totalTurns?: number
        totalToolCalls?: number
        duration?: number
      }>
      abortAgentLoop: () => Promise<{ success: boolean; message?: string }>
      // Agent Loop 事件监听
      onAgentLoopEvent: (callback: (event: AgentLoopEvent) => void) => () => void
      // 技能模块模板文件 API
      saveSkillTemplateFile: (templateType: 'llm-create' | 'agentic-create' | 'llm-optimize', content: string) => Promise<{ success: boolean; error?: string }>
      loadSkillTemplateFile: (templateType: 'llm-create' | 'agentic-create' | 'llm-optimize') => Promise<{ success: boolean; content: string | null; error?: string }>
      // 项目级通用设置（<项目>/.ocean/setting/general.json）
      loadGeneralSettings?: (projectPath?: string | null) => Promise<{ success: boolean; settings?: Record<string, unknown> | null; error?: string }>
      saveGeneralSettings?: (settings: Record<string, unknown>, projectPath?: string | null) => Promise<{ success: boolean; error?: string }>
      // 网页端宿主 API（仅桌面端提供；网页端浏览器内为 undefined）
      webServerStatus?: () => Promise<{ running: boolean; port: number | null; pid: number | null; project: string | null }>
      webServerStart?: (projectPath: string) => Promise<{ success: boolean; alreadyRunning?: boolean; port?: number; pid?: number; error?: string }>
      webServerStop?: () => Promise<{ success: boolean; wasRunning?: boolean }>
      // 知识模块模板文件 API
      saveKnowledgeTemplateFile: (templateType: 'agentic-create', content: string) => Promise<{ success: boolean; error?: string }>
      loadKnowledgeTemplateFile: (templateType: 'agentic-create') => Promise<{ success: boolean; content: string | null; error?: string }>
      // 资产引用图（只读，读线上 .ocean，不缓存）
      referenceIn: (kind: AssetKind, name: string) => Promise<{ success: boolean; data?: ReferenceNode[]; error?: string }>
      referenceOut: (kind: AssetKind, name: string) => Promise<{ success: boolean; data?: ReferenceNode[]; error?: string }>
      referenceGraph: (options?: { center?: { kind: AssetKind; name: string }; depth?: number }) => Promise<{ success: boolean; data?: ReferenceGraphData; error?: string }>
      referenceImpact: (kind: AssetKind, name: string) => Promise<{ success: boolean; data?: ReferenceImpactData; error?: string }>
      // 六类列表/搜索的索引取数（网页端为 unavailable，页面回落 loader）
      assetsListByKind?: (kind: 'agents' | 'nodes' | 'resources' | 'skills' | 'knowledges' | 'workflows') => Promise<{
        success: boolean
        source?: 'index' | 'unavailable'
        reason?: string
        items?: any[]
        error?: string
      }>
      assetsSearch?: (kind: 'agents' | 'nodes' | 'resources' | 'skills' | 'knowledges' | 'workflows', query: string) => Promise<{
        success: boolean
        source?: 'index' | 'unavailable'
        reason?: string
        items?: any[]
        error?: string
      }>
    }
  }
}

// 检查是否在 Electron 环境中
export const isElectron = (): boolean => {
  return typeof window !== 'undefined' && !!window.electronAPI
}

// ===== 工作流文件存储方法（Markdown 格式）=====

/**
 * 中文数字转阿拉伯数字
 */
const chineseToNumber = (str: string): number => {
  const chineseNumbers: Record<string, number> = {
    '一': 1, '二': 2, '三': 3, '四': 4, '五': 5,
    '六': 6, '七': 7, '八': 8, '九': 9, '十': 10,
  }
  if (chineseNumbers[str]) {
    return chineseNumbers[str]
  }
  return parseInt(str, 10) || 1
}

/**
 * 生成工作流 Markdown 内容
 */
export const generateWorkflowMd = (workflow: any, nodes: any[], edges: any[]): string => {
  const workflowId = ensureWorkflowId(workflow)
  const lines: string[] = []

  // 清理 edges 中可能存在的循环引用（如 selected 属性）
  const cleanEdges = edges.map(edge => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: edge.type,
    label: edge.label,
    data: edge.data,
  }))

  // 清理 nodes 中可能存在的循环引用
  const cleanNodes = nodes.map(node => ({
    id: node.id,
    type: node.type,
    position: node.position,
    data: node.data,
  }))

  // 构建 flowData JSON
  const flowData = JSON.stringify({ nodes: cleanNodes, edges: cleanEdges })

  // Frontmatter
  lines.push('---')
  lines.push(`type: workflow`)
  lines.push(`id: ${workflowId}`)
  lines.push(`name: ${workflow.name}`)
  if (workflow.description) {
    lines.push(`description: ${workflow.description}`)
  }
  // 添加 flowData 字段，使用 JSON 字符串格式
  lines.push(`flowData: '${flowData}'`)
  lines.push('---')
  lines.push('')

  // 标题
  lines.push(`# ${workflow.name}`)
  lines.push('')

  // 描述
  if (workflow.description) {
    lines.push('## 描述')
    lines.push(`- ${workflow.description}`)
    lines.push('')
  }

  // 输入物料
  if (workflow.inputs && workflow.inputs.length > 0) {
    lines.push('## 输入物料')
    workflow.inputs.forEach((input: string) => {
      lines.push(`- ${input}`)
    })
    lines.push('')
  }

  // 输出产物
  if (workflow.outputs && workflow.outputs.length > 0) {
    lines.push('## 输出产物')
    workflow.outputs.forEach((output: string) => {
      lines.push(`- ${output}`)
    })
    lines.push('')
  }

  // 流程
  lines.push('## 流程')
  lines.push('')

  // 辅助函数：递归输出分支信息（新格式）
  // endStepCounter 用于计算结束节点应该显示的 Step 编号
  const writeBranches = (branches: any[], endStepCounter: number, indent: string = '') => {
    branches.forEach((branch: any) => {
      // 使用 ##### 作为分支标题
      lines.push(`${indent}##### ${branch.label}`)

      // 输出分支描述
      if (branch.description) {
        lines.push(`${indent}- ${branch.description}`)
      }

      // 如果是处理节点有内容，直接输出；否则引用节点文件
      if (branch.nodeContent && branch.nodeContent.content) {
        lines.push(`${indent}- 执行 \`${branch.nodeContent.content}\` 任务`)
      } else if (branch.nodeRef) {
        // 新格式：直接输出执行引用，不再带阶段号
        lines.push(`${indent}- 执行 \`${branch.nodeRef}\` 完成该阶段的任务`)
      } else if (branch.isEnd) {
        // 分支直接连接到结束节点，使用实际的 Step 编号
        lines.push(`${indent}- 直接进入 \`Step${endStepCounter}\``)
      } else if (branch.isDecision && branch.subBranches) {
        // 嵌套判断节点：输出子分支
        lines.push(`${indent}- 进入子判断：`)
        lines.push('')
        branch.subBranches.forEach((subBranch: any) => {
          // 嵌套分支也使用 ##### 作为标题
          lines.push(`${indent}##### ${subBranch.label}`)
          // 子分支也支持节点内容和结束节点
          if (subBranch.nodeContent && subBranch.nodeContent.content) {
            lines.push(`${indent}- 执行 \`${subBranch.nodeContent.content}\` 任务`)
          } else if (subBranch.nodeRef) {
            lines.push(`${indent}- 执行 \`${subBranch.nodeRef}\` 完成该阶段的任务`)
          } else if (subBranch.isEnd) {
            lines.push(`${indent}- 直接进入 \`Step${endStepCounter}\``)
          }
          lines.push('')
        })
        return // 已经添加了空行，跳过下面的空行
      }

      lines.push('')
    })
  }

  // 构建阶段列表
  const stages = buildWorkflowStages(nodes, edges, workflow.name)
  let stepCounter = 0 // 用于跟踪实际的 Step 编号

  stages.forEach((stage) => {
    stepCounter++

    // 使用新的 Step 格式
    // 判断节点的名称需要特殊处理
    let stageName = stage.name
    if (stage.condition) {
      // 判断节点
      stageName = '分支节点'
    } else if (stage.name === '开始') {
      stageName = '开始节点'
    } else if (stage.name === '结束') {
      stageName = '结束节点'
    }

    lines.push(`### Step${stepCounter}:${stageName}`)

    // 分支节点：判断内容和分支条件在同一个 Step 内
    if (stage.condition) {
      lines.push(`#### 判断内容：`)
      lines.push(`- ${stage.condition}`)
      lines.push('')
      lines.push(`#### 分支条件:`)

      // 计算结束节点的 Step 编号
      // 简单计算：当前分支节点 + 1 = 结束节点（或其他后续节点）
      const endStepCounter = stepCounter + 1

      // 处理分支
      if (stage.branches && stage.branches.length > 0) {
        writeBranches(stage.branches, endStepCounter)
      }
      return // 跳过后面的处理，因为分支节点已经特殊处理了
    }

    if (stage.description) {
      lines.push(`- ${stage.description}`)
    }

    // 如果是处理节点有内容，直接输出；否则引用节点文件
    if (stage.nodeContent && stage.nodeContent.content) {
      // 处理节点：直接输出节点内容
      lines.push(`- 执行 \`${stage.nodeContent.content}\` 任务`)
    } else if (stage.nodeRef) {
      // 引用节点定义文件（新格式）
      lines.push(`- 执行 \`${stage.nodeRef}\` 完成该阶段的任务`)
    }

    // 处理分支（非判断节点的情况，理论上不应该有）
    if (stage.branches && stage.branches.length > 0) {
      lines.push('')
      writeBranches(stage.branches, stepCounter + 1)
    } else {
      lines.push('')
    }
  })

  // 强制同时必须要做的事
  if (workflow.requiredActions && workflow.requiredActions.length > 0) {
    lines.push('## 强制同时必须要做的事')
    workflow.requiredActions.forEach((action: string) => {
      lines.push(`- ${action}`)
    })
    lines.push('')
  }

  // 禁止同时严禁不能做的事
  if (workflow.forbiddenActions && workflow.forbiddenActions.length > 0) {
    lines.push('## 禁止同时严禁不能做的事')
    workflow.forbiddenActions.forEach((action: string) => {
      lines.push(`- ${action}`)
    })
    lines.push('')
  }

  // 自定义字段（如验收标准等）
  if (workflow.customFields && workflow.customFields.length > 0) {
    workflow.customFields.forEach((field: any) => {
      lines.push(`## ${field.name}`)
      lines.push(field.value)
      lines.push('')
    })
  }

  return lines.join('\n')
}

/**
 * 构建工作流阶段列表
 */
const buildWorkflowStages = (nodes: any[], edges: any[], workflowName: string): any[] => {
  const nodeMap = new Map<string, any>()
  const outgoingEdges = new Map<string, any[]>()
  const incomingEdges = new Map<string, any[]>()

  // 初始化
  let startNode: any = null

  // 构建节点映射
  nodes.forEach(node => {
    nodeMap.set(node.id, node)
    outgoingEdges.set(node.id, [])
    incomingEdges.set(node.id, [])
    if (node.type === 'start') startNode = node
  })

  // 构建边映射
  edges.forEach(edge => {
    const outList = outgoingEdges.get(edge.source) || []
    outList.push(edge)
    outgoingEdges.set(edge.source, outList)

    const inList = incomingEdges.get(edge.target) || []
    inList.push(edge)
    incomingEdges.set(edge.target, inList)
  })

  if (!startNode) {
    return []
  }

  // 计算每个节点的阶段号
  const nodeOrders = new Map<string, number>()
  const visited = new Set<string>()

  // BFS 计算阶段号（排除结束节点，单独处理）
  const calcOrder = (nodeId: string, order: number) => {
    const node = nodeMap.get(nodeId)
    if (!node) return

    // 结束节点单独处理，不在这里计算
    if (node.type === 'end') return

    if (visited.has(nodeId)) {
      // 汇聚点：取最大值
      const existing = nodeOrders.get(nodeId) || 0
      nodeOrders.set(nodeId, Math.max(existing, order))
      return
    }

    visited.add(nodeId)
    nodeOrders.set(nodeId, order)

    const outEdges = outgoingEdges.get(nodeId) || []

    if (node.type === 'decision') {
      // 判断节点：分支目标节点阶段号相同
      outEdges.forEach(edge => {
        calcOrder(edge.target, order + 1)
      })
    } else {
      // 其他节点：后继节点阶段号 +1
      outEdges.forEach(edge => {
        calcOrder(edge.target, order + 1)
      })
    }
  }

  calcOrder(startNode.id, 1)

  // 单独计算结束节点的阶段号：作为最终汇聚点，阶段号比所有前驱节点都大
  nodeMap.forEach((node, nodeId) => {
    if (node.type === 'end') {
      const inEdges = incomingEdges.get(nodeId) || []
      let maxPredOrder = 0
      inEdges.forEach(edge => {
        const predOrder = nodeOrders.get(edge.source) || 0
        maxPredOrder = Math.max(maxPredOrder, predOrder)
      })
      // 结束节点的阶段号 = 最大前驱阶段号 + 1
      // 如果没有前驱（异常情况），使用默认值
      nodeOrders.set(nodeId, maxPredOrder > 0 ? maxPredOrder + 1 : 1)
    }
  })

  // 递归构建分支信息
  const buildBranchInfo = (targetNode: any, parentOrder: number): any => {
    const targetOrder = nodeOrders.get(targetNode.id) || (parentOrder + 1)
    const branch: any = {
      label: '',
      priority: 1,
      stageOrder: targetOrder,
    }

    if (targetNode.type === 'business') {
      // 业务节点：始终引用节点文件路径（使用相对路径）
      branch.nodeRef = `nodes/${targetNode.data?.nodeDefName || targetNode.data?.label}.md`
      branch.nodeName = targetNode.data?.nodeDefName || targetNode.data?.label
    } else if (targetNode.type === 'local') {
      // 局部节点：引用工作流nodes目录下的文件（使用相对路径）
      const localNodeName = targetNode.data?.localNodeName || targetNode.data?.label
      branch.nodeRef = `workflows/${workflowName}/nodes/${localNodeName}.md`
      branch.nodeName = localNodeName
    } else if (targetNode.type === 'process') {
      // 处理节点：直接存储节点内容（不引用节点文件）
      branch.nodeContent = {
        content: targetNode.data?.content || '',
      }
    } else if (targetNode.type === 'decision') {
      // 嵌套判断节点：递归构建子分支
      const subBranches = buildDecisionBranches(targetNode.id, nodeOrders, outgoingEdges, nodeMap)
      branch.subBranches = subBranches
      branch.isDecision = true
    } else if (targetNode.type === 'end') {
      branch.isEnd = true
      // 结束节点作为分支目标时，使用结束节点的实际阶段号
      // 这样输出"直接进入第X阶段"，X是结束节点的阶段号
      branch.stageOrder = targetOrder
    }

    return branch
  }

  // 构建判断节点的分支列表
  const buildDecisionBranches = (
    decisionId: string,
    orders: Map<string, number>,
    outEdges: Map<string, any[]>,
    nodes: Map<string, any>
  ): any[] => {
    const branches: any[] = []
    const edges = outEdges.get(decisionId) || []
    const decisionNode = nodes.get(decisionId)
    const branchesConfig = decisionNode?.data?.branches || []

    edges.forEach((edge, index) => {
      const targetNode = nodes.get(edge.target)
      if (targetNode) {
        const branch = buildBranchInfo(targetNode, orders.get(decisionId) || 1)

        // 直接使用判断节点的 branches 配置，按顺序对应
        if (branchesConfig.length > 0 && index < branchesConfig.length) {
          const matchedBranch = branchesConfig[index]
          branch.label = matchedBranch.name
          branch.description = matchedBranch.description || ''
        } else {
          // 兜底：使用默认值
          branch.label = `分支${index + 1}`
        }

        branch.priority = index + 1
        branches.push(branch)
      }
    })

    return branches
  }

  // 生成阶段列表（排除分支目标节点）
  const stages: any[] = []
  const stageGenerated = new Set<string>()

  const generateStage = (nodeId: string) => {
    if (stageGenerated.has(nodeId)) return
    stageGenerated.add(nodeId)

    const node = nodeMap.get(nodeId)
    if (!node) return

    // 检查是否是分支目标节点
    const inEdges = incomingEdges.get(nodeId) || []
    const isBranchTarget = inEdges.some(edge => {
      const sourceNode = nodeMap.get(edge.source)
      return sourceNode?.type === 'decision'
    })

    // 结束节点作为最终汇聚点，始终单独输出为阶段
    const isEndNode = node.type === 'end'

    // 分支目标节点不单独生成阶段（已在其父判断节点的分支中描述）
    // 但结束节点例外，需要单独输出
    // 但需要继续处理其后继节点
    if (isBranchTarget && !isEndNode) {
      // 对于判断节点作为分支目标的情况，需要记录其分支信息
      // 但不单独输出阶段
      const outEdges = outgoingEdges.get(nodeId) || []
      outEdges.forEach(edge => {
        generateStage(edge.target)
      })
      return
    }

    const order = nodeOrders.get(nodeId) || 1

    const stage: any = {
      order,
      name: node.data?.label || '未命名阶段',
    }

    if (node.type === 'start') {
      stage.description = '工作流开始执行'
    } else if (node.type === 'end') {
      stage.description = '工作流执行完毕'
    } else if (node.type === 'decision') {
      stage.branches = buildDecisionBranches(nodeId, nodeOrders, outgoingEdges, nodeMap)
      // 存储判断节点的条件
      stage.condition = node.data?.condition
    } else if (node.type === 'business') {
      // 业务节点：始终引用节点文件路径（使用相对路径）
      stage.nodeRef = `nodes/${node.data?.nodeDefName || node.data?.label}.md`
      stage.nodeName = node.data?.nodeDefName || node.data?.label
    } else if (node.type === 'local') {
      // 局部节点：引用工作流nodes目录下的文件（使用相对路径）
      const localNodeName = node.data?.localNodeName || node.data?.label
      stage.nodeRef = `workflows/${workflowName}/nodes/${localNodeName}.md`
      stage.nodeName = localNodeName
    } else if (node.type === 'process') {
      // 处理节点：直接存储节点内容（不引用节点文件）
      stage.nodeContent = {
        content: node.data?.content || '',
      }
    }

    stages.push(stage)

    // 继续处理后继节点（所有节点类型都要处理，包括判断节点）
    // 对于判断节点，分支目标节点会在 generateStage 中被跳过生成阶段
    // 但其后继节点仍会被递归处理
    const outEdges = outgoingEdges.get(nodeId) || []
    outEdges.forEach(edge => {
      generateStage(edge.target)
    })
  }

  generateStage(startNode.id)

  // 按order排序
  stages.sort((a, b) => a.order - b.order)

  return stages
}

/**
 * 解析工作流 Markdown 内容
 */
export const parseWorkflowMd = (content: string, fileName?: string): any => {
  const { metadata, body } = parseFrontmatter(content)
  const sections = parseWorkflowSections(body)

  const name = metadata.name || (fileName ? fileName.replace('.md', '') : `workflow-${Date.now()}`)

  // 解析 flowData 字段（优先使用）
  let flowData: { nodes: any[]; edges: any[] } | null = null
  if (metadata.flowData) {
    try {
      // flowData 可能是用单引号包裹的 JSON 字符串
      let flowDataStr = metadata.flowData
      if (flowDataStr.startsWith("'") && flowDataStr.endsWith("'")) {
        flowDataStr = flowDataStr.slice(1, -1)
      }
      flowData = JSON.parse(flowDataStr)
    } catch (e) {
      console.warn('解析 flowData 失败，将使用正文构建:', e)
    }
  }

  return {
    id: metadata.id || name, // 使用 name 作为 id，保证唯一性
    name,
    description: metadata.description || '',
    ...sections,
    // 如果有 flowData，则添加到返回结果中
    flowData,
  }
}

/**
 * 解析工作流 Markdown 各个部分
 */
const parseWorkflowSections = (body: string): Record<string, any> => {
  const lines = body.split('\n')
  const result: Record<string, any> = {
    inputs: [],
    outputs: [],
    stages: [],
    requiredActions: [],
    forbiddenActions: [],
    customFields: [],
  }

  let currentSection = ''
  let currentStage: any = null
  let currentBranch: any = null
  let isConditionBranchNode = false // 标记是否在条件分支节点中

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    // 识别章节标题
    if (line.startsWith('## ')) {
      currentSection = line.slice(3).trim()
      continue
    }

    // 识别阶段标题 - 新格式（### StepX:xxx）
    const newStageMatch = line.match(/^### Step(\d+):(.+)$/)
    if (newStageMatch) {
      // 保存上一个阶段
      if (currentStage) {
        result.stages.push(currentStage)
      }
      const stageName = newStageMatch[2].trim()
      // 判断是否是条件分支节点
      isConditionBranchNode = stageName === '条件分支节点'
      currentStage = {
        order: parseInt(newStageMatch[1], 10),
        name: stageName,
        branches: [],
        isConditionBranchNode,
      }
      currentBranch = null
      continue
    }

    // 识别阶段标题 - 旧格式（### 第X阶段：xxx）向后兼容
    const oldStageMatch = line.match(/^### 第([一二三四五六七八九十\d]+)阶段：(.+)$/)
    if (oldStageMatch) {
      // 保存上一个阶段
      if (currentStage) {
        result.stages.push(currentStage)
      }
      isConditionBranchNode = false
      currentStage = {
        order: chineseToNumber(oldStageMatch[1]),
        name: oldStageMatch[2].trim(),
        branches: [],
      }
      currentBranch = null
      continue
    }

    // 识别分支标题 - 新格式（#### ConditionX：xxx 或 #### Other：其他）
    const newBranchMatch = line.match(/^#### (Condition\d+|Other)：(.+)$/)
    if (newBranchMatch && currentStage) {
      const prefix = newBranchMatch[1]
      const label = newBranchMatch[2].trim()
      let priority = 1
      if (prefix === 'Other') {
        // Other 分支通常是最后一个
        priority = (currentStage.branches?.length || 0) + 1
      } else {
        const numMatch = prefix.match(/Condition(\d+)/)
        if (numMatch) {
          priority = parseInt(numMatch[1], 10)
        }
      }
      currentBranch = {
        label,
        priority,
      }
      if (!currentStage.branches) {
        currentStage.branches = []
      }
      currentStage.branches.push(currentBranch)
      continue
    }

    // 识别分支标题 - 旧格式（#### 情况X：xxx）向后兼容
    const oldBranchMatch = line.match(/^#### 情况([一二三四五六七八九十\d]+)：(.+)$/)
    if (oldBranchMatch && currentStage) {
      currentBranch = {
        label: oldBranchMatch[2].trim(),
        priority: chineseToNumber(oldBranchMatch[1]),
      }
      if (!currentStage.branches) {
        currentStage.branches = []
      }
      currentStage.branches.push(currentBranch)
      continue
    }

    // 解析内容
    if (line.startsWith('- ')) {
      const content = line.slice(2).trim()

      // 提取节点引用
      const nodeRefMatch = content.match(/`([^`]+)`/)
      const nodeRef = nodeRefMatch ? nodeRefMatch[1] : null

      switch (currentSection) {
        case '描述':
          result.description = content
          break
        case '输入物料':
          result.inputs.push(content)
          break
        case '输出产物':
          result.outputs.push(content)
          break
        case '流程':
          if (currentBranch) {
            if (nodeRef) {
              currentBranch.nodeRef = nodeRef
            }
          } else if (currentStage) {
            if (nodeRef) {
              currentStage.nodeRef = nodeRef
            } else if (!currentStage.description) {
              currentStage.description = content
            }
          }
          break
        case '强制同时必须要做的事':
          result.requiredActions.push(content)
          break
        case '禁止同时严禁不能做的事':
          result.forbiddenActions.push(content)
          break
        default:
          // 自定义字段
          if (currentSection && !result[currentSection]) {
            result.customFields.push({
              name: currentSection,
              value: content,
            })
          }
      }
    }
  }

  // 保存最后一个阶段
  if (currentStage) {
    result.stages.push(currentStage)
  }

  return result
}

/**
 * 从工作流数据构建 React Flow 节点和边
 */
export const buildNodesAndEdgesFromWorkflow = (workflow: any): { nodes: any[]; edges: any[] } => {
  const nodes: any[] = []
  const edges: any[] = []

  let yOffset = 100
  const xSpacing = 280
  const ySpacing = 150

  // 创建开始节点
  nodes.push({
    id: 'start-1',
    type: 'start',
    position: { x: 0, y: yOffset },
    data: { label: '开始' },
  })

  let prevNodeId = 'start-1'

  workflow.stages?.forEach((stage: any, index: number) => {
    const x = (index + 1) * xSpacing

    if (stage.branches && stage.branches.length > 0) {
      // 创建判断节点
      const decisionId = `decision-${index + 1}`
      nodes.push({
        id: decisionId,
        type: 'decision',
        position: { x, y: yOffset },
        data: {
          label: stage.name,
          routeConfig: {
            variableName: 'result',
            variableType: 'boolean',
            rules: stage.branches.map((branch: any, idx: number) => ({
              id: `rule-${Date.now()}-${idx}`,
              label: branch.label,
              condition: branch.label === '是' ? 'true' : 'false',
              conditionType: 'boolean',
              priority: idx + 1,
              color: branch.label === '是' ? '#34C759' : '#FF3B30',
            })),
          },
        },
      })

      // 连接到上一个节点
      edges.push({
        id: `e-${prevNodeId}-${decisionId}`,
        source: prevNodeId,
        target: decisionId,
        type: 'default',
      })

      // 创建分支节点
      stage.branches.forEach((branch: any, branchIdx: number) => {
        if (branch.nodeRef) {
          const nodeName = branch.nodeRef.split('/').pop()?.replace('.md', '') || ''
          const businessId = `business-${index + 1}-${branchIdx + 1}`
          const branchY = yOffset + (branchIdx - (stage.branches!.length - 1) / 2) * ySpacing

          nodes.push({
            id: businessId,
            type: 'business',
            position: { x: x + xSpacing, y: branchY },
            data: {
              label: nodeName,
              nodeDefName: nodeName,
            },
          })

          edges.push({
            id: `e-${decisionId}-${businessId}`,
            source: decisionId,
            target: businessId,
            label: branch.label,
            type: 'default',
          })
        }
      })

      prevNodeId = decisionId
    } else if (stage.nodeRef) {
      // 创建业务节点
      const nodeName = stage.nodeRef.split('/').pop()?.replace('.md', '') || ''
      const businessId = `business-${index + 1}`

      nodes.push({
        id: businessId,
        type: 'business',
        position: { x, y: yOffset },
        data: {
          label: nodeName,
          nodeDefName: nodeName,
          task: stage.description,
        },
      })

      edges.push({
        id: `e-${prevNodeId}-${businessId}`,
        source: prevNodeId,
        target: businessId,
        type: 'default',
      })

      prevNodeId = businessId
    }
  })

  // 创建结束节点
  const lastX = ((workflow.stages?.length || 0) + 1) * xSpacing
  nodes.push({
    id: 'end-1',
    type: 'end',
    position: { x: lastX, y: yOffset },
    data: { label: '结束' },
  })

  // 连接最后一个业务节点到结束节点
  const businessNodes = nodes.filter(n => n.type === 'business')
  businessNodes.forEach(node => {
    const hasOutEdge = edges.some(e => e.source === node.id)
    if (!hasOutEdge) {
      edges.push({
        id: `e-${node.id}-end-1`,
        source: node.id,
        target: 'end-1',
        type: 'default',
      })
    }
  })

  // 如果没有业务节点，连接开始到结束
  if (businessNodes.length === 0) {
    edges.push({
      id: 'e-start-1-end-1',
      source: 'start-1',
      target: 'end-1',
      type: 'default',
    })
  }

  return { nodes, edges }
}

// ===== 工作流文件夹操作方法（新版文件夹结构）=====

/**
 * 生成工作流 flow.json 内容
 * 包含流程图数据 + 工作流元信息（id/name/description/inputs/outputs/customFields）
 *
 * 为什么写元信息：flow.json 是 CLI 编辑会话的基线，旧版只写 nodes/edges 时
 * CLI ensureDraft 拿不到 id，generateWorkflowMd 会现场 newWorkflowId()，导致 id 漂移（P2-13）。
 *
 * 优化：业务节点(business)只存储引用路径，不存储完整内容，加载时动态读取
 */
export const generateFlowJson = (workflow: any, nodes: any[], edges: any[]): string => {
  // 清理 edges 中可能存在的循环引用
  const cleanEdges = edges.map(edge => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle, // 保存分支节点的 Handle ID
    targetHandle: edge.targetHandle,
    type: edge.type,
    label: edge.label,
    data: edge.data,
    branchId: edge.branchId, // 保存分支 ID
    branchDescription: edge.branchDescription, // 保存分支描述
  }))

  // 清理 nodes 中可能存在的循环引用
  // 优化：业务节点只存储引用路径，不存储完整content
  const cleanNodes = nodes.map(node => {
    const cleanNode: any = {
      id: node.id,
      type: node.type,
      position: node.position,
      data: { ...node.data },
    }

    // 如果是业务节点(business)且有nodeDefName，只存储引用路径
    if (node.type === 'business' && node.data.nodeDefName && !node.data.isLocal) {
      // 删除content字段，改为引用路径
      delete cleanNode.data.content
      // 添加节点引用路径
      cleanNode.data.nodeRefPath = `nodes/${node.data.nodeDefName}.md`
    }

    return cleanNode
  })

  const flowData = {
    // 与 WORKFLOW.md frontmatter 同一份元信息（id 稳定：有就沿用，没有就现场生成并回写）
    id: ensureWorkflowId(workflow),
    name: workflow?.name || '',
    description: typeof workflow?.description === 'string' ? workflow.description : '',
    inputs: Array.isArray(workflow?.inputs) ? workflow.inputs : [],
    outputs: Array.isArray(workflow?.outputs) ? workflow.outputs : [],
    customFields: Array.isArray(workflow?.customFields) ? workflow.customFields : [],
    nodes: cleanNodes,
    edges: cleanEdges,
  }

  return JSON.stringify(flowData, null, 2)
}

/**
 * 本次保存要交给主进程的**全部**局部节点文件（一次保存 = 一条快照，含 nodes/*.md）。
 *
 * 为什么在工作流保存时一并交出：局部节点也是审核内容（P1-B）。
 * 「本次保存里删掉的局部节点」必须不在这个列表里——主进程据此把它们从快照里排除，
 * 通过审核时随 prune 一起从线上删除（期望行为：删节点 + 保存 + 通过 = 文件消失）。
 */
export const collectWorkflowLocalNodes = (nodes: any[]): { name: string; content: string }[] =>
  (nodes || [])
    .filter((node) => node?.type === 'local' && node?.data?.isLocal)
    .map((node) => ({
      name: String(node.data.localNodeName || node.data.label || '').trim(),
      content: generateLocalNodeMd(node),
    }))
    .filter((item) => item.name.length > 0)

/**
 * 保存工作流到文件夹结构
 */
export const saveWorkflowToFolder = async (workflow: any, nodes: any[], edges: any[]): Promise<AssetSaveOutcome> => {
  // 清理孤立的边
  const nodeIds = new Set(nodes.map(n => n.id))
  const validEdges = edges.filter(edge =>
    nodeIds.has(edge.source) && nodeIds.has(edge.target)
  )

  if (!isElectron()) {
    // 浏览器环境：使用 localStorage 模拟文件夹结构
    try {
      const mdContent = generateWorkflowMdContent(workflow, nodes, validEdges)
      const flowJsonContent = generateFlowJson(workflow, nodes, validEdges)

      localStorage.setItem(`workflow-folder-${workflow.name}-workflow-md`, mdContent)
      localStorage.setItem(`workflow-folder-${workflow.name}-flow-json`, flowJsonContent)
      localStorage.setItem(`workflow-folder-${workflow.name}-meta`, JSON.stringify({
        workflow,
        nodes,
        edges: validEdges,
        updatedAt: new Date().toISOString(),
      }))

      // 4. 保存局部节点
      const localNodes = nodes.filter(n => n.type === 'local' && n.data.isLocal)
      for (const localNode of localNodes) {
        await saveLocalNodeToWorkflow(workflow.name, localNode)
      }

      return { success: true }
    } catch (error) {
      console.error('保存工作流文件夹到 localStorage 失败:', error)
      return { success: false, error: String(error) }
    }
  }

  // Electron 环境：保存到文件夹结构
  try {
    // 实时读取资产来源并刷新缓存（不依赖缓存），保证局部节点引用路径与主进程实际目录一致
    await loadAssetRootFromProject()
    const mdContent = generateWorkflowMdContent(workflow, nodes, validEdges)
    const flowJsonContent = generateFlowJson(workflow, nodes, validEdges)

    // 一次保存 = 一次写入入口调用：WORKFLOW.md + meta-data/flow.json + 局部节点 nodes/*.md
    // 进同一条待审快照（P1-B）。历史实现里局部节点在入队之后才单独直写线上，
    // 后果是审核通过时把它们当「草稿里删掉的文件」回退/删除。
    const result = await window.electronAPI!.saveWorkflowAsset(workflow.name, {
      md: mdContent,
      flowJson: flowJsonContent,
      localNodes: collectWorkflowLocalNodes(nodes),
    })
    if (!result.success) {
      console.error('保存工作流资产失败:', result.error)
      return { success: false, error: result.error }
    }

    return {
      success: true,
      queued: !!result.queued,
      timestamp: result.timestamp,
      // 无内容变更（剥离审核字段后与线上一致）：没入队，调用方要提示「与线上无差异，未入队」
      unchanged: !!result.unchanged,
      skippedBinaryFiles: result.skippedBinaryFiles,
      referenceUnresolved: result.referenceUnresolved,
      referenceIgnored: result.referenceIgnored,
      referenceWarnings: result.referenceWarnings,
    }
  } catch (error) {
    console.error('保存工作流文件夹失败:', error)
    return { success: false, error: String(error) }
  }
}

/**
 * 从文件夹结构加载工作流
 */
export const loadWorkflowFromFolder = async (name: string): Promise<any | null> => {
  if (!isElectron()) {
    // 浏览器环境：从 localStorage 加载
    try {
      const metaData = localStorage.getItem(`workflow-folder-${name}-meta`)
      if (!metaData) return null

      const data = JSON.parse(metaData)
      return {
        id: data.workflow.id || data.workflow.name,
        name: data.workflow.name,
        description: data.workflow.description,
        nodes: data.nodes || [],
        edges: data.edges || [],
        createdAt: data.workflow.createdAt,
        updatedAt: data.updatedAt,
        nodeCount: data.nodes?.length || 0,
        hasMetadata: true,
      }
    } catch (error) {
      console.error('从 localStorage 加载工作流失败:', error)
      return null
    }
  }

  // Electron 环境：从文件夹加载
  try {
    // 1. 加载 WORKFLOW.md
    const mdResult = await withAssetReadSlot(() => window.electronAPI!.loadWorkflowMd(name))
    if (!mdResult.success || !mdResult.content) {
      console.error('加载 WORKFLOW.md 失败:', mdResult.error)
      return null
    }

    // 2. 加载 flow.json
    const flowResult = await withAssetReadSlot(() => window.electronAPI!.loadWorkflowFlowJson(name))
    let nodes: any[] = []
    let edges: any[] = []

    if (flowResult.success && flowResult.content) {
      try {
        const flowData = JSON.parse(flowResult.content)
        nodes = flowData.nodes || []
        edges = flowData.edges || []

        // 优化：动态加载业务节点的内容
        for (const node of nodes) {
          // 如果是业务节点(business)且有引用路径,动态加载节点内容
          if (node.type === 'business' && node.data.nodeRefPath && !node.data.isLocal) {
            try {
              // 从引用路径中提取节点名称
              const nodeName = node.data.nodeDefName || node.data.nodeRefPath.split('/').pop()?.replace('.md', '')

              if (nodeName) {
                const nodeFileResult = await withAssetReadSlot(() => window.electronAPI!.loadNodeFile(nodeName))

                if (nodeFileResult.success && nodeFileResult.content) {
                  // 解析节点文件内容
                  const nodeDef = parseNodeMarkdown(nodeFileResult.content, `${nodeName}.md`)

                  // 更新节点的content字段
                  node.data.content = nodeDef.content
                }
              }
            } catch (loadError) {
              console.warn(`加载节点内容失败: ${node.data.nodeRefPath}`, loadError)
              // 失败时使用空内容,保持节点可用
              node.data.content = ''
            }
          }
        }
      } catch (parseError) {
        console.error('解析 flow.json 失败:', parseError)
      }
    }

    // 3. 解析 WORKFLOW.md 的 frontmatter
    const frontmatterRegex = /^---\n([\s\S]*?)\n---/
    const match = mdResult.content.match(frontmatterRegex)
    // 旧文件没有 id: 时退化为工作流名（不现场生成，否则每次加载 id 都变）
    let workflowId = name
    let workflowName = name
    let workflowDescription = ''

    if (match) {
      const frontmatterText = match[1]
      const lines = frontmatterText.split('\n')
      lines.forEach(line => {
        if (line.startsWith('id:')) {
          workflowId = line.substring(3).trim()
        } else if (line.startsWith('name:')) {
          workflowName = line.substring(5).trim()
        } else if (line.startsWith('description:')) {
          workflowDescription = line.substring(12).trim()
        }
      })
    }

    return {
      id: workflowId,
      name: workflowName,
      description: workflowDescription,
      nodes,
      edges,
      createdAt: mdResult.mtime || new Date().toISOString(),
      updatedAt: mdResult.mtime || new Date().toISOString(),
      nodeCount: nodes.length,
      hasMetadata: true,
    }
  } catch (error) {
    console.error('从文件夹加载工作流失败:', error)
    return null
  }
}

/**
 * 旧单文件工作流（.ocean/workflows/<name>.md）名称列表：列表页据此显示可关闭的迁移提示（P2-24）
 * 网页端不读盘，直接返回空数组。
 */
export const loadLegacyWorkflows = async (): Promise<string[]> => {
  if (!isElectron()) return []
  try {
    const result = await window.electronAPI!.loadLegacyWorkflows()
    return result.success && result.files ? result.files : []
  } catch (error) {
    console.error('检测旧单文件工作流失败:', error)
    return []
  }
}

/**
 * 加载所有工作流文件夹列表
 */
export const loadAllWorkflowFolders = async (): Promise<any[]> => {
  if (!isElectron()) {
    // 浏览器环境：从 localStorage 加载
    try {
      const workflows: any[] = []
      const keys = Object.keys(localStorage).filter(key => key.startsWith('workflow-folder-') && key.endsWith('-meta'))

      for (const key of keys) {
        const metaData = localStorage.getItem(key)
        if (metaData) {
          const data = JSON.parse(metaData)
          workflows.push({
            id: data.workflow.id || data.workflow.name,
            name: data.workflow.name,
            description: data.workflow.description,
            nodes: data.nodes || [],
            edges: data.edges || [],
            createdAt: data.workflow.createdAt,
            updatedAt: data.updatedAt,
            nodeCount: data.nodes?.length || 0,
            hasMetadata: true,
          })
        }
      }

      return workflows
    } catch (error) {
      console.error('从 localStorage 加载工作流列表失败:', error)
      return []
    }
  }

  // Electron 环境：从文件夹列表加载
  try {
    const result = await window.electronAPI!.loadAllWorkflowFolders()
    if (!result.success || !result.folders) {
      return []
    }

    const loaded = await mapAssetFiles(result.folders, (folderName: string) => loadWorkflowFromFolder(folderName))
    return loaded.filter((workflow): workflow is any => !!workflow)
  } catch (error) {
    console.error('加载工作流文件夹列表失败:', error)
    return []
  }
}

/**
 * 删除工作流文件夹
 */
export const deleteWorkflowFolder = async (name: string): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：从 localStorage 删除
    try {
      localStorage.removeItem(`workflow-folder-${name}-workflow-md`)
      localStorage.removeItem(`workflow-folder-${name}-flow-json`)
      localStorage.removeItem(`workflow-folder-${name}-meta`)
      return true
    } catch (error) {
      console.error('从 localStorage 删除工作流失败:', error)
      return false
    }
  }

  // Electron 环境：删除文件夹
  try {
    const result = await window.electronAPI!.deleteWorkflowFolder(name)
    return result.success
  } catch (error) {
    console.error('删除工作流文件夹失败:', error)
    return false
  }
}

/**
 * 重命名工作流文件夹
 */
export const renameWorkflowFolder = async (oldName: string, newName: string): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：从 localStorage 重命名
    try {
      const metaData = localStorage.getItem(`workflow-folder-${oldName}-meta`)
      const mdData = localStorage.getItem(`workflow-folder-${oldName}-workflow-md`)
      const flowData = localStorage.getItem(`workflow-folder-${oldName}-flow-json`)

      if (metaData) {
        const data = JSON.parse(metaData)
        data.workflow.name = newName
        localStorage.setItem(`workflow-folder-${newName}-meta`, JSON.stringify(data))
        localStorage.removeItem(`workflow-folder-${oldName}-meta`)
      }

      if (mdData) {
        localStorage.setItem(`workflow-folder-${newName}-workflow-md`, mdData)
        localStorage.removeItem(`workflow-folder-${oldName}-workflow-md`)
      }

      if (flowData) {
        localStorage.setItem(`workflow-folder-${newName}-flow-json`, flowData)
        localStorage.removeItem(`workflow-folder-${oldName}-flow-json`)
      }

      return true
    } catch (error) {
      console.error('从 localStorage 重命名工作流失败:', error)
      return false
    }
  }

  // Electron 环境：重命名文件夹
  try {
    const result = await window.electronAPI!.renameWorkflowFolder(oldName, newName)
    return result.success
  } catch (error) {
    console.error('重命名工作流文件夹失败:', error)
    return false
  }
}

// 加载工作流文件列表
// ===== 节点文件存储方法（Markdown 格式）=====
const NODE_FILES_KEY = 'flow-editor-node-files'

/**
 * 生成节点 Markdown 内容（简化格式：name, type, description + 内容）
 */
const generateNodeMarkdown = (node: any): string => {
  const metadata: Record<string, any> = {
    name: node.name,
    type: node.type || 'business',
  }
  if (node.description) {
    metadata.description = node.description
  }

  return generateMarkdownWithFrontmatter(metadata, node.content || '')
}

/**
 * 解析节点 Markdown 内容（简化格式）
 */
const parseNodeMarkdown = (content: string, fileName?: string): any => {
  const { metadata, body } = parseFrontmatter(content)
  const name = metadata.name || (fileName ? fileName.replace('.md', '') : `node-${Date.now()}`)

  return {
    id: metadata.id || `node-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    type: metadata.type || 'business',
    description: metadata.description || '',
    content: body,
  }
}

// 保存节点文件列表（每个节点保存为独立的 Markdown 文件）
export const saveNodeFilesToLocal = async (nodes: any[]): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage 存储
    try {
      localStorage.setItem(NODE_FILES_KEY, JSON.stringify(nodes))
      return true
    } catch (error) {
      console.error('保存节点文件到 localStorage 失败:', error)
      return false
    }
  }

  // Electron 环境：保存为 Markdown 文件
  try {
    // 获取现有文件列表，用于删除不再需要的文件
    const existingResult = await window.electronAPI!.loadAllNodeFiles()
    const existingFiles = existingResult.success ? existingResult.files || [] : []
    const currentNames = nodes.map(n => n.name)

    // 删除不再需要的文件
    for (const fileName of existingFiles) {
      const nodeName = fileName.replace('.md$', '')
      if (!currentNames.includes(nodeName)) {
        await window.electronAPI!.deleteNodeFile(nodeName)
      }
    }

    // 保存每个节点的 Markdown 文件（排除系统节点）
    let allSuccess = true
    for (const node of nodes) {
      // 排除系统节点
      if (node.type === 'start' || node.type === 'end' || node.type === 'decision') {
        continue
      }

      const mdContent = generateNodeMarkdown(node)
      const saveResult = await window.electronAPI!.saveNodeFile(node.name, mdContent)
      if (!saveResult.success) {
        console.error(`保存节点文件 ${node.name} 失败:`, saveResult.error)
        allSuccess = false
      }
    }

    return allSuccess
  } catch (error) {
    console.error('保存节点文件失败:', error)
    return false
  }
}

// 加载节点文件列表
export const loadNodeFilesFromLocal = async (): Promise<any[]> => {
  if (!isElectron()) {
    // 浏览器环境
    try {
      const data = localStorage.getItem(NODE_FILES_KEY)
      if (!data) return []
      return JSON.parse(data)
    } catch (error) {
      console.error('从 localStorage 加载节点文件失败:', error)
      return []
    }
  }

  // Electron环境：从 nodes 目录的 Markdown 文件加载
  try {
    const result = await window.electronAPI!.loadAllNodeFiles()

    if (result.success && result.files) {
      const loaded = await mapAssetFiles(result.files, async (fileName: string): Promise<any | null> => {
        const nodeName = fileName.replace(/\.md$/, '')
        const contentResult = await withAssetReadSlot(() => window.electronAPI!.loadNodeFile(nodeName))
        if (contentResult.success && contentResult.content) {
          const node = parseNodeMarkdown(contentResult.content, fileName)
          return {
            ...node,
            createdAt: contentResult.mtime || new Date().toISOString(),
            updatedAt: contentResult.mtime || new Date().toISOString(),
          }
        }
        return null
      })

      return loaded.filter((node): node is any => node !== null)
    }
    return []
  } catch (error) {
    console.error('加载节点文件失败:', error)
    return []
  }
}

// 保存单个节点文件
export const saveSingleNodeFileToLocal = async (node: any): Promise<AssetSaveOutcome> => {
  if (!isElectron()) {
    return { success: true }
  }

  try {
    const mdContent = generateNodeMarkdown(node)
    const result = await window.electronAPI!.saveNodeFile(node.name, mdContent)
    return {
      success: result.success,
      queued: result.queued,
      timestamp: result.timestamp,
      // 无内容变更（剥离审核字段后与线上一致）：没入队，调用方要提示「与线上无差异，未入队」
      unchanged: !!result.unchanged,
      skippedBinaryFiles: result.skippedBinaryFiles,
      referenceUnresolved: result.referenceUnresolved,
      referenceIgnored: result.referenceIgnored,
      referenceWarnings: result.referenceWarnings,
      error: result.error,
    }
  } catch (error) {
    console.error('保存单个节点文件失败:', error)
    return { success: false, error: String(error) }
  }
}

// 删除单个节点文件
export const deleteNodeFileFromLocal = async (name: string): Promise<boolean> => {
  if (!isElectron()) {
    return true
  }

  try {
    const result = await window.electronAPI!.deleteNodeFile(name)
    return result.success
  } catch (error) {
    console.error('删除节点文件失败:', error)
    return false
  }
}

// ===== 资源文件存储方法 =====
const RESOURCE_FILES_KEY = 'flow-editor-resource-files'

// 解析 Markdown 文件的 frontmatter
const parseFrontmatter = (content: string): { metadata: Record<string, any>; body: string } => {
  // 兼容不同换行符
  const normalizedContent = content.replace(/\r\n/g, '\n')
  const frontmatterRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/
  const match = normalizedContent.match(frontmatterRegex)

  if (match) {
    const frontmatterLines = match[1].split('\n')
    const metadata: Record<string, any> = {}

    for (const line of frontmatterLines) {
      const colonIndex = line.indexOf(':')
      if (colonIndex > 0) {
        const key = line.slice(0, colonIndex).trim()
        const value = line.slice(colonIndex + 1).trim()
        metadata[key] = value
      }
    }

    return { metadata, body: match[2] }
  }

  return { metadata: {}, body: content }
}

// 生成带 frontmatter 的 Markdown 内容
const generateMarkdownWithFrontmatter = (
  metadata: Record<string, any>,
  content: string
): string => {
  const frontmatterLines = Object.entries(metadata)
    .filter(([_, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}: ${value}`)

  if (frontmatterLines.length === 0) {
    return content
  }

  return `---\n${frontmatterLines.join('\n')}\n---\n${content}`
}

// 保存资源文件列表（每个资源保存为独立的 Markdown 文件）
export const saveResourceFilesToLocal = async (resources: any[]): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage 存储
    try {
      localStorage.setItem(RESOURCE_FILES_KEY, JSON.stringify(resources))
      return true
    } catch (error) {
      console.error('保存资源文件到 localStorage 失败:', error)
      return false
    }
  }

  // Electron 环境：保存为 Markdown 文件
  try {
    // 获取现有文件列表，用于删除不再需要的文件
    const existingResult = await window.electronAPI!.loadAllResourceFiles()
    const existingFiles = existingResult.success ? existingResult.files || [] : []
    const currentNames = resources.map(r => r.name)

    // 删除不再需要的文件
    for (const fileName of existingFiles) {
      // fileName 格式为 "rule.md"，去掉后缀后比较
      const resourceName = fileName.replace(/\.md$/, '')
      if (!currentNames.includes(resourceName)) {
        await window.electronAPI!.deleteResourceFile(resourceName)
      }
    }

    // 保存每个资源的 Markdown 文件
    let allSuccess = true
    for (const resource of resources) {
      const metadata = {
        id: resource.id,
        type: resource.type,
        description: resource.description,
      }
      const mdContent = generateMarkdownWithFrontmatter(metadata, resource.content || '')

      const saveResult = await window.electronAPI!.saveResourceFile(
        resource.name,
        mdContent
      )
      if (!saveResult.success) {
        console.error(`保存资源文件 ${resource.name} 失败:`, saveResult.error)
        allSuccess = false
      }
    }

    return allSuccess
  } catch (error) {
    console.error('保存资源文件失败:', error)
    return false
  }
}

// 加载资源文件列表
export const loadResourceFilesFromLocal = async (): Promise<any[]> => {
  if (!isElectron()) {
    // 浏览器环境
    try {
      const data = localStorage.getItem(RESOURCE_FILES_KEY)
      if (!data) return []
      return JSON.parse(data)
    } catch (error) {
      console.error('从 localStorage 加载资源文件失败:', error)
      return []
    }
  }

  // Electron环境：从 Markdown 文件加载
  try {
    const result = await window.electronAPI!.loadAllResourceFiles()

    if (result.success && result.files) {
      const loaded = await mapAssetFiles(result.files, async (fileName: string): Promise<any | null> => {
        // fileName 格式为 "rule.md"，需要去掉 .md 后缀作为资源名称
        const resourceName = fileName.replace(/\.md$/, '')
        const contentResult = await withAssetReadSlot(() => window.electronAPI!.loadResourceFile(resourceName))
        if (contentResult.success && contentResult.content) {
          const { metadata, body } = parseFrontmatter(contentResult.content)

          return {
            id: metadata.id || `resource-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            name: resourceName,
            type: metadata.type || 'rule',
            description: metadata.description || '',
            content: body,
            createdAt: contentResult.mtime || new Date().toISOString(),
            updatedAt: contentResult.mtime || new Date().toISOString(),
          }
        }
        return null
      })

      return loaded.filter((resource): resource is any => resource !== null)
    }
    return []
  } catch (error) {
    console.error('加载资源文件失败:', error)
    return []
  }
}


// ===== 资产列表并发读取 =====
// 现状是「先列目录，再逐个文件 IPC 读取」，N 个文件就是 N+1 次串行往返。
// 这里用有上限的并发把往返延迟叠起来（顺序保持不变），同时避免一次塞入上千条 IPC，
// 把主进程后面排队的关键 IPC（如审核托管状态）长时间推迟。
const ASSET_READ_CONCURRENCY = 16

// 全局并发预算：所有批量资产文件读 IPC（6 个 store 并行 reload、工作流内层节点、
// 技能目录内层资源列表）共用同一个严格 16 lane 上限，而不是每个调用各自 16
// （否则 6 个 store 可叠加到 96、技能目录可再叠加到 64）。
// 不在渲染端用 Promise.race 做读超时：当前 IPC 没有取消契约，提前释放槽会让仍在
// 主进程执行的读与新一代读叠加，反而破坏“实际 IPC 也不超过 16”的保证；若要超时，
// 应由 main 侧提供 abort/cancel 并等底层读真正结束后再释放槽。
let activeAssetReads = 0
const assetReadWaiters: Array<() => void> = []

const acquireAssetReadSlot = async (): Promise<void> => {
  if (activeAssetReads < ASSET_READ_CONCURRENCY) {
    activeAssetReads += 1
    return
  }
  // release 会把当前许可直接移交给 waiter，activeAssetReads 保持不变；
  // waiter 被唤醒后不能再自增，否则上限会从 16 缓慢漂高并最终死锁。
  await new Promise<void>((resolve) => assetReadWaiters.push(resolve))
}

const releaseAssetReadSlot = (): void => {
  const next = assetReadWaiters.shift()
  if (next) {
    // 直接把当前槽交给 waiter，不能先减再让它稍后加：release 后同一异步
    // 调用链会立刻尝试 acquire，中间窗口会把峰值顶到 17。
    next()
    return
  }
  activeAssetReads -= 1
}

const withAssetReadSlot = async <T>(read: () => Promise<T>): Promise<T> => {
  await acquireAssetReadSlot()
  try {
    return await read()
  } finally {
    releaseAssetReadSlot()
  }
}

async function mapAssetFiles<T, R>(
  items: T[],
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const runners: Promise<void>[] = []
  const lanes = Math.min(ASSET_READ_CONCURRENCY, items.length)
  for (let lane = 0; lane < lanes; lane++) {
    runners.push((async () => {
      while (true) {
        const index = next++
        if (index >= items.length) return
        // worker 内每次真实 IPC 都经 withAssetReadSlot 取号；这里不能再持槽，
        // 否则技能 worker 的内层 listSkillResources 会在 16 个槽全被外层占住时死锁。
        results[index] = await worker(items[index])
      }
    })())
  }
  await Promise.all(runners)
  return results
}

// ===== 智能体文件存储方法 =====
const AGENT_FILES_KEY = 'flow-editor-agent-files'

// 解析 sub-agent frontmatter（支持 pi / claude / codex 三种来源侧格式）
const parseSubAgentFrontmatter = (content: string): { metadata: Record<string, any>; body: string } => {
  const frontmatterRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/
  const match = content.match(frontmatterRegex)

  if (match) {
    try {
      const metadata = parse(match[1]) || {}
      return { metadata, body: match[2] }
    } catch (error) {
      console.error('解析 frontmatter 失败:', error)
      return { metadata: {}, body: match[2] }
    }
  }

  return { metadata: {}, body: content }
}

// 生成 sub-agent Markdown：实现已移至 ./subAgentView（纯函数，可单测）

// 保存智能体文件列表（每个智能体保存为独立的 Markdown 文件）
export const saveAgentFilesToLocal = async (agents: any[]): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage 存储
    try {
      localStorage.setItem(AGENT_FILES_KEY, JSON.stringify(agents))
      return true
    } catch (error) {
      console.error('保存智能体文件到 localStorage 失败:', error)
      return false
    }
  }

  // Electron 环境：保存为 Markdown 文件到 agents 目录
  try {
    // 获取现有文件列表，用于删除不再需要的文件
    const existingResult = await window.electronAPI!.loadAllAgentFiles()
    const existingFiles = existingResult.success ? existingResult.files || [] : []
    const currentNames = agents.map(t => t.name)

    // 删除不再需要的文件
    for (const fileName of existingFiles) {
      const agentName = fileName.replace(/\.md$/, '')
      if (!currentNames.includes(agentName)) {
        await window.electronAPI!.deleteAgentFile(agentName)
      }
    }

    // 实时读取资产来源（不依赖缓存），保证序列化格式与当前项目配置一致
    const freshRoot = await window.electronAPI!.loadAssetRoot()
    const side = assetRootToSide(freshRoot.success ? freshRoot.assetRoot : 'claude')

    // 保存每个智能体的 Markdown 文件
    let allSuccess = true
    for (const agent of agents) {
      const metadata = {
        name: agent.name,
        description: agent.description || '',
        // 不拿 haiku 兜底：model 为空就不写该字段（写入侧判断见 generateSubAgentMarkdown）
        model: agent.model ?? '',
        color: agent.color || 'blue',
      }
      const mdContent = generateSubAgentMarkdown(metadata, agent.rawFrontmatter, agent.content || '', side)

      const saveResult = await window.electronAPI!.saveAgentFile(agent.name, mdContent)
      if (!saveResult.success) {
        console.error(`保存智能体文件 ${agent.name} 失败:`, saveResult.error)
        allSuccess = false
      }
    }

    return allSuccess
  } catch (error) {
    console.error('保存智能体文件失败:', error)
    return false
  }
}

// 加载智能体文件列表
export const loadAgentFilesFromLocal = async (): Promise<any[]> => {
  if (!isElectron()) {
    // 浏览器环境
    try {
      const data = localStorage.getItem(AGENT_FILES_KEY)
      if (!data) return []
      return JSON.parse(data)
    } catch (error) {
      console.error('从 localStorage 加载智能体文件失败:', error)
      return []
    }
  }

  // Electron环境：从 agents 目录的 Markdown 文件加载
  try {
    const result = await window.electronAPI!.loadAllAgentFiles()

    if (result.success && result.files) {
      const freshRoot = await window.electronAPI!.loadAssetRoot()
      const side: Side = assetRootToSide(freshRoot.success ? freshRoot.assetRoot : 'claude')

      const loaded = await mapAssetFiles(result.files, async (fileName: string): Promise<any | null> => {
        const agentName = fileName.replace(/\.md$/, '')
        const contentResult = await withAssetReadSlot(() => window.electronAPI!.loadAgentFile(agentName))
        if (contentResult.success && contentResult.content) {
          const { metadata, body } = parseSubAgentFrontmatter(contentResult.content)

          const view = composeAgentView(metadata, side)
          return {
            id: `agent-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            name: (view.shared.name as string) || agentName,
            type: 'sub-agent',
            description: (view.shared.description as string) || '',
            // 透传：文件没有 model 就给空串，不在读取侧凭空造出 haiku
            model: (view.own.model as string) || '',
            color: (view.own.color as string) || 'blue',
            rawFrontmatter: metadata,
            content: body,
            createdAt: contentResult.mtime || new Date().toISOString(),
            updatedAt: contentResult.mtime || new Date().toISOString(),
          }
        }
        return null
      })

      return loaded.filter((agent): agent is any => agent !== null)
    }
    return []
  } catch (error) {
    console.error('加载智能体文件失败:', error)
    return []
  }
}

// 删除单个智能体文件
export const deleteAgentFileFromLocal = async (name: string): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：由 store 处理
    return true
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.deleteAgentFile(name)
    return result.success
  } catch (error) {
    console.error('删除智能体文件失败:', error)
    return false
  }
}

// ===== 知识库文件存储方法 =====
const KNOWLEDGE_FILES_KEY = 'flow-editor-knowledge-files'

// 解析知识库 frontmatter（yaml 解析，保留全部字段供合并写回）
const parseKnowledgeFrontmatter = (content: string): { metadata: Record<string, any>; body: string } => {
  const frontmatterRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/
  const match = content.match(frontmatterRegex)

  if (match) {
    try {
      const metadata = parse(match[1]) || {}
      return { metadata, body: match[2] }
    } catch (error) {
      console.error('解析知识 frontmatter 失败:', error)
      return { metadata: {}, body: match[2] }
    }
  }

  return { metadata: {}, body: content }
}

// 需要使用 flow 风格（[a, b] 单行）序列化的 frontmatter 字段
const FLOW_STYLE_FIELDS = ['tags']

// 生成知识库格式的 Markdown（以原始 frontmatter 为基础合并，只更新本次提供的字段，保留未知字段）
export const generateKnowledgeMarkdown = (
  metadata: { name: string; summary: string; tags: string[]; category?: string },
  content: string,
  rawFrontmatter?: Record<string, any>
): string => {
  const frontmatter: Record<string, any> = { ...(rawFrontmatter || {}) }

  // name 为必有字段，始终更新
  frontmatter.name = metadata.name

  // summary：知识摘要（原 description 字段已统一为 summary，历史 description 迁移为 summary）
  if (metadata.summary) {
    frontmatter.summary = metadata.summary
    delete frontmatter.description
  } else {
    delete frontmatter.summary
    delete frontmatter.description
  }

  // tags：非空则更新；原 frontmatter 有 tags 而本次清空则删除键（修复无法移除全部标签问题）
  if (metadata.tags && metadata.tags.length > 0) {
    frontmatter.tags = metadata.tags
  } else if ('tags' in frontmatter) {
    delete frontmatter.tags
  }

  // status 字段已废弃（线上即已通过，审核状态统一走 reviewStatus）：
  // 合并旧 frontmatter 时主动删除，避免历史文件的 status 行被一直写回
  delete frontmatter.status

  // category 不写入 frontmatter：分类以文件所在子目录为事实来源

  // 序列化时仅让 FLOW_STYLE_FIELDS 中的字段使用 flow 风格（输出 [a, b]），其余顶层字段保持 block
  const doc = new Document(frontmatter)
  if (isMap(doc.contents)) {
    for (const item of doc.contents.items) {
      if (isScalar(item.key) && FLOW_STYLE_FIELDS.includes(item.key.value as string) && isSeq(item.value)) {
        item.value.flow = true
      }
    }
  }
  return `---\n${String(doc).trim()}\n---\n${content}`
}

// 保存知识库文件列表（每个知识库保存为独立的 Markdown 文件，支持子目录）
export const saveKnowledgeFilesToLocal = async (knowledges: any[]): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage 存储
    try {
      localStorage.setItem(KNOWLEDGE_FILES_KEY, JSON.stringify(knowledges))
      return true
    } catch (error) {
      console.error('保存知识库文件到 localStorage 失败:', error)
      return false
    }
  }

  // Electron 环境：保存为 Markdown 文件到 knowledges 目录
  try {
    // 获取现有文件列表，用于删除不再需要的文件
    const existingResult = await window.electronAPI!.loadAllKnowledgeFiles()
    const existingFiles = existingResult.success ? existingResult.files || [] : []
    // 当前文件的完整路径列表（含子目录）
    const currentPaths = knowledges.map(k =>
      k.category ? `${k.category}/${k.name}` : k.name
    )

    // 删除不再需要的文件
    for (const fileName of existingFiles) {
      const knowledgePath = fileName.replace(/\.md$/, '')
      if (!currentPaths.includes(knowledgePath)) {
        await window.electronAPI!.deleteKnowledgeFile(knowledgePath)
      }
    }

    // 保存每个知识库的 Markdown 文件
    let allSuccess = true
    for (const knowledge of knowledges) {
      const metadata = {
        name: knowledge.name,
        summary: knowledge.summary || '',
        tags: knowledge.tags || [],
        category: knowledge.category || '',
      }
      const mdContent = generateKnowledgeMarkdown(metadata, knowledge.content || '', knowledge.rawFrontmatter)

      // 根据是否有 category 决定存储路径
      const savePath = knowledge.category
        ? `${knowledge.category}/${knowledge.name}`
        : knowledge.name

      const saveResult = await window.electronAPI!.saveKnowledgeFile(savePath, mdContent)
      if (!saveResult.success) {
        console.error(`保存知识库文件 ${savePath} 失败:`, saveResult.error)
        allSuccess = false
      }
    }

    return allSuccess
  } catch (error) {
    console.error('保存知识库文件失败:', error)
    return false
  }
}

// 保存单个知识库文件到本地（避免全量保存）
export const saveSingleKnowledgeFileToLocal = async (knowledge: any): Promise<AssetSaveOutcome> => {
  if (!isElectron()) {
    // 浏览器环境：仍使用全量方式保存到 localStorage
    const stored = localStorage.getItem(KNOWLEDGE_FILES_KEY)
    const knowledges = stored ? JSON.parse(stored) : []
    const idx = knowledges.findIndex((k: any) => k.id === knowledge.id)
    if (idx >= 0) {
      knowledges[idx] = knowledge
    } else {
      knowledges.unshift(knowledge)
    }
    localStorage.setItem(KNOWLEDGE_FILES_KEY, JSON.stringify(knowledges))
    return { success: true }
  }

  // Electron 环境：仅保存该文件
  try {
    const metadata = {
      name: knowledge.name,
      summary: knowledge.summary || '',
      tags: knowledge.tags || [],
      category: knowledge.category || '',
    }
    const mdContent = generateKnowledgeMarkdown(metadata, knowledge.content || '', knowledge.rawFrontmatter)
    const savePath = knowledge.category
      ? `${knowledge.category}/${knowledge.name}`
      : knowledge.name
    const saveResult = await window.electronAPI!.saveKnowledgeFile(savePath, mdContent)
    if (!saveResult.success) {
      console.error(`保存知识库文件 ${savePath} 失败:`, saveResult.error)
      return { success: false, error: saveResult.error }
    }
    return {
      success: true,
      queued: saveResult.queued,
      timestamp: saveResult.timestamp,
      unchanged: !!saveResult.unchanged,
      referenceUnresolved: saveResult.referenceUnresolved,
      referenceIgnored: saveResult.referenceIgnored,
      referenceWarnings: saveResult.referenceWarnings,
    }
  } catch (error) {
    console.error('保存知识库文件失败:', error)
    return { success: false, error: String(error) }
  }
}

// 加载知识库文件列表（递归扫描子目录）
export const loadKnowledgeFilesFromLocal = async (): Promise<any[]> => {
  if (!isElectron()) {
    // 浏览器环境
    try {
      const data = localStorage.getItem(KNOWLEDGE_FILES_KEY)
      if (!data) return []
      return JSON.parse(data)
    } catch (error) {
      console.error('从 localStorage 加载知识库文件失败:', error)
      return []
    }
  }

  // Electron环境：从 knowledges 目录的 Markdown 文件加载（含子目录）
  try {
    const result = await window.electronAPI!.loadAllKnowledgeFiles()

    if (result.success && result.files) {
      // 跳过 INDEX.md 文件（全局索引，不在知识列表中展示）
      const files = result.files.filter((fileName: string) => fileName.toLowerCase() !== 'index.md')

      const loaded = await mapAssetFiles(files, async (fileName: string): Promise<any | null> => {
        // 文件路径不含 .md 后缀（如 "backend/api" 或 "root-doc"）
        const knowledgePath = fileName.replace(/\.md$/, '')
        const contentResult = await withAssetReadSlot(() => window.electronAPI!.loadKnowledgeFile(knowledgePath))
        if (contentResult.success && contentResult.content) {
          const { metadata, body } = parseKnowledgeFrontmatter(contentResult.content)

          // 从文件路径中提取 category（子目录路径）
          // 如 "backend/api" -> category: "backend", name 文件名部分 "api"
          // 如 "root-doc" -> category: "", name: "root-doc"
          const lastSlashIndex = knowledgePath.lastIndexOf('/')
          const category = lastSlashIndex > 0 ? knowledgePath.substring(0, lastSlashIndex) : ''

          return {
            id: `knowledge-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            name: metadata.name || knowledgePath.substring(lastSlashIndex + 1),
            type: 'knowledge',
            // description 回退 summary（akb 知识库卡片使用 summary 字段约定）
            summary: metadata.summary || metadata.description || '',
            content: body,
            tags: Array.isArray(metadata.tags) ? metadata.tags : [],
            category: category,
            filepath: knowledgePath,
            rawFrontmatter: metadata,
            createdAt: contentResult.mtime || new Date().toISOString(),
            updatedAt: contentResult.mtime || new Date().toISOString(),
          }
        }
        return null
      })

      return loaded.filter((knowledge): knowledge is any => knowledge !== null)
    }
    return []
  } catch (error) {
    console.error('加载知识库文件失败:', error)
    return []
  }
}

/** 知识库全局索引内容（实现见 electron/core/knowledge-index.ts，与审核通过时重算共用） */
export const generateIndexContent = (knowledgeFiles: { name: string; category?: string }[]): string =>
  generateKnowledgeIndex(knowledgeFiles)

// 删除单个知识库文件（支持子目录路径）
export const deleteKnowledgeFileFromLocal = async (filepath: string): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：由 store 处理
    return true
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.deleteKnowledgeFile(filepath)
    return result.success
  } catch (error) {
    console.error('删除知识库文件失败:', error)
    return false
  }
}

// 读取知识文件原文（不剔离 frontmatter，用于知识目录编辑器）
// 必须逐字节保真：回写时会把这份原文直接写盘
export const loadKnowledgeRawFile = async (
  filepath: string,
): Promise<{ content: string | null; mtime: string | null }> => {
  if (!isElectron()) return { content: null, mtime: null }
  try {
    const result = await window.electronAPI!.loadKnowledgeFile(filepath)
    return { content: result.content, mtime: result.mtime }
  } catch (error) {
    console.error('读取知识文件原文失败:', error)
    return { content: null, mtime: null }
  }
}

// 拆出知识文件开头的 YAML 头与正文。
// 必须返回**原文字面量**而非重新序列化：实际知识文件的 frontmatter 含 domain/reviewStatus 等
// store 并不感知的字段（见 loadKnowledgeFilesFromLocal 只取 name/description/tags/category），
// 一旦走 YAML 往返就会丢字段。编辑区只展示 body，写回时用 joinKnowledgeRawFile 原样拼回。
const FRONTMATTER_FENCE = /^---\n([\s\S]*?)\n---\n/

export const splitKnowledgeRawFile = (
  raw: string,
): { frontmatter: string; body: string } => {
  const match = FRONTMATTER_FENCE.exec(raw)
  if (!match) return { frontmatter: '', body: raw }
  return { frontmatter: match[0], body: raw.slice(match[0].length) }
}

export const joinKnowledgeRawFile = (
  frontmatter: string,
  body: string,
): string => `${frontmatter}${body}`

// 直接写回知识文件原文（不走 frontmatter 生成与合并）
export const saveKnowledgeRawFile = async (
  filepath: string,
  rawContent: string,
): Promise<AssetSaveOutcome> => {
  if (!isElectron()) return { success: false, error: i18n.t('app:desktopOnly') }
  try {
    const result = await window.electronAPI!.saveKnowledgeFile(filepath, rawContent)
    return {
      success: result.success,
      queued: result.queued,
      timestamp: result.timestamp,
      skippedBinaryFiles: result.skippedBinaryFiles,
      referenceUnresolved: result.referenceUnresolved,
      referenceIgnored: result.referenceIgnored,
      referenceWarnings: result.referenceWarnings,
      error: result.error,
    }
  } catch (error) {
    console.error('写入知识文件原文失败:', error)
    return { success: false, error: String(error) }
  }
}

// 列出知识库子目录树（.ocean/knowledges/ 下）
export const listKnowledgeFoldersFromLocal = async (): Promise<KnowledgeFolder[]> => {
  if (!isElectron()) return []
  try {
    const result = await window.electronAPI!.listKnowledgeFolders()
    return result.success && result.folders ? result.folders : []
  } catch (error) {
    console.error('获取知识库目录树失败:', error)
    return []
  }
}

// ===== 资产审核与本地托管（.ocean/.git + reviewQueue） =====
// 写入链路统一在 electron/core：创建/更新入队，通过后落盘并提交；这里只做 IPC 封装与降级。

export const DEFAULT_REVIEW_CONFIG: ReviewConfig = {
  branch: 'ocean-assets',
  initialCommit: '',
  llmCommitMessageEnabled: false,
  // 默认就把提示词写进去：空串会让人以为提示词为空（生成时虽然会回退到默认值）
  llmCommitMessagePrompt: DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT,
  llmProviderId: '',
  llmModel: '',
}

export interface ReviewLists {
  pending: ReviewEntry[]
  rejected: ReviewEntry[]
  approved: ReviewCommitEntry[]
}

// 托管状态（未托管时返回全 false，不报错）
export const loadReviewGitStatus = async (): Promise<ReviewGitStatus> => {
  const empty: ReviewGitStatus = {
    managed: false,
    branch: null,
    hasCommits: false,
    pendingCommits: 0,
    pendingReviews: 0,
    legacyKnowledgeRepo: false,
    syncState: 'unmanaged',
    syncBranch: '',
  }
  if (!isElectron()) return empty
  try {
    const result = await window.electronAPI!.reviewGitStatus()
    const syncState: ReviewSyncGateState =
      result.syncState === 'unmanaged' || result.syncState === 'first' || result.syncState === 'synced' || result.syncState === 'error'
        ? result.syncState
        : (!result.managed ? 'unmanaged' : result.error ? 'error' : 'first')
    return {
      managed: !!result.managed,
      branch: result.branch ?? null,
      hasCommits: !!result.hasCommits,
      pendingCommits: result.pendingCommits ?? 0,
      pendingReviews: result.pendingReviews ?? 0,
      legacyKnowledgeRepo: !!result.legacyKnowledgeRepo,
      syncState,
      syncBranch: typeof result.syncBranch === 'string' ? result.syncBranch : '',
      ...(typeof result.syncError === 'string' && result.syncError ? { syncError: result.syncError } : {}),
      ...(typeof result.error === 'string' && result.error ? { error: result.error } : {}),
    }
  } catch (error) {
    console.error('查询资产托管状态失败:', error)
    return empty
  }
}

// 开启托管：git init + 白名单 .gitignore + 现有资产基线提交
export const initReviewGit = async (): Promise<{ success: boolean; alreadyManaged?: boolean; branch?: string; error?: string }> => {
  if (!isElectron()) return { success: false, error: i18n.t('app:desktopOnly') }
  try {
    const result = await window.electronAPI!.reviewGitInit()
    return { success: !!result.success, alreadyManaged: result.alreadyManaged, branch: result.branch, error: result.error }
  } catch (error) {
    console.error('开启资产托管失败:', error)
    return { success: false, error: String(error) }
  }
}

// 删除旧知识库仓库（.ocean/knowledges/.git），随后可正常开启托管
export const removeLegacyKnowledgeRepo = async (): Promise<{ success: boolean; error?: string }> => {
  if (!isElectron()) return { success: false, error: i18n.t('app:desktopOnly') }
  try {
    const result = await window.electronAPI!.reviewGitLegacyRemove()
    return { success: !!result.success, error: result.error }
  } catch (error) {
    console.error('删除旧知识仓库失败:', error)
    return { success: false, error: String(error) }
  }
}

// 切换托管分支
export const setReviewBranch = async (branch: string): Promise<{ success: boolean; error?: string }> => {
  if (!isElectron()) return { success: false, error: i18n.t('app:desktopOnly') }
  try {
    const result = await window.electronAPI!.reviewGitBranchSet(branch)
    return { success: !!result.success, error: result.error }
  } catch (error) {
    console.error('切换托管分支失败:', error)
    return { success: false, error: String(error) }
  }
}

// 审核列表：待审 / 已拒绝 / 已通过
export const loadReviewList = async (): Promise<ReviewLists> => {
  if (!isElectron()) return { pending: [], rejected: [], approved: [] }
  try {
    const result = await window.electronAPI!.reviewList()
    return {
      pending: result.pending || [],
      rejected: result.rejected || [],
      approved: result.approved || [],
    }
  } catch (error) {
    console.error('读取审核列表失败:', error)
    return { pending: [], rejected: [], approved: [] }
  }
}

// 审核详情：快照与线上内容的逐文件配对 + 线上被排除在 diff 外的二进制文件
// + 通过时会被删除的文件 + 快照之外不会被删的线上文件
export const loadReviewDetail = async (
  kind: AssetKind,
  name: string,
  timestamp: string,
): Promise<ReviewDetail> => {
  if (!isElectron()) return { files: [], binaryFiles: [], deletedFiles: [], skippedPruneFiles: [] }
  try {
    const result = await window.electronAPI!.reviewDetail(kind, name, timestamp)
    return {
      files: result.success && result.files ? result.files : [],
      binaryFiles: result.success && result.binaryFiles ? result.binaryFiles : [],
      deletedFiles: result.success && result.deletedFiles ? result.deletedFiles : [],
      skippedPruneFiles: result.success && result.skippedPruneFiles ? result.skippedPruneFiles : [],
    }
  } catch (error) {
    console.error('读取审核详情失败:', error)
    return { files: [], binaryFiles: [], deletedFiles: [], skippedPruneFiles: [] }
  }
}

// 通过（落盘 + 一条提交）；失败时快照保留，可重试
export const approveReview = async (
  kind: AssetKind,
  name: string,
  timestamp: string,
  message?: string,
): Promise<{ success: boolean; hash?: string; message?: string; error?: string }> => {
  if (!isElectron()) return { success: false, error: i18n.t('app:desktopOnly') }
  try {
    const result = await window.electronAPI!.reviewApprove(kind, name, timestamp, message)
    return { success: !!result.success, hash: result.hash, message: result.message, error: result.error }
  } catch (error) {
    console.error('审核通过失败:', error)
    return { success: false, error: String(error) }
  }
}

// 拒绝（原因必填，只改快照）
export const rejectReview = async (
  kind: AssetKind,
  name: string,
  timestamp: string,
  reason: string,
): Promise<{ success: boolean; error?: string }> => {
  if (!isElectron()) return { success: false, error: i18n.t('app:desktopOnly') }
  try {
    const result = await window.electronAPI!.reviewReject(kind, name, timestamp, reason)
    return { success: !!result.success, error: result.error }
  } catch (error) {
    console.error('审核拒绝失败:', error)
    return { success: false, error: String(error) }
  }
}

// 本机 pi 的模型配置（只读；不含密钥回写）
export const loadReviewLlmOptions = async (): Promise<ReviewLlmProvider[]> => {
  if (!isElectron()) return []
  try {
    const result = await window.electronAPI!.reviewLlmOptions()
    return result.success ? (result.piProviders || []) : []
  } catch (error) {
    console.error('读取本机 pi 模型配置失败:', error)
    return []
  }
}

/**
 * 按配置选择审核提交信息用的 LLM 提供商：
 * 1) providerId 以 pi: 开头 → 用本机 pi 配置里的同 id 项
 * 2) 否则在 app 自带 provider 里找 providerId，找不到则列表第一个
 * 与 isEnabled 无关（审核独立调用 LLM，不改动全局默认配置）。
 */
export const resolveReviewProvider = async (
  providerId?: string,
  model?: string,
): Promise<{ provider: LLMProvider; model: string } | null> => {
  if (providerId && providerId.startsWith('pi:')) {
    const piProviders = await loadReviewLlmOptions()
    const pi = piProviders.find((p) => p.id === providerId)
    if (!pi) return null
    return { provider: pi as unknown as LLMProvider, model: model || pi.defaultModel || '' }
  }
  const providers = await loadLLMProvidersFromFile()
  if (providers.length === 0) return null
  const provider = (providerId && providers.find((p) => p.id === providerId)) || providers[0]
  if (!provider) return null
  const finalModel = model || provider.defaultModel || ''
  return { provider, model: finalModel }
}

// 单个资产的变更历史（未托管时 managed=false，UI 显示引导文案）
export const loadAssetHistory = async (
  kind: AssetKind,
  name: string,
): Promise<{ managed: boolean; commits: ReviewAssetCommit[] }> => {
  if (!isElectron()) return { managed: false, commits: [] }
  try {
    const result = await window.electronAPI!.reviewAssetHistory(kind, name)
    return { managed: !!result.managed, commits: result.commits || [] }
  } catch (error) {
    console.error('读取资产变更历史失败:', error)
    return { managed: false, commits: [] }
  }
}

// 某次提交里该资产的逐文件变更
export const loadAssetCommitDiff = async (
  kind: AssetKind,
  name: string,
  hash: string,
): Promise<ReviewAssetDiffFile[]> => {
  if (!isElectron()) return []
  try {
    const result = await window.electronAPI!.reviewAssetDiff(kind, name, hash)
    return result.success && result.files ? result.files : []
  } catch (error) {
    console.error('读取资产提交 diff 失败:', error)
    return []
  }
}

// 托管配置（分支 + LLM 提交信息）
export const loadReviewConfig = async (): Promise<ReviewConfig> => {
  if (!isElectron()) return { ...DEFAULT_REVIEW_CONFIG }
  try {
    const result = await window.electronAPI!.loadReviewConfig()
    if (result.success && result.config) {
      const merged = { ...DEFAULT_REVIEW_CONFIG, ...result.config }
      // 旧配置里存过空提示词：读出来直接补成默认值，UI 不再显示空文本域
      if (!merged.llmCommitMessagePrompt || !merged.llmCommitMessagePrompt.trim()) {
        merged.llmCommitMessagePrompt = DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT
      }
      return merged
    }
    return { ...DEFAULT_REVIEW_CONFIG }
  } catch (error) {
    console.error('读取资产托管配置失败:', error)
    return { ...DEFAULT_REVIEW_CONFIG }
  }
}

export const saveReviewConfig = async (config: ReviewConfig): Promise<boolean> => {
  if (!isElectron()) return false
  try {
    // 提示词为空时落盘默认值：review-git.json 里不应出现 "llmCommitMessagePrompt": ""
    const toSave: ReviewConfig = {
      ...config,
      llmCommitMessagePrompt: config.llmCommitMessagePrompt && config.llmCommitMessagePrompt.trim()
        ? config.llmCommitMessagePrompt
        : DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT,
    }
    const result = await window.electronAPI!.saveReviewConfig(toSave)
    return !!result.success
  } catch (error) {
    console.error('保存资产托管配置失败:', error)
    return false
  }
}

// 一键同步资产：先 plan（纯读，用于预览），确认后再 apply（写盘 + 一条总提交）。
// 失败时返回 success=false 并把后端原文放在 error 里，由页面直接展示（不吞错误）。
export const loadReviewSyncPlan = async (): Promise<ReviewSyncPlan> => {
  if (!isElectron()) return emptyReviewSyncPlan('需要在桌面端应用环境运行')
  try {
    return normalizeReviewSyncPlan(await window.electronAPI!.reviewSyncPlan())
  } catch (error) {
    console.error('读取资产同步计划失败:', error)
    return emptyReviewSyncPlan(String(error))
  }
}

export const applyReviewSync = async (): Promise<ReviewSyncResult> => {
  if (!isElectron()) return emptyReviewSyncResult('需要在桌面端应用环境运行')
  try {
    return normalizeReviewSyncResult(await window.electronAPI!.reviewSyncApply())
  } catch (error) {
    console.error('同步资产失败:', error)
    return emptyReviewSyncResult(String(error))
  }
}

// ===== 应用配置存储方法 =====

const APP_CONFIG_KEY = 'flow-editor-app-config'

// 默认应用配置
const DEFAULT_APP_CONFIG: AppConfig = {
  recentProjects: [],
  lastProjectPath: null,
  maxRecentProjects: 10,
  sidebarNavOrder: ['agents', 'knowledges', 'workflows', 'nodes', 'resources'],
  assetRoot: 'claude',
}

const createDefaultAppConfig = (): AppConfig => ({
  ...DEFAULT_APP_CONFIG,
  recentProjects: [...DEFAULT_APP_CONFIG.recentProjects],
  sidebarNavOrder: DEFAULT_APP_CONFIG.sidebarNavOrder ? [...DEFAULT_APP_CONFIG.sidebarNavOrder] : undefined,
})

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFinitePositiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

const isAssetRoot = (value: unknown): value is AssetRoot =>
  value === 'claude' || value === 'pi' || value === 'codex'

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

const isKnowledgeGraphConfig = (value: unknown): value is KnowledgeGraphConfig => {
  if (!isPlainObject(value)) return false
  const numericKeys = [
    'nodeSize', 'linkDistance', 'linkWidth', 'labelSize', 'relationLabelSize',
    'centerForce', 'linkStrength', 'chargeStrength',
  ] as const
  return numericKeys.every((key) => isFinitePositiveNumber(value[key]) || value[key] === 0) &&
    typeof value.showRelationLabel === 'boolean'
}

// 最近项目是首屏直接消费的数组：只保留路径有效的条目，并补齐旧配置可能缺失的展示字段。
const normalizeRecentProjects = (value: unknown): AppConfig['recentProjects'] => {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isPlainObject(item) || typeof item.path !== 'string' || !item.path) return []
    const projectPath = item.path
    const fallbackName = projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath
    return [{
      id: typeof item.id === 'string' && item.id ? item.id : projectPath,
      name: typeof item.name === 'string' && item.name ? item.name : fallbackName,
      path: projectPath,
      lastOpenedAt: typeof item.lastOpenedAt === 'string' ? item.lastOpenedAt : '',
    }]
  })
}

// loadAppConfig 的唯一出口：无论来自 localStorage 还是 IPC，都先与默认配置合并并校验形状。
const normalizeAppConfig = (value: unknown): AppConfig => {
  const defaults = createDefaultAppConfig()
  if (!isPlainObject(value)) return defaults

  const lastProjectPath =
    typeof value.lastProjectPath === 'string' || value.lastProjectPath === null
      ? value.lastProjectPath
      : defaults.lastProjectPath

  return {
    ...defaults,
    recentProjects: normalizeRecentProjects(value.recentProjects),
    lastProjectPath,
    ...(isAppLanguage(value.lastLanguage) ? { lastLanguage: value.lastLanguage } : {}),
    maxRecentProjects: isFinitePositiveNumber(value.maxRecentProjects)
      ? value.maxRecentProjects
      : defaults.maxRecentProjects,
    sidebarNavOrder: isStringArray(value.sidebarNavOrder)
      ? [...value.sidebarNavOrder]
      : defaults.sidebarNavOrder,
    assetRoot: isAssetRoot(value.assetRoot) ? value.assetRoot : defaults.assetRoot,
    ...(typeof value.sidebarCollapsed === 'boolean' ? { sidebarCollapsed: value.sidebarCollapsed } : {}),
    ...(isKnowledgeGraphConfig(value.knowledgeGraphConfig)
      ? { knowledgeGraphConfig: value.knowledgeGraphConfig }
      : {}),
  }
}

// 同步资产加载来源缓存
const syncAssetRootCache = (config: AppConfig) => {
  updateCachedAssetRoot(config.assetRoot ?? 'claude')
}

const parseAppConfig = (raw: unknown): AppConfig => {
  const config = normalizeAppConfig(raw)
  syncAssetRootCache(config)
  return config
}

// 加载应用配置
export const loadAppConfig = async (): Promise<AppConfig> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage
    try {
      const data = localStorage.getItem(APP_CONFIG_KEY)
      if (!data) return parseAppConfig(null)
      return parseAppConfig(JSON.parse(data))
    } catch (error) {
      console.error('从 localStorage 加载应用配置失败:', error)
      return parseAppConfig(null)
    }
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.loadAppConfig()
    return parseAppConfig(result.success ? result.config : null)
  } catch (error) {
    console.error('加载应用配置失败:', error)
    return parseAppConfig(null)
  }
}

/**
 * 读取项目级语言，但没有记录时返回 null（而不是回落 zh-CN）。
 * 冷启动要靠这个「无记录」信号决定是否使用 AppConfig.lastLanguage：
 * 项目文件缺失/损坏与「项目明确选了 zh-CN」必须区分开。
 */
export const readProjectLanguageOrNull = async (projectPath?: string | null): Promise<AppLanguage | null> => {
  if (!projectPath || !isElectron()) return null
  try {
    const result = await window.electronAPI!.loadGeneralSettings?.(projectPath)
    if (!result?.success || !result.settings) return null
    return isAppLanguage(result.settings.language) ? result.settings.language : null
  } catch (error) {
    console.error('加载项目语言失败:', error)
    return null
  }
}

// 读取项目级语言：<project>/.ocean/setting/general.json 的 language 字段。
// 文件缺失、JSON 损坏、language 缺失/非法一律回落 zh-CN，不创建文件。
export const loadProjectLanguage = async (projectPath?: string | null): Promise<AppLanguage> =>
  (await readProjectLanguageOrNull(projectPath)) ?? DEFAULT_LANGUAGE

/**
 * 冷启动语言：先看上次项目自己的语言记录；没有记录（无项目 / 项目文件缺失 / 值非法）时用
 * AppConfig.lastLanguage；两者都没有才是 zh-CN。项目语言永远优先于 AppConfig 记录。
 */
export const resolveStartupLanguage = async (config: AppConfig): Promise<AppLanguage> => {
  const fromProject = await readProjectLanguageOrNull(config.lastProjectPath)
  if (fromProject) return fromProject
  return normalizeLanguage(config.lastLanguage)
}

// lastLanguage 的读-合并-写串行队列：并发/快速切换时按发起顺序落盘，配合语言代号让后发意图优先。
let lastLanguageWriteChain: Promise<void> = Promise.resolve()

/**
 * 记住最近一次生效的界面语言（仅用于无项目冷启动）。
 * - 串行读-合并-写，避免并发写互相覆盖；
 * - 仅语言实际变化时写盘；
 * - 发起时捕获语言代号，写盘前若语言又变了则放弃旧值（切项目/快速切换竞态，防止旧值覆盖新值）；
 * - 写盘成功后同步 project store 的内存 appConfig，避免后续侧边栏/导航用旧快照覆盖 lastLanguage。
 */
export const rememberLastLanguage = (language: AppLanguage): Promise<void> => {
  const normalized = normalizeLanguage(language)
  const epoch = captureLanguageEpoch()
  const run = async () => {
    // 排队期间已发生更新的语言变化：本次写入过期，交给最新一次写入。
    if (!isLanguageEpochCurrent(epoch)) return
    try {
      const config = await loadAppConfig()
      if (config.lastLanguage === normalized) {
        // 磁盘已是目标值：不重复写盘，但仍要把内存快照补齐。
        if (isLanguageEpochCurrent(epoch)) applyAppConfigMemoryPatch({ lastLanguage: normalized })
        return
      }
      // 读盘期间又发生了语言变化：放弃旧值，避免覆盖新值。
      if (!isLanguageEpochCurrent(epoch)) return
      const saved = await saveAppConfig({ ...config, lastLanguage: normalized })
      if (saved && isLanguageEpochCurrent(epoch)) {
        applyAppConfigMemoryPatch({ lastLanguage: normalized })
      }
    } catch (error) {
      console.error('记录上次界面语言失败:', error)
    }
  }
  const task = lastLanguageWriteChain.then(run, run)
  lastLanguageWriteChain = task.catch(() => undefined)
  return task
}

// 只提交 { language }；主进程 handler 负责 read-merge-write，保留 general.json 其它键。
export const saveProjectLanguage = async (
  projectPath: string | null | undefined,
  language: AppLanguage,
): Promise<boolean> => {
  if (!projectPath || !isElectron()) return false
  try {
    const result = await window.electronAPI!.saveGeneralSettings?.(
      { language: normalizeLanguage(language) },
      projectPath,
    )
    return !!result?.success
  } catch (error) {
    console.error('保存项目语言失败:', error)
    return false
  }
}

// 保存应用配置
export const saveAppConfig = async (config: AppConfig): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage
    try {
      localStorage.setItem(APP_CONFIG_KEY, JSON.stringify(config))
      return true
    } catch (error) {
      console.error('保存应用配置到 localStorage 失败:', error)
      return false
    }
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.saveAppConfig(config)
    return result.success
  } catch (error) {
    console.error('保存应用配置失败:', error)
    return false
  }
}

// 打开文件夹选择对话框
export const openFolderDialog = async (): Promise<string | null> => {
  if (!isElectron()) {
    // 浏览器环境不支持
    console.warn('浏览器环境不支持文件夹选择对话框')
    return null
  }

  try {
    const result = await window.electronAPI!.openFolderDialog()
    if (result.success) {
      return result.path
    }
    return null
  } catch (error) {
    console.error('打开文件夹对话框失败:', error)
    return null
  }
}

// 初始化项目目录
export const initProjectDir = async (projectPath: string): Promise<{ success: boolean; projectId?: string; projectName?: string }> => {
  if (!isElectron()) {
    // 浏览器环境不支持
    console.warn('浏览器环境不支持初始化项目目录')
    return { success: false }
  }

  try {
    const result = await window.electronAPI!.initProjectDir(projectPath)
    if (result.success) {
      return {
        success: true,
        projectId: result.projectId,
        projectName: result.projectName,
      }
    }
    return { success: false }
  } catch (error) {
    console.error('初始化项目目录失败:', error)
    return { success: false }
  }
}

// 设置项目路径（切换项目时使用）
export const setProjectPath = async (projectPath: string | null): Promise<{ success: boolean; projectId?: string; projectName?: string }> => {
  if (!isElectron()) {
    // 浏览器环境不支持
    console.warn('浏览器环境不支持设置项目路径')
    return { success: false }
  }

  try {
    const result = await window.electronAPI!.setProjectPath(projectPath)
    if (result.success) {
      return {
        success: true,
        projectId: result.projectId,
        projectName: result.projectName,
      }
    }
    return { success: false }
  } catch (error) {
    console.error('设置项目路径失败:', error)
    return { success: false }
  }
}

// ===== 知识图谱配置存储方法（存储在 .ocean 目录）=====

// 知识图谱配置在 localStorage 中的 key（浏览器环境）
const KNOWLEDGE_GRAPH_CONFIG_KEY = 'ocean-knowledge-graph-config'

// 资产图谱配置在 localStorage 中的 key（浏览器环境）
const ASSET_GRAPH_CONFIG_KEY = 'ocean-asset-graph-config'

// 默认知识图谱配置
export const DEFAULT_KNOWLEDGE_GRAPH_CONFIG: KnowledgeGraphConfig = {
  nodeSize: 5,
  linkDistance: 80,
  linkWidth: 1,
  labelSize: 10,
  relationLabelSize: 5,
  showRelationLabel: true,
  centerForce: 0.05, // 增强向心力，让节点有被困在球里的聚簇感
  linkStrength: 0.5,
  chargeStrength: -50,
}

// 加载知识图谱配置
export const loadKnowledgeGraphConfig = async (): Promise<KnowledgeGraphConfig> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage
    try {
      const data = localStorage.getItem(KNOWLEDGE_GRAPH_CONFIG_KEY)
      if (!data) return DEFAULT_KNOWLEDGE_GRAPH_CONFIG
      return JSON.parse(data)
    } catch (error) {
      console.error('从 localStorage 加载知识图谱配置失败:', error)
      return DEFAULT_KNOWLEDGE_GRAPH_CONFIG
    }
  }

  // Electron 环境：从 .ocean 目录加载
  try {
    const result = await window.electronAPI!.loadKnowledgeGraphConfig()
    if (result.success && result.config) {
      return result.config
    }
    return DEFAULT_KNOWLEDGE_GRAPH_CONFIG
  } catch (error) {
    console.error('加载知识图谱配置失败:', error)
    return DEFAULT_KNOWLEDGE_GRAPH_CONFIG
  }
}

// 保存知识图谱配置
export const saveKnowledgeGraphConfig = async (config: KnowledgeGraphConfig): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage
    try {
      localStorage.setItem(KNOWLEDGE_GRAPH_CONFIG_KEY, JSON.stringify(config))
      return true
    } catch (error) {
      console.error('保存知识图谱配置到 localStorage 失败:', error)
      return false
    }
  }

  // Electron 环境：保存到 .ocean 目录
  try {
    const result = await window.electronAPI!.saveKnowledgeGraphConfig(config)
    return result.success
  } catch (error) {
    console.error('保存知识图谱配置失败:', error)
    return false
  }
}

// 默认资产图谱配置（与知识图谱默认值一致，但独立存储）
export const DEFAULT_ASSET_GRAPH_CONFIG: AssetGraphConfig = {
  nodeSize: 5,
  linkDistance: 80,
  linkWidth: 1,
  labelSize: 10,
  relationLabelSize: 5,
  showRelationLabel: true,
  centerForce: 0.05, // 增强向心力，让节点有被困在球里的聚簇感
  linkStrength: 0.5,
  chargeStrength: -50,
}

/**
 * 把磁盘/localStorage 里的资产图谱配置归一化到完整结构。
 * 缺字段、类型不合法或非有限数字时逐项回落到 DEFAULT_ASSET_GRAPH_CONFIG；
 * 这样旧版本配置或手工改坏的 JSON 不会让设置面板读到 undefined 后崩溃。
 */
export const normalizeAssetGraphConfig = (raw: unknown): AssetGraphConfig => {
  const input = raw && typeof raw === 'object'
    ? raw as Partial<Record<keyof AssetGraphConfig, unknown>>
    : {}
  const numberOr = (key: keyof AssetGraphConfig, fallback: number): number => {
    const value = input[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }
  const booleanOr = (key: keyof AssetGraphConfig, fallback: boolean): boolean => {
    const value = input[key]
    return typeof value === 'boolean' ? value : fallback
  }
  return {
    nodeSize: numberOr('nodeSize', DEFAULT_ASSET_GRAPH_CONFIG.nodeSize),
    linkDistance: numberOr('linkDistance', DEFAULT_ASSET_GRAPH_CONFIG.linkDistance),
    linkWidth: numberOr('linkWidth', DEFAULT_ASSET_GRAPH_CONFIG.linkWidth),
    labelSize: numberOr('labelSize', DEFAULT_ASSET_GRAPH_CONFIG.labelSize),
    relationLabelSize: numberOr('relationLabelSize', DEFAULT_ASSET_GRAPH_CONFIG.relationLabelSize),
    showRelationLabel: booleanOr('showRelationLabel', DEFAULT_ASSET_GRAPH_CONFIG.showRelationLabel),
    centerForce: numberOr('centerForce', DEFAULT_ASSET_GRAPH_CONFIG.centerForce),
    linkStrength: numberOr('linkStrength', DEFAULT_ASSET_GRAPH_CONFIG.linkStrength),
    chargeStrength: numberOr('chargeStrength', DEFAULT_ASSET_GRAPH_CONFIG.chargeStrength),
  }
}

// 加载资产图谱配置
export const loadAssetGraphConfig = async (): Promise<AssetGraphConfig> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage
    try {
      const data = localStorage.getItem(ASSET_GRAPH_CONFIG_KEY)
      if (!data) return DEFAULT_ASSET_GRAPH_CONFIG
      return normalizeAssetGraphConfig(JSON.parse(data))
    } catch (error) {
      console.error('从 localStorage 加载资产图谱配置失败:', error)
      return DEFAULT_ASSET_GRAPH_CONFIG
    }
  }

  // Electron 环境：从 .ocean 目录加载
  try {
    const result = await window.electronAPI!.loadAssetGraphConfig()
    if (result.success && result.config) {
      return normalizeAssetGraphConfig(result.config)
    }
    return DEFAULT_ASSET_GRAPH_CONFIG
  } catch (error) {
    console.error('加载资产图谱配置失败:', error)
    return DEFAULT_ASSET_GRAPH_CONFIG
  }
}

// 保存资产图谱配置
export const saveAssetGraphConfig = async (config: AssetGraphConfig): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：使用 localStorage
    try {
      localStorage.setItem(ASSET_GRAPH_CONFIG_KEY, JSON.stringify(config))
      return true
    } catch (error) {
      console.error('保存资产图谱配置到 localStorage 失败:', error)
      return false
    }
  }

  // Electron 环境：保存到 .ocean 目录
  try {
    const result = await window.electronAPI!.saveAssetGraphConfig(config)
    return result.success
  } catch (error) {
    console.error('保存资产图谱配置失败:', error)
    return false
  }
}

// ===== 局部节点存储方法 =====

/**
 * 生成局部节点Markdown内容（带结构格式）
 */
export const generateLocalNodeMd = (node: any): string => {
  const lines: string[] = []

  // Frontmatter
  lines.push('---')
  lines.push(`name: ${node.data.label}`)
  lines.push(`type: local`)
  if (node.data.description) {
    lines.push(`description: ${node.data.description}`)
  }
  lines.push('---')
  lines.push('')

  // 节点名称
  lines.push('# 节点名称')
  lines.push(`- ${node.data.label}`)
  lines.push('')

  // 节点描述
  lines.push('# 节点描述')
  lines.push(`- ${node.data.description || '暂无描述'}`)
  lines.push('')

  // 节点内容
  lines.push('# 节点内容')
  const content = node.data.content || '暂无内容'
  // 将内容按行分割，每行添加 - 前缀
  content.split('\n').forEach((line: string) => {
    if (line.trim()) {
      lines.push(`- ${line.trim()}`)
    }
  })

  return lines.join('\n')
}

/**
 * 解析局部节点Markdown内容（带结构格式）
 */
export const parseLocalNodeMd = (content: string, fileName?: string): any => {
  const { metadata, body } = parseFrontmatter(content)
  const name = metadata.name || (fileName ? fileName.replace('.md', '') : `local-node-${Date.now()}`)

  // 解析结构化的 Markdown 内容
  const lines = body.split('\n')
  let currentSection = ''
  let description = ''
  let nodeContent = ''

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '# 节点名称') {
      currentSection = 'name'
    } else if (trimmed === '# 节点描述') {
      currentSection = 'description'
    } else if (trimmed === '# 节点内容') {
      currentSection = 'content'
    } else if (trimmed.startsWith('- ')) {
      const value = trimmed.slice(2)
      if (currentSection === 'description') {
        description = description ? `${description}\n${value}` : value
      } else if (currentSection === 'content') {
        nodeContent = nodeContent ? `${nodeContent}\n${value}` : value
      }
    }
  }

  return {
    name,
    type: 'local',
    description: metadata.description || description,
    content: nodeContent,
  }
}

/**
 * 保存局部节点到工作流nodes目录
 */
export const saveLocalNodeToWorkflow = async (workflowName: string, node: any): Promise<boolean> => {
  const nodeName = node.data.localNodeName || node.data.label
  const content = generateLocalNodeMd(node)

  if (!isElectron()) {
    // 浏览器环境：使用 localStorage
    try {
      const key = `local-node-${workflowName}-${nodeName}`
      localStorage.setItem(key, content)
      // 记录该工作流的局部节点列表
      const listKey = `local-nodes-${workflowName}`
      const nodeList = JSON.parse(localStorage.getItem(listKey) || '[]')
      if (!nodeList.includes(nodeName)) {
        nodeList.push(nodeName)
        localStorage.setItem(listKey, JSON.stringify(nodeList))
      }
      return true
    } catch (error) {
      console.error('保存局部节点到 localStorage 失败:', error)
      return false
    }
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.saveLocalNode(workflowName, nodeName, content)
    return result.success
  } catch (error) {
    console.error('保存局部节点失败:', error)
    return false
  }
}

/**
 * 加载工作流的所有局部节点
 */
export const loadAllLocalNodesFromWorkflow = async (workflowName: string): Promise<any[]> => {
  if (!isElectron()) {
    // 浏览器环境
    try {
      const listKey = `local-nodes-${workflowName}`
      const nodeList = JSON.parse(localStorage.getItem(listKey) || '[]')
      const nodes: any[] = []

      for (const nodeName of nodeList) {
        const key = `local-node-${workflowName}-${nodeName}`
        const content = localStorage.getItem(key)
        if (content) {
          const nodeData = parseLocalNodeMd(content, nodeName)
          nodes.push({
            ...nodeData,
            id: `local-${nodeName}-${Date.now()}`,
          })
        }
      }

      return nodes
    } catch (error) {
      console.error('从 localStorage 加载局部节点失败:', error)
      return []
    }
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.loadAllLocalNodes(workflowName)
    if (!result.success || !result.files) {
      return []
    }

    const nodes: any[] = []
    for (const fileName of result.files) {
      const nodeName = fileName.replace('.md', '')
      const nodeResult = await window.electronAPI!.loadLocalNode(workflowName, nodeName)
      if (nodeResult.success && nodeResult.content) {
        const nodeData = parseLocalNodeMd(nodeResult.content, nodeName)
        nodes.push({
          ...nodeData,
          id: `local-${nodeName}-${Date.now()}`,
        })
      }
    }

    return nodes
  } catch (error) {
    console.error('加载局部节点失败:', error)
    return []
  }
}

/**
 * 删除工作流的局部节点
 */
export const deleteLocalNodeFromWorkflow = async (workflowName: string, nodeName: string): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境
    try {
      const key = `local-node-${workflowName}-${nodeName}`
      localStorage.removeItem(key)
      // 更新节点列表
      const listKey = `local-nodes-${workflowName}`
      const nodeList = JSON.parse(localStorage.getItem(listKey) || '[]')
      const index = nodeList.indexOf(nodeName)
      if (index > -1) {
        nodeList.splice(index, 1)
        localStorage.setItem(listKey, JSON.stringify(nodeList))
      }
      return true
    } catch (error) {
      console.error('从 localStorage 删除局部节点失败:', error)
      return false
    }
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.deleteLocalNode(workflowName, nodeName)
    return result.success
  } catch (error) {
    console.error('删除局部节点失败:', error)
    return false
  }
}

// ===== 设置模块存储方法 =====

import type { LLMProvider, CLIAgent } from '../types'

/**
 * 保存 LLM 提供商配置 - 直接保存到配置文件 (全量保存,用于特殊情况)
 */
export const saveLLMProviders = async (providers: LLMProvider[]): Promise<void> => {
  const config = { providers }
  if (isElectron() && window.electronAPI?.saveLLMConfig) {
    await window.electronAPI.saveLLMConfig(config)
  }
}

/**
 * 加载 LLM 提供商配置 - 直接从配置文件读取
 */
export const loadLLMProviders = async (): Promise<LLMProvider[]> => {
  return await loadLLMProvidersFromFile()
}

/**
 * 保存 CLI Agent 配置
 */
export const saveCLIAgents = async (agents: CLIAgent[]): Promise<void> => {
  if (!isElectron()) {
    // 浏览器环境:保存到 localStorage
    try {
      localStorage.setItem('cli-agents', JSON.stringify(agents))
    } catch (error) {
      console.error('保存 CLI Agent 配置到 localStorage 失败:', error)
    }
    return
  }

  // Electron 环境:保存到 .ocean/settings/cli-agents.json
  try {
    const settings = { agents }
    const content = JSON.stringify(settings, null, 2)
    // 暂时使用 localStorage,后续实现 Electron IPC 通道
    localStorage.setItem('cli-agents', content)
  } catch (error) {
    console.error('保存 CLI Agent 配置失败:', error)
  }
}

/**
 * 加载 CLI Agent 配置
 */
export const loadCLIAgents = async (): Promise<CLIAgent[]> => {
  if (!isElectron()) {
    // 浏览器环境:从 localStorage 读取
    try {
      const stored = localStorage.getItem('cli-agents')
      if (!stored) return []
      const data = JSON.parse(stored)
      return Array.isArray(data) ? data : (data.agents || [])
    } catch (error) {
      console.error('从 localStorage 加载 CLI Agent 配置失败:', error)
      return []
    }
  }

  // Electron 环境:从 .ocean/settings/cli-agents.json 加载
  try {
    const stored = localStorage.getItem('cli-agents')
    if (!stored) return []
    const data = JSON.parse(stored)
    return Array.isArray(data) ? data : (data.agents || [])
  } catch (error) {
    console.error('加载 CLI Agent 配置失败:', error)
    return []
  }
}

/**
 * 测试 LLM 连接
 */
export const testLLMConnection = async (provider: LLMProvider): Promise<boolean> => {
  console.log('\n=== LLM 连接测试开始 ===')
  console.log('提供商:', provider.name)
  console.log('类型:', provider.type)

  // Electron 环境:使用主进程发送请求(绕过 CORS)
  if (isElectron() && window.electronAPI?.testLLMConnection) {
    console.log('使用 Electron 主进程发送请求...')
    try {
      const result = await window.electronAPI.testLLMConnection(provider)

      if (result.success) {
        console.log('✅ 连接测试成功')
        console.log('HTTP 状态:', result.status, result.statusText)
        console.log('=== LLM 连接测试结束 ===\n')
        return true
      } else {
        console.log('❌ 连接测试失败:', result.error || `HTTP ${result.status}`)
        console.log('=== LLM 连接测试结束 ===\n')
        return false
      }
    } catch (error) {
      console.error('❌ 测试出错:', error)
      console.log('=== LLM 连接测试结束 ===\n')
      return false
    }
  }

  // 浏览器环境:构建 API 端点和请求头
  const testEndpoint = provider.baseUrl.endsWith('/')
    ? `${provider.baseUrl}models`
    : `${provider.baseUrl}/models`

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }

  // 根据不同类型设置认证头
  if (provider.type === 'openai' || provider.type === 'custom') {
    headers['Authorization'] = `Bearer ${provider.apiKey}`
  } else if (provider.type === 'anthropic') {
    headers['x-api-key'] = provider.apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else if (provider.type === 'azure') {
    headers['api-key'] = provider.apiKey
  }

  console.log('测试端点:', testEndpoint)
  console.log('请求头:', headers)

  // 浏览器环境受 CORS 限制,尝试发送请求获取响应信息
  try {
    console.log('📤 正在发送请求...')
    const response = await fetch(testEndpoint, {
      method: 'GET',
      headers,
    })

    console.log('📥 收到响应')
    console.log('状态码:', response.status, response.statusText)
    console.log('响应头:', Object.fromEntries(response.headers.entries()))

    // 尝试读取响应体
    try {
      const responseText = await response.text()
      console.log('响应体(文本):', responseText)

      try {
        const responseJson = JSON.parse(responseText)
        console.log('响应体(JSON):', responseJson)
      } catch {
        console.log('响应体不是 JSON 格式')
      }
    } catch (error) {
      console.error('读取响应体失败:', error)
    }

    if (response.ok) {
      console.log('✅ 连接测试成功')
      console.log('=== LLM 连接测试结束 ===\n')
      return true
    } else {
      console.log('❌ 连接测试失败: HTTP', response.status)
      console.log('=== LLM 连接测试结束 ===\n')
      return false
    }
  } catch (error) {
    console.log('❌ 请求失败:', error instanceof Error ? error.message : error)

    console.log('\n💡 说明: 浏览器环境受 CORS(跨域资源共享)安全策略限制')
    console.log('💡 这是正常现象,不影响配置的使用')
    console.log('💡 建议: 使用 Electron 桌面模式启动(pnpm electron:dev)\n')

    console.log('=== LLM 连接测试结束 ===\n')

    // 浏览器环境下,如果配置完整,仍然返回 true
    const hasRequiredFields = provider.baseUrl && provider.apiKey
    if (hasRequiredFields) {
      console.log('✅ 配置完整性检查通过')
      console.log('   - Base URL: 已配置')
      console.log('   - API Key: 已配置')
      console.log('   - 配置有效,可以保存并使用\n')
      return true
    } else {
      console.log('❌ 配置完整性检查失败')
      if (!provider.baseUrl) console.log('   - Base URL: 未配置')
      if (!provider.apiKey) console.log('   - API Key: 未配置')
      console.log('   - 请完善配置信息\n')
      return false
    }
  }
}

/**
 * 测试可执行文件路径
 */
export const testExecutablePath = async (filePath: string): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境:简单验证路径格式
    console.log('浏览器环境:仅验证路径格式')
    return !!(filePath && filePath.length > 0)
  }

  // Electron 环境:使用主进程检查文件
  if (window.electronAPI?.testExecutablePath) {
    const result = await window.electronAPI.testExecutablePath(filePath)
    if (result.success) {
      console.log('✅ 可执行文件有效:', filePath)
      console.log('文件存在:', result.exists)
      console.log('可执行:', result.isExecutable)
      return true
    } else {
      console.log('❌ 可执行文件无效:', result.error)
      return false
    }
  }

  return true
}

// ===== 能力配置存储方法 =====

// 默认的能力LLM创建提示词模板
// 默认的 Agentic 创建能力提示词模板
const DEFAULT_ABENTIC_CREATE_PROMPT_TEMPLATE = `## 角色
你是一个专业的AI能力设计助手，请根据用户需求生成高质量的能力内容。

## 任务
根据用户描述，生成详细的能力内容。

## 注意事项
- 内容结构要清晰，使用 Markdown 格式
- 包含可衡量/量化的指标和验收维度
- 提供具体的使用场景和执行步骤

## 输出要求
直接输出能力的详细内容（Markdown格式），不需要包含名称和描述。

用户描述：{{userDescription}}`

// 默认的 Agentic 优化能力提示词模板
const DEFAULT_AGENTIC_OPTIMIZE_PROMPT_TEMPLATE = `请帮我优化现有的能力文档。

## 当前能力文档内容

文件路径：{{filePath}}

{{currentContent}}

## 优化目标

{{optimizeTarget}}

## 任务要求

1. 使用 read 工具读取当前能力文档
2. 读取资产根目录 abilities/ 目录下的其他能力文档作为参考
3. 根据优化目标，改进能力文档的内容
4. 使用 edit 工具更新文件内容

## 优化原则

1. 保持原有核心功能和价值
2. 根据优化目标有针对性地改进
3. 结构清晰，表述准确
4. 符合项目其他能力文档的风格和格式

请直接优化并保存文件。`

/**
 * 获取默认 Agentic 创建能力提示词模板
 */
export const getDefaultAgenticCreatePromptTemplate = (): string => {
  return DEFAULT_ABENTIC_CREATE_PROMPT_TEMPLATE
}

/**
 * 获取默认 Agentic 优化能力提示词模板
 */
export const getDefaultAgenticOptimizePromptTemplate = (): string => {
  return DEFAULT_AGENTIC_OPTIMIZE_PROMPT_TEMPLATE
}

// ===== 技能模块模板存储方法 =====

/**
 * 加载技能模板文件
 * @param templateType 模板类型: 'llm-create' | 'agentic-create' | 'llm-optimize'
 * @returns 模板内容，如果文件不存在则返回默认模板
 */
export const loadSkillTemplateFile = async (templateType: 'llm-create' | 'agentic-create' | 'llm-optimize'): Promise<string> => {
  // 获取对应类型的默认模板
  const getDefaultTemplate = (type: string): string => {
    switch (type) {
      case 'llm-create':
        return getDefaultSkillPromptTemplate()
      case 'agentic-create':
        return getDefaultSkillAgenticCreatePromptTemplate()
      case 'llm-optimize':
        return getDefaultSkillOptimizePromptTemplate()
      default:
        return getDefaultSkillPromptTemplate()
    }
  }

  if (!isElectron()) {
    // 浏览器环境从 localStorage 读取
    const key = `skill-template-${templateType}`
    const stored = localStorage.getItem(key)
    if (stored) {
      return stored
    }
    // 返回默认模板
    return getDefaultTemplate(templateType)
  }

  try {
    const result = await window.electronAPI?.loadSkillTemplateFile?.(templateType)
    if (result && result.success && result.content) {
      return result.content
    }
    // 文件不存在，返回默认模板
    return getDefaultTemplate(templateType)
  } catch (error) {
    console.error(`加载技能模板文件失败 (${templateType}):`, error)
    // 出错时返回默认模板
    return getDefaultTemplate(templateType)
  }
}

/**
 * 保存技能模板到本地文件
 * @param templateType 模板类型: 'llm-create' | 'agentic-create' | 'llm-optimize'
 * @param content 模板内容
 */
export const saveSkillTemplateFile = async (templateType: 'llm-create' | 'agentic-create' | 'llm-optimize', content: string): Promise<void> => {
  if (!isElectron()) {
    // 浏览器环境使用 localStorage
    const key = `skill-template-${templateType}`
    localStorage.setItem(key, content)
    return
  }

  try {
    await window.electronAPI?.saveSkillTemplateFile?.(templateType, content)
  } catch (error) {
    console.error(`保存技能模板文件失败 (${templateType}):`, error)
    throw error
  }
}

/**
 * 获取默认技能创建提示词模板
 */
export const getDefaultSkillPromptTemplate = (): string =>
  getBuiltinPromptTemplate('skill-llm-create', builtinTemplateLanguage())

/**
 * 获取默认技能 Agentic 创建提示词模板
 */
export const getDefaultSkillAgenticCreatePromptTemplate = (): string =>
  getBuiltinPromptTemplate('skill-agentic-create', builtinTemplateLanguage())

/**
 * 获取默认技能优化提示词模板
 */
export const getDefaultSkillOptimizePromptTemplate = (): string =>
  getBuiltinPromptTemplate('skill-llm-optimize', builtinTemplateLanguage())

// ===== LLM 配置文件存储方法 =====

/**
 * 添加一个 LLM 提供商到配置文件
 */
export const addLLMProviderToFile = async (provider: LLMProvider): Promise<boolean> => {
  console.log('addLLMProviderToFile 被调用, provider:', provider.name)

  // 读取现有配置
  const providers = await loadLLMProvidersFromFile()

  // 添加新的提供商到开头
  const newProviders = [provider, ...providers]

  // 保存
  const config = { providers: newProviders }

  if (isElectron() && window.electronAPI?.saveLLMConfig) {
    const result = await window.electronAPI.saveLLMConfig(config)
    console.log('addLLMProviderToFile 结果:', result)
    return result.success
  }

  return false
}

/**
 * 更新配置文件中的一个 LLM 提供商
 */
export const updateLLMProviderInFile = async (id: string, updates: Partial<LLMProvider>): Promise<boolean> => {
  console.log('updateLLMProviderInFile 被调用, id:', id, 'updates:', Object.keys(updates))

  // 读取现有配置
  const providers = await loadLLMProvidersFromFile()

  // 更新对应的提供商
  const newProviders = providers.map((p) =>
    p.id === id ? { ...p, ...updates, updatedAt: new Date().toISOString() } : p
  )

  // 保存
  const config = { providers: newProviders }

  if (isElectron() && window.electronAPI?.saveLLMConfig) {
    const result = await window.electronAPI.saveLLMConfig(config)
    console.log('updateLLMProviderInFile 结果:', result)
    return result.success
  }

  return false
}

/**
 * 从配置文件删除一个 LLM 提供商
 */
export const deleteLLMProviderFromFile = async (id: string): Promise<boolean> => {
  console.log('deleteLLMProviderFromFile 被调用, id:', id)

  // 读取现有配置
  const providers = await loadLLMProvidersFromFile()

  // 删除对应的提供商
  const newProviders = providers.filter((p) => p.id !== id)

  // 保存
  const config = { providers: newProviders }

  if (isElectron() && window.electronAPI?.saveLLMConfig) {
    const result = await window.electronAPI.saveLLMConfig(config)
    console.log('deleteLLMProviderFromFile 结果:', result)
    return result.success
  }

  return false
}

/**
 * 从文件加载 LLM 提供商列表
 */
export const loadLLMProvidersFromFile = async (): Promise<LLMProvider[]> => {
  console.log('loadLLMProvidersFromFile 被调用')

  // Electron 环境:从 .ocean/llm-config.json 加载
  if (isElectron() && window.electronAPI?.loadLLMConfig) {
    const result = await window.electronAPI.loadLLMConfig()
    if (result.success && result.config) {
      return result.config.providers || []
    }
  }

  return []
}

/**
 * 获取默认 LLM 提供商(从配置文件读取，返回第一个启用的提供商)
 */
export const getDefaultLLMProvider = async (): Promise<LLMProvider | null> => {
  const providers = await loadLLMProvidersFromFile()
  // 返回第一个启用的提供商
  return providers.find(p => p.isEnabled) || null
}

// ===== Agentic 配置存储方法 =====

// 默认 Agentic 工具配置
const defaultAgenticTools: AgenticToolConfig[] = [
  { type: 'file-read', enabled: true, description: '读取文件内容，支持分段读取' },
  { type: 'file-write', enabled: true, description: '写入文件，自动创建目录' },
  { type: 'file-edit', enabled: true, description: '查找并替换文本' },
  { type: 'bash-execute', enabled: false, description: '执行终端命令' }
]

/**
 * 保存 Agentic 配置到文件
 */
export const saveAgenticConfig = async (config: AgenticConfig): Promise<boolean> => {
  try {
    // Electron 环境：保存到 .ocean/agentic-config.json
    if (isElectron() && window.electronAPI?.saveAgenticConfig) {
      const result = await window.electronAPI.saveAgenticConfig(config)
      if (result.success) {
        return true
      } else {
        console.error('保存 Agentic 配置失败:', result.error)
        return false
      }
    }

    // 浏览器环境：使用 localStorage 作为回退
    localStorage.setItem('agentic-config', JSON.stringify(config))
    return true
  } catch (error) {
    console.error('保存 Agentic 配置失败:', error)
    return false
  }
}

/**
 * 加载 Agentic 配置
 */
export const loadAgenticConfig = async (): Promise<AgenticConfig> => {
  try {
    // Electron 环境：从 .ocean/agentic-config.json 加载
    if (isElectron() && window.electronAPI?.loadAgenticConfig) {
      const result = await window.electronAPI.loadAgenticConfig()
      if (result.success && result.config) {
        const parsed = result.config
        // 确保工具配置完整
        const storedTools = parsed.tools || []
        const mergedTools = defaultAgenticTools.map(defaultTool => {
          const storedTool = storedTools.find((t: AgenticToolConfig) => t.type === defaultTool.type)
          return storedTool || defaultTool
        })
        return {
          enabled: parsed.enabled ?? false,
          providerId: parsed.providerId,
          modelId: parsed.modelId,
          tools: mergedTools,
          maxIterations: parsed.maxIterations ?? 10,
          timeout: parsed.timeout ?? 60,
          updatedAt: parsed.updatedAt || new Date().toISOString()
        }
      }
      // 文件不存在或加载失败，返回默认配置
      return getDefaultAgenticConfig()
    }

    // 浏览器环境：从 localStorage 加载作为回退
    const stored = localStorage.getItem('agentic-config')
    if (!stored) {
      return getDefaultAgenticConfig()
    }
    const parsed = JSON.parse(stored)
    const storedTools = parsed.tools || []
    const mergedTools = defaultAgenticTools.map(defaultTool => {
      const storedTool = storedTools.find((t: AgenticToolConfig) => t.type === defaultTool.type)
      return storedTool || defaultTool
    })
    return {
      enabled: parsed.enabled ?? false,
      providerId: parsed.providerId,
      modelId: parsed.modelId,
      tools: mergedTools,
      maxIterations: parsed.maxIterations ?? 10,
      timeout: parsed.timeout ?? 60,
      updatedAt: parsed.updatedAt || new Date().toISOString()
    }
  } catch (error) {
    console.error('加载 Agentic 配置失败:', error)
    return getDefaultAgenticConfig()
  }
}

/**
 * 获取默认 Agentic 配置
 */
export const getDefaultAgenticConfig = (): AgenticConfig => {
  return {
    enabled: false,
    providerId: undefined,
    modelId: undefined,
    tools: defaultAgenticTools,
    maxIterations: 10,
    timeout: 60,
    updatedAt: new Date().toISOString()
  }
}

// ===== LLM 智能审核产物配置存储方法 =====

const LLM_REVIEW_STORAGE_KEY = 'cli-workflow-llm-judge-artifacts'

// 与 electron/core/llm_review.ts 的 DEFAULT_LLM_REVIEW_PROMPT 保持一致。
// 输出格式约束由 CLI 侧固定拼接（对用户隐藏），用户提示词仅承载判断指令。
export const DEFAULT_LLM_REVIEW_PROMPT = `你是产物符合性校验判断器。给定「节点任务内容」和「产物内容」，判断产物是否按照节点任务的要求完成——即产物是否兑现了节点任务声明要完成的事项，而非占位、空白、敷衍或无关内容。逐项核对节点任务声明的输出要求（清单/表格/数据/路径/结论等要素）是否在产物中真实出现。

## 节点任务
{{node_task}}

## 产物
{{artifact}}`

export const getDefaultLlmReviewConfig = (): LlmReviewConfig => {
  return {
    enabled: false,
    providerId: '',
    model: '',
    prompt: DEFAULT_LLM_REVIEW_PROMPT,
    params: {
      temperature: 0,
      maxTokens: 1024,
      timeoutMs: 90000
    }
  }
}

const normalizeLlmReviewConfig = (parsed: any): LlmReviewConfig => {
  const base = getDefaultLlmReviewConfig()
  const params = parsed?.params ?? {}
  return {
    enabled: parsed?.enabled === true,
    providerId: typeof parsed?.providerId === 'string' ? parsed.providerId : '',
    model: typeof parsed?.model === 'string' ? parsed.model : '',
    prompt: typeof parsed?.prompt === 'string' && parsed.prompt.trim() !== '' ? parsed.prompt : base.prompt,
    params: {
      temperature: typeof params.temperature === 'number' ? params.temperature : 0,
      maxTokens: typeof params.maxTokens === 'number' && params.maxTokens > 0 ? params.maxTokens : 1024,
      timeoutMs: typeof params.timeoutMs === 'number' && params.timeoutMs > 0 ? params.timeoutMs : 90000
    }
  }
}

/**
 * 保存 LLM 智能审核配置（Electron: .ocean/cli-workflow-llm-judge-artifacts.json；浏览器: localStorage）
 */
export const saveLlmReviewConfig = async (config: LlmReviewConfig): Promise<boolean> => {
  try {
    if (isElectron() && window.electronAPI?.saveLlmReviewConfig) {
      const result = await window.electronAPI.saveLlmReviewConfig(config)
      if (result.success) {
        return true
      }
      console.error('保存 LLM 智能审核配置失败:', result.error)
      return false
    }
    localStorage.setItem(LLM_REVIEW_STORAGE_KEY, JSON.stringify(config))
    return true
  } catch (error) {
    console.error('保存 LLM 智能审核配置失败:', error)
    return false
  }
}

/**
 * 加载 LLM 智能审核配置，不存在或异常时返回默认配置
 */
export const loadLlmReviewConfig = async (): Promise<LlmReviewConfig> => {
  try {
    if (isElectron() && window.electronAPI?.loadLlmReviewConfig) {
      const result = await window.electronAPI.loadLlmReviewConfig()
      if (result.success && result.config) {
        return normalizeLlmReviewConfig(result.config)
      }
      return getDefaultLlmReviewConfig()
    }
    const stored = localStorage.getItem(LLM_REVIEW_STORAGE_KEY)
    if (!stored) {
      return getDefaultLlmReviewConfig()
    }
    return normalizeLlmReviewConfig(JSON.parse(stored))
  } catch (error) {
    console.error('加载 LLM 智能审核配置失败:', error)
    return getDefaultLlmReviewConfig()
  }
}

// ===== 技能文件存储方法 =====
const SKILL_FILES_KEY = 'flow-editor-skill-files'

// 解析技能 frontmatter（包含 name, description）
const parseSkillFrontmatter = (content: string): { metadata: Record<string, any>; body: string } => {
  const frontmatterRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/
  const match = content.match(frontmatterRegex)

  if (match) {
    const frontmatterLines = match[1].split('\n')
    const metadata: Record<string, any> = {}

    for (const line of frontmatterLines) {
      const colonIndex = line.indexOf(':')
      if (colonIndex > 0) {
        const key = line.slice(0, colonIndex).trim()
        const value = line.slice(colonIndex + 1).trim()
        metadata[key] = value
      }
    }

    return { metadata, body: match[2] }
  }

  return { metadata: {}, body: content }
}


// 创建技能目录结构
export const createSkillDirectory = async (input: {
  name: string
  description?: string
  content: string
  scripts?: { name: string; content: string }[]
  references?: { name: string; content: string }[]
  examples?: { name: string; content: string }[]
}): Promise<{ success: boolean; queued?: boolean; skill: any | null }> => {
  if (!isElectron()) {
    // 浏览器环境：模拟创建
    const skill = {
      id: `skill-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: input.name,
      type: 'skill' as const,
      description: input.description || '',
      content: input.content,
      scripts: input.scripts?.map(s => s.name) || [],
      references: input.references?.map(r => r.name) || [],
      examples: input.examples?.map(e => e.name) || [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    return { success: true, skill }
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.createSkillDirectory(input.name, input)
    if (!result.success) return { success: false, skill: null }

    // 已入队时磁盘上还没有该技能：返回一个等价的技能对象给调用方（列表不加入，见 D1）
    const skills = await loadSkillFilesFromLocal()
    const persisted = skills.find(s => s.name === input.name) || null
    if (result.queued) {
      return {
        success: true,
        queued: true,
        skill: persisted || {
          id: `skill-${Date.now()}`,
          name: input.name,
          type: 'skill' as const,
          description: input.description || '',
          content: input.content,
          scripts: input.scripts?.map(s => s.name) || [],
          references: input.references?.map(r => r.name) || [],
          examples: input.examples?.map(e => e.name) || [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }
    }
    return { success: true, skill: persisted }
  } catch (error) {
    console.error('创建技能目录失败:', error)
    return { success: false, skill: null }
  }
}

// 保存技能草稿：编辑器一次提交，SKILL.md + 全部脚本/参考/示例文件落一个写入调用
// 托管态 → 恰好 1 条待审快照；未托管态 → 一次性落盘（草稿里删掉的文件也会从磁盘移除）
export const saveSkillDraftToLocal = async (input: SkillDraftInput): Promise<AssetSaveOutcome> => {
  if (!isElectron()) {
    // 浏览器环境：仍用 localStorage（无审核队列）
    try {
      const now = new Date().toISOString()
      const stored = localStorage.getItem(SKILL_FILES_KEY)
      const skills = stored ? JSON.parse(stored) : []
      const idx = skills.findIndex((s: any) => s.name === input.name)
      const entry = {
        id: idx >= 0 ? skills[idx].id : `skill-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: input.name,
        type: 'skill' as const,
        description: input.description,
        content: input.content,
        scripts: input.resources.scripts.map((f) => f.name),
        references: input.resources.references.map((f) => f.name),
        examples: input.resources.examples.map((f) => f.name),
        createdAt: idx >= 0 ? skills[idx].createdAt : now,
        updatedAt: now,
      }
      if (idx >= 0) skills[idx] = entry
      else skills.unshift(entry)
      localStorage.setItem(SKILL_FILES_KEY, JSON.stringify(skills))
      for (const type of SKILL_RESOURCE_TYPES) {
        localStorage.setItem(
          `skill-${input.name}-${type}`,
          JSON.stringify(input.resources[type].map((f) => ({ name: f.name, path: `${type}/${f.name}`, type, content: f.content })))
        )
      }
      return { success: true, queued: false }
    } catch (error) {
      console.error('保存技能草稿失败:', error)
      return { success: false, error: String(error) }
    }
  }

  try {
    const files = buildSkillAssetFiles(input)
    const result = await window.electronAPI!.saveSkillDirectory(input.name, files)
    return {
      success: result.success,
      queued: result.queued,
      timestamp: result.timestamp,
      // 托管态下与线上一致：什么都没入队，store/弹窗要提示「与线上无差异，未入队」
      unchanged: result.unchanged,
      skippedBinaryFiles: result.skippedBinaryFiles,
      referenceUnresolved: result.referenceUnresolved,
      referenceIgnored: result.referenceIgnored,
      referenceWarnings: result.referenceWarnings,
      error: result.error,
    }
  } catch (error) {
    console.error('保存技能目录失败:', error)
    return { success: false, error: String(error) }
  }
}

// 加载技能文件列表
export const loadSkillFilesFromLocal = async (): Promise<any[]> => {
  if (!isElectron()) {
    // 浏览器环境
    try {
      const data = localStorage.getItem(SKILL_FILES_KEY)
      if (!data) return []
      return JSON.parse(data)
    } catch (error) {
      console.error('从 localStorage 加载技能文件失败:', error)
      return []
    }
  }

  // Electron环境：从 skills 目录加载
  try {
    const result = await window.electronAPI!.loadAllSkillDirectories()

    if (result.success && result.directories) {
      const loaded = await mapAssetFiles(result.directories, async (dirName: string): Promise<any | null> => {
        // 加载 SKILL.md
        const contentResult = await withAssetReadSlot(() => window.electronAPI!.loadSkillFile(dirName))
        if (contentResult.success && contentResult.content) {
          const { metadata, body } = parseSkillFrontmatter(contentResult.content)

          // 加载资源文件列表（三个目录并行）
          const [scripts, references, examples] = await Promise.all([
            loadResourceList(dirName, 'scripts'),
            loadResourceList(dirName, 'references'),
            loadResourceList(dirName, 'examples'),
          ])

          return {
            id: `skill-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            name: metadata.name || dirName,
            type: 'skill',
            description: metadata.description || '',
            content: body,
            scripts,
            references,
            examples,
            createdAt: contentResult.mtime || new Date().toISOString(),
            updatedAt: contentResult.mtime || new Date().toISOString(),
          }
        }
        return null
      })

      return loaded.filter((skill): skill is any => skill !== null)
    }
    return []
  } catch (error) {
    console.error('加载技能文件失败:', error)
    return []
  }
}

// 辅助函数：加载资源文件列表
const loadResourceList = async (skillName: string, resourceType: string): Promise<string[]> => {
  try {
    const result = await withAssetReadSlot(() => window.electronAPI!.listSkillResources(skillName, resourceType))
    return result.success ? result.files || [] : []
  } catch {
    return []
  }
}

// 删除单个技能目录
export const deleteSkillFromLocal = async (name: string): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：由 store 处理
    return true
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.deleteSkillDirectory(name)
    return result.success
  } catch (error) {
    console.error('删除技能目录失败:', error)
    return false
  }
}

export interface SkillResourceLoad {
  // 纳入草稿的资源文件（可安全读成字符串的文本文件）
  files: any[]
  // 未纳入草稿的非文本文件（二进制 / 非 UTF-8 文本）：草稿读不了，磁盘原文件不会被写、也不会被删
  skipped: string[]
}

// 加载技能资源文件（草稿用）：文本判定全部在主进程完成（isSnapshotTextFile），
// 渲染进程不再自己判扩展名——否则就又是第二套谓词（P1-A）。
export const loadSkillResourcesDetailed = async (
  skillName: string,
  resourceType: 'scripts' | 'references' | 'examples'
): Promise<SkillResourceLoad> => {
  if (!isElectron()) {
    // 浏览器环境：从 localStorage 读取（无磁盘文件，全部当作文本）
    try {
      const data = localStorage.getItem(`skill-${skillName}-${resourceType}`)
      if (!data) return { files: [], skipped: [] }
      return { files: JSON.parse(data), skipped: [] }
    } catch (error) {
      console.error('加载技能资源文件失败:', error)
      return { files: [], skipped: [] }
    }
  }

  // Electron 环境
  try {
    const listResult = await withAssetReadSlot(() => window.electronAPI!.listSkillResources(skillName, resourceType))
    if (!listResult.success || !listResult.files) return { files: [], skipped: [] }

    // 文本判定只能由主进程给（isSnapshotTextFile 要看磁盘内容）。
    // 拿不到判定结果时宁可一个都不加载，也不能把非文本文件读成字符串后写回（P1-A）
    if (!Array.isArray(listResult.textFiles)) {
      console.warn('list-skill-resources 未返回文本判定结果，为避免损坏非文本文件，本次不加载草稿资源')
      return { files: [], skipped: [...listResult.files] }
    }
    const textFiles = listResult.textFiles.filter((f) => listResult.files!.includes(f))
    const nonText = Array.isArray(listResult.nonTextFiles)
      ? listResult.nonTextFiles.filter((f) => listResult.files!.includes(f))
      : listResult.files.filter((f) => !textFiles.includes(f))

    const resources: any[] = []
    const skipped: string[] = []
    for (const fileName of textFiles) {
      const contentResult = await withAssetReadSlot(() => window.electronAPI!.loadSkillResource(skillName, resourceType, fileName))
      if (contentResult.success && typeof contentResult.content === 'string') {
        resources.push({
          name: fileName,
          path: `${resourceType}/${fileName}`,
          type: resourceType,
          content: contentResult.content,
        })
      } else {
        // 主进程说能读成文本，但读取失败：计入跳过，不静默丢
        skipped.push(fileName)
      }
    }
    skipped.push(...nonText)
    return { files: resources, skipped: [...new Set(skipped)] }
  } catch (error) {
    console.error('加载技能资源文件失败:', error)
    return { files: [], skipped: [] }
  }
}

// 只读展示用（详情弹窗）：只要文件，不要跳过清单
export const loadSkillResources = async (
  skillName: string,
  resourceType: 'scripts' | 'references' | 'examples'
): Promise<any[]> => (await loadSkillResourcesDetailed(skillName, resourceType)).files

// 保存技能资源文件
export const saveSkillResource = async (
  skillName: string,
  resourceType: 'scripts' | 'references' | 'examples',
  fileName: string,
  content: string
): Promise<AssetSaveOutcome> => {
  if (!isElectron()) {
    // 浏览器环境：保存到 localStorage
    try {
      const key = `skill-${skillName}-${resourceType}`
      const data = localStorage.getItem(key)
      const resources = data ? JSON.parse(data) : []
      const existingIndex = resources.findIndex((r: any) => r.name === fileName)
      if (existingIndex >= 0) {
        resources[existingIndex].content = content
      } else {
        resources.push({ name: fileName, path: `${resourceType}/${fileName}`, type: resourceType, content })
      }
      localStorage.setItem(key, JSON.stringify(resources))
      return { success: true }
    } catch (error) {
      console.error('保存技能资源文件失败:', error)
      return { success: false, error: String(error) }
    }
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.saveSkillResource(skillName, resourceType, fileName, content)
    return {
      success: result.success,
      queued: result.queued,
      timestamp: result.timestamp,
      // 托管态下与线上一致：什么都没入队，调用方要提示「与线上无差异，未入队」
      unchanged: result.unchanged,
      skippedBinaryFiles: result.skippedBinaryFiles,
      referenceUnresolved: result.referenceUnresolved,
      referenceIgnored: result.referenceIgnored,
      referenceWarnings: result.referenceWarnings,
      error: result.error,
    }
  } catch (error) {
    console.error('保存技能资源文件失败:', error)
    return { success: false, error: String(error) }
  }
}

// 删除技能资源文件
export const deleteSkillResource = async (
  skillName: string,
  resourceType: 'scripts' | 'references' | 'examples',
  fileName: string
): Promise<boolean> => {
  if (!isElectron()) {
    // 浏览器环境：从 localStorage 删除
    try {
      const key = `skill-${skillName}-${resourceType}`
      const data = localStorage.getItem(key)
      if (!data) return true
      const resources = JSON.parse(data)
      const filtered = resources.filter((r: any) => r.name !== fileName)
      localStorage.setItem(key, JSON.stringify(filtered))
      return true
    } catch (error) {
      console.error('删除技能资源文件失败:', error)
      return false
    }
  }

  // Electron 环境
  try {
    const result = await window.electronAPI!.deleteSkillResource(skillName, resourceType, fileName)
    return result.success
  } catch (error) {
    console.error('删除技能资源文件失败:', error)
    return false
  }
}

// ===== 知识模块模板存储方法 =====

/**
 * 加载知识模板文件
 * @param templateType 模板类型: 'agentic-create'
 * @returns 模板内容，如果文件不存在则返回默认模板
 */
export const loadKnowledgeTemplateFile = async (templateType: 'agentic-create'): Promise<string> => {
  // 获取对应类型的默认模板
  const getDefaultTemplate = (type: string): string => {
    switch (type) {
      case 'agentic-create':
        return getDefaultKnowledgeAgenticCreatePromptTemplate()
      default:
        return getDefaultKnowledgeAgenticCreatePromptTemplate()
    }
  }

  if (!isElectron()) {
    // 浏览器环境从 localStorage 读取
    const key = `knowledge-template-${templateType}`
    const stored = localStorage.getItem(key)
    if (stored) {
      return stored
    }
    // 返回默认模板
    return getDefaultTemplate(templateType)
  }

  try {
    const result = await window.electronAPI?.loadKnowledgeTemplateFile?.(templateType)
    if (result && result.success && result.content) {
      return result.content
    }
    // 文件不存在，返回默认模板
    return getDefaultTemplate(templateType)
  } catch (error) {
    console.error(`加载知识模板文件失败 (${templateType}):`, error)
    // 出错时返回默认模板
    return getDefaultTemplate(templateType)
  }
}

/**
 * 保存知识模板到本地文件
 * @param templateType 模板类型: 'agentic-create'
 * @param content 模板内容
 */
export const saveKnowledgeTemplateFile = async (templateType: 'agentic-create', content: string): Promise<void> => {
  if (!isElectron()) {
    // 浏览器环境使用 localStorage
    const key = `knowledge-template-${templateType}`
    localStorage.setItem(key, content)
    return
  }

  try {
    await window.electronAPI?.saveKnowledgeTemplateFile?.(templateType, content)
  } catch (error) {
    console.error(`保存知识模板文件失败 (${templateType}):`, error)
    throw error
  }
}

/**
 * 获取默认知识 Agentic 创建提示词模板
 */
export const getDefaultKnowledgeAgenticCreatePromptTemplate = (): string =>
  getBuiltinPromptTemplate('knowledge-agentic-create', builtinTemplateLanguage())

// ===== 资产加载来源（项目级 .ocean/asset-root.json） =====

export const loadAssetRootFromProject = async (): Promise<AssetRoot> => {
  if (!isElectron()) {
    updateCachedAssetRoot('claude')
    return 'claude'
  }
  try {
    const result = await window.electronAPI!.loadAssetRoot()
    if (result.success) {
      updateCachedAssetRoot(result.assetRoot)
      return result.assetRoot
    }
  } catch (error) {
    console.error('加载资产加载来源失败:', error)
  }
  // 读取失败时缓存同步回退默认值，避免与主进程默认行为（claude）不一致
  updateCachedAssetRoot('claude')
  return 'claude'
}

export const saveAssetRootToProject = async (assetRoot: AssetRoot): Promise<boolean> => {
  if (!isElectron()) {
    return false
  }
  try {
    const result = await window.electronAPI!.saveAssetRoot(assetRoot)
    if (result.success) {
      updateCachedAssetRoot(assetRoot)
      return true
    }
  } catch (error) {
    console.error('保存资产加载来源失败:', error)
  }
  return false
}

// ===== 单文件保存与读取（避免全量覆盖）=====

// 保存单个智能体文件
export const saveSingleAgentFileToLocal = async (agent: any): Promise<AssetSaveOutcome> => {
  if (!isElectron()) {
    try {
      const stored = localStorage.getItem(AGENT_FILES_KEY)
      const agents = stored ? JSON.parse(stored) : []
      const idx = agents.findIndex((a: any) => a.id === agent.id)
      if (idx >= 0) agents[idx] = agent
      else agents.unshift(agent)
      localStorage.setItem(AGENT_FILES_KEY, JSON.stringify(agents))
      return { success: true }
    } catch (error) {
      console.error('保存智能体文件到 localStorage 失败:', error)
      return { success: false, error: String(error) }
    }
  }

  try {
    const freshRoot = await window.electronAPI!.loadAssetRoot()
    const side = assetRootToSide(freshRoot.success ? freshRoot.assetRoot : 'claude')
    const metadata = {
      name: agent.name,
      description: agent.description || '',
      // 不拿 haiku 兜底（同 saveAgentFilesToLocal）
      model: agent.model ?? '',
      color: agent.color || 'blue',
    }
    const mdContent = generateSubAgentMarkdown(metadata, agent.rawFrontmatter, agent.content || '', side)
    const saveResult = await window.electronAPI!.saveAgentFile(agent.name, mdContent)
    if (!saveResult.success) {
      console.error(`保存智能体文件 ${agent.name} 失败:`, saveResult.error)
      return { success: false, error: saveResult.error }
    }
    return {
      success: true,
      queued: saveResult.queued,
      timestamp: saveResult.timestamp,
      unchanged: !!saveResult.unchanged,
      referenceUnresolved: saveResult.referenceUnresolved,
      referenceIgnored: saveResult.referenceIgnored,
      referenceWarnings: saveResult.referenceWarnings,
    }
  } catch (error) {
    console.error('保存智能体文件失败:', error)
    return { success: false, error: String(error) }
  }
}

// 加载单个智能体文件
export const loadSingleAgentFileFromLocal = async (agentName: string): Promise<any | null> => {
  if (!isElectron()) {
    try {
      const data = localStorage.getItem(AGENT_FILES_KEY)
      if (!data) return null
      const agents = JSON.parse(data)
      return agents.find((a: any) => a.name === agentName) || null
    } catch { return null }
  }

  try {
    const contentResult = await window.electronAPI!.loadAgentFile(agentName)
    if (!contentResult.success || !contentResult.content) return null
    const { metadata, body } = parseSubAgentFrontmatter(contentResult.content)
    const freshRoot = await window.electronAPI!.loadAssetRoot()
    const side: Side = assetRootToSide(freshRoot.success ? freshRoot.assetRoot : 'claude')
    const view = composeAgentView(metadata, side)
    return {
      id: `agent-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: (view.shared.name as string) || agentName,
      type: 'sub-agent',
      description: (view.shared.description as string) || '',
      // 透传（同 loadAgentFilesFromLocal）
      model: (view.own.model as string) || '',
      color: (view.own.color as string) || 'blue',
      rawFrontmatter: metadata,
      content: body,
      createdAt: contentResult.mtime || new Date().toISOString(),
      updatedAt: contentResult.mtime || new Date().toISOString(),
    }
  } catch (error) {
    console.error('加载智能体文件失败:', error)
    return null
  }
}

// 加载单个技能文件
export const loadSingleSkillFileFromLocal = async (skillName: string): Promise<any | null> => {
  if (!isElectron()) {
    try {
      const data = localStorage.getItem(SKILL_FILES_KEY)
      if (!data) return null
      const skills = JSON.parse(data)
      return skills.find((s: any) => s.name === skillName) || null
    } catch { return null }
  }

  try {
    const contentResult = await window.electronAPI!.loadSkillFile(skillName)
    if (!contentResult.success || !contentResult.content) return null
    const { metadata, body } = parseSkillFrontmatter(contentResult.content)
    const scripts = await loadResourceList(skillName, 'scripts')
    const references = await loadResourceList(skillName, 'references')
    const examples = await loadResourceList(skillName, 'examples')
    return {
      id: `skill-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: metadata.name || skillName,
      type: 'skill',
      description: metadata.description || '',
      content: body,
      scripts,
      references,
      examples,
      createdAt: contentResult.mtime || new Date().toISOString(),
      updatedAt: contentResult.mtime || new Date().toISOString(),
    }
  } catch (error) {
    console.error('加载技能文件失败:', error)
    return null
  }
}

// 保存单个资源文件
export const saveSingleResourceFileToLocal = async (resource: any): Promise<AssetSaveOutcome> => {
  if (!isElectron()) {
    try {
      const stored = localStorage.getItem(RESOURCE_FILES_KEY)
      const resources = stored ? JSON.parse(stored) : []
      const idx = resources.findIndex((r: any) => r.id === resource.id)
      if (idx >= 0) resources[idx] = resource
      else resources.unshift(resource)
      localStorage.setItem(RESOURCE_FILES_KEY, JSON.stringify(resources))
      return { success: true }
    } catch (error) {
      console.error('保存资源文件到 localStorage 失败:', error)
      return { success: false, error: String(error) }
    }
  }

  try {
    const metadata = {
      id: resource.id,
      type: resource.type,
      description: resource.description,
    }
    const mdContent = generateMarkdownWithFrontmatter(metadata, resource.content || '')
    const saveResult = await window.electronAPI!.saveResourceFile(resource.name, mdContent)
    if (!saveResult.success) {
      console.error(`保存资源文件 ${resource.name} 失败:`, saveResult.error)
      return { success: false, error: saveResult.error }
    }
    return {
      success: true,
      queued: saveResult.queued,
      timestamp: saveResult.timestamp,
      unchanged: !!saveResult.unchanged,
      referenceUnresolved: saveResult.referenceUnresolved,
      referenceIgnored: saveResult.referenceIgnored,
      referenceWarnings: saveResult.referenceWarnings,
    }
  } catch (error) {
    console.error('保存资源文件失败:', error)
    return { success: false, error: String(error) }
  }
}

// 加载单个资源文件
export const loadSingleResourceFileFromLocal = async (resourceName: string): Promise<any | null> => {
  if (!isElectron()) {
    try {
      const data = localStorage.getItem(RESOURCE_FILES_KEY)
      if (!data) return null
      const resources = JSON.parse(data)
      return resources.find((r: any) => r.name === resourceName) || null
    } catch { return null }
  }

  try {
    const contentResult = await window.electronAPI!.loadResourceFile(resourceName)
    if (!contentResult.success || !contentResult.content) return null
    const { metadata, body } = parseFrontmatter(contentResult.content)
    return {
      id: metadata.id || `resource-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: resourceName,
      type: metadata.type || 'rule',
      description: metadata.description || '',
      content: body,
      createdAt: contentResult.mtime || new Date().toISOString(),
      updatedAt: contentResult.mtime || new Date().toISOString(),
    }
  } catch (error) {
    console.error('加载资源文件失败:', error)
    return null
  }
}

// 删除单个资源文件
export const deleteResourceFileFromLocal = async (name: string): Promise<boolean> => {
  if (!isElectron()) {
    return true
  }

  try {
    const result = await window.electronAPI!.deleteResourceFile(name)
    return result.success
  } catch (error) {
    console.error('删除资源文件失败:', error)
    return false
  }
}

// 加载单个节点文件
export const loadSingleNodeFileFromLocal = async (nodeName: string): Promise<any | null> => {
  if (!isElectron()) {
    try {
      const data = localStorage.getItem(NODE_FILES_KEY)
      if (!data) return null
      const nodes = JSON.parse(data)
      return nodes.find((n: any) => n.name === nodeName) || null
    } catch { return null }
  }

  try {
    const contentResult = await window.electronAPI!.loadNodeFile(nodeName)
    if (!contentResult.success || !contentResult.content) return null
    const node = parseNodeMarkdown(contentResult.content, `${nodeName}.md`)
    return {
      ...node,
      createdAt: contentResult.mtime || new Date().toISOString(),
      updatedAt: contentResult.mtime || new Date().toISOString(),
    }
  } catch (error) {
    console.error('加载节点文件失败:', error)
    return null
  }
}
