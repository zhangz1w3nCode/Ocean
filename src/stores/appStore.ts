import { create } from 'zustand'
import { saveAppConfig } from '../utils/storage'
import { applyWorkflowEditorTarget, isSameWorkflowEditorTarget, type WorkflowEditorTarget } from '../utils/workflowSession'
import { useFlowEditorStore } from './flowEditorStore'
import { useWorkflowStore } from './workflowStore'
import type { AppConfig, AssetKind } from '../types'

export type PageType = 'project' | 'agents' | 'workflows' | 'nodes' | 'resources' | 'knowledges' | 'assets' | 'skills' | 'review' | 'settings' | 'tasks' | 'codebases'

// 工作流区域二级导航子页面
export type WorkflowSubPage = 'nodes' | 'workflows' | 'instances' | 'settings'

// 知识区域二级导航子页面
export type KnowledgeSubPage = 'library' | 'graph' | 'catalog'

// 资产区域二级导航子页面
export type AssetsSubPage = 'reference-graph' | 'settings'

// 审核区域二级导航子页面
export type ReviewSubPage = 'manage' | 'settings'

// 新建工作流的编辑会话：只有名称/描述，提交前不产生任何文件
export interface NewWorkflowSession {
  name: string
  description?: string
}

export interface AssetDetailRequest {
  id: number
  kind: AssetKind
  name: string
}

// 任务区域二级导航子页面
export type TaskSubPage = 'library'

// 代码库区域二级导航子页面
export type CodebaseSubPage = 'manage' | 'settings'

// 默认导航顺序
const DEFAULT_NAV_ORDER: PageType[] = ['agents', 'skills', 'knowledges', 'assets', 'workflows', 'review', 'tasks', 'codebases', 'resources', 'settings']

// 已下线的历史页面 id 归一到当前 PageType（用于迁移旧 sidebarNavOrder，保留用户原有排序位置）
const LEGACY_PAGE_IDS: Readonly<Record<string, PageType>> = {
  'reference-graph': 'assets',
}

let nextAssetDetailRequestId = 1

/**
 * 合并用户保存的导航顺序与默认顺序：
 * - 用户没改过顺序（仍是默认相对顺序）→ 直接返回默认顺序，新增项（如「审核」）落在约定位置
 * - 用户自定义过顺序 → 保留其顺序，新增项按默认顺序追加到末尾，由用户再拖动
 * 未知/已下线项一律丢弃。
 */
export function mergeNavOrder(saved: ReadonlyArray<PageType | string>, defaults: PageType[] = DEFAULT_NAV_ORDER): PageType[] {
  // 旧配置里的 reference-graph 归一为 assets，再按当前默认项去重校验
  const normalized = saved.map((id) => LEGACY_PAGE_IDS[id] ?? id)
  const deduped = Array.from(new Set(normalized))
  const valid = deduped.filter((id): id is PageType => defaults.includes(id as PageType))
  const missing = defaults.filter((id) => !valid.includes(id))
  if (missing.length === 0) return valid
  const knownDefaults = defaults.filter((id) => !missing.includes(id))
  const inDefaultOrder = valid.join('|') === knownDefaults.join('|')
  return inDefaultOrder ? [...defaults] : [...valid, ...missing]
}

interface AppState {
  currentPage: PageType
  setCurrentPage: (page: PageType) => void
  // 跨页面打开某条资产详情：由目标页面消费，保证六个详情弹窗继续沿用各自现有机制。
  assetDetailRequest: AssetDetailRequest | null
  requestAssetDetail: (kind: AssetKind, name: string) => void
  consumeAssetDetailRequest: (id: number) => void
  // 编辑器路由状态
  isEditing: boolean
  editingWorkflowId: string | null
  // 新建工作流的编辑会话（无磁盘文件）；与 editingWorkflowId 二选一
  editingNewWorkflow: NewWorkflowSession | null
  // 编辑会话标识：每次「开始会话 / 切换目标」自增，编辑器以它为 key 整体重建
  editorSessionKey: number
  startEditing: (workflowId?: string | null, newWorkflow?: NewWorkflowSession | null) => void
  stopEditing: () => void
  // 项目切换状态
  isSwitchingProject: boolean
  startSwitchingProject: () => void
  finishSwitchingProject: () => void
  // 侧边栏导航顺序
  sidebarNavOrder: PageType[]
  setSidebarNavOrder: (order: PageType[]) => void
  initSidebarNavOrder: (order: PageType[] | undefined) => void
  // 侧边栏折叠状态
  isSidebarCollapsed: boolean
  toggleSidebar: () => void
  initSidebarCollapsed: (collapsed?: boolean) => void
  // 工作流二级导航
  workflowSubPage: WorkflowSubPage
  setWorkflowSubPage: (page: WorkflowSubPage) => void
  // 知识二级导航
  knowledgeSubPage: KnowledgeSubPage
  setKnowledgeSubPage: (page: KnowledgeSubPage) => void
  // 资产二级导航
  assetsSubPage: AssetsSubPage
  setAssetsSubPage: (page: AssetsSubPage) => void
  // 审核二级导航
  reviewSubPage: ReviewSubPage
  setReviewSubPage: (page: ReviewSubPage) => void
  // 任务二级导航
  taskSubPage: TaskSubPage
  setTaskSubPage: (page: TaskSubPage) => void
  // 代码库二级导航
  codebaseSubPage: CodebaseSubPage
  setCodebaseSubPage: (page: CodebaseSubPage) => void
}

export const useAppStore = create<AppState>((set, get) => ({
  // 默认选中导航顺序的第一个页面
  currentPage: DEFAULT_NAV_ORDER[0],
  setCurrentPage: (page) => set({ currentPage: page }),
  assetDetailRequest: null,
  requestAssetDetail: (kind, name) => {
    const request: AssetDetailRequest = { id: nextAssetDetailRequestId++, kind, name }
    if (kind === 'nodes' || kind === 'workflows') {
      set({ assetDetailRequest: request, currentPage: 'workflows', workflowSubPage: kind })
      return
    }
    if (kind === 'knowledges') {
      set({ assetDetailRequest: request, currentPage: 'knowledges', knowledgeSubPage: 'library' })
      return
    }
    const page = kind === 'agents' || kind === 'resources' || kind === 'skills' ? kind : null
    if (!page) return
    set({ assetDetailRequest: request, currentPage: page })
  },
  consumeAssetDetailRequest: (id) => {
    if (get().assetDetailRequest?.id === id) set({ assetDetailRequest: null })
  },
  isEditing: false,
  editingWorkflowId: null,
  editingNewWorkflow: null,
  editorSessionKey: 0,
  startEditing: (workflowId, newWorkflow) => {
    // 工作流 ID 优先：切到已有工作流时不能带着上一条新建会话的名称/描述
    const target: WorkflowEditorTarget = {
      workflowId: workflowId || null,
      newWorkflow: workflowId ? null : (newWorkflow || null),
    }
    const state = get()
    const previous: WorkflowEditorTarget = {
      workflowId: state.editingWorkflowId,
      newWorkflow: state.editingNewWorkflow,
    }
    // 请求编辑另一条工作流（或会话尚未开始）时，立即按新目标重建画布会话：
    // 只替换 id、指望已挂载的编辑器自己重新初始化并不可靠，还会留下上一条会话的
    // initialSnapshot / history / selection。editorSessionKey 让编辑器整体重挂载。
    const startsNewSession = !state.isEditing || !isSameWorkflowEditorTarget(previous, target)
    if (startsNewSession) {
      applyWorkflowEditorTarget(useFlowEditorStore.getState(), useWorkflowStore.getState(), target)
    }
    set({
      isEditing: true,
      editingWorkflowId: target.workflowId,
      editingNewWorkflow: target.newWorkflow,
      editorSessionKey: state.editorSessionKey + (startsNewSession ? 1 : 0),
    })
  },
  stopEditing: () => set({ isEditing: false, editingWorkflowId: null, editingNewWorkflow: null }),
  isSwitchingProject: false,
  startSwitchingProject: () => set({ isSwitchingProject: true }),
  // 切换项目后，选中导航顺序的第一个页面（而非固定的智能体页面）
  finishSwitchingProject: () => {
    const { sidebarNavOrder } = get()
    const firstPage = sidebarNavOrder[0] || DEFAULT_NAV_ORDER[0]
    set({ isSwitchingProject: false, currentPage: firstPage })
  },
  sidebarNavOrder: DEFAULT_NAV_ORDER,
  setSidebarNavOrder: async (order) => {
    set({ sidebarNavOrder: order })
    // 获取当前AppConfig并更新sidebarNavOrder
    const { useProjectStore } = await import('./projectStore')
    const currentConfig = useProjectStore.getState().getAppConfig()
    if (currentConfig) {
      const newConfig: AppConfig = {
        ...currentConfig,
        sidebarNavOrder: order,
      }
      const success = await saveAppConfig(newConfig)
      if (!success) {
        console.error('保存侧边栏导航顺序失败')
      }
      // 更新projectStore中的appConfig
      useProjectStore.setState({ appConfig: newConfig })
    }
  },
  initSidebarNavOrder: (order) => {
    if (order && order.length > 0) {
      // 新增导航项（如「审核」）按默认顺序位置插入，保持 owner 约定的菜单顺序
      const mergedOrder = mergeNavOrder(order)
      set({ sidebarNavOrder: mergedOrder, currentPage: mergedOrder[0] })
    } else {
      set({ sidebarNavOrder: DEFAULT_NAV_ORDER, currentPage: DEFAULT_NAV_ORDER[0] })
    }
  },
  isSidebarCollapsed: false,
  toggleSidebar: async () => {
    const newCollapsed = !get().isSidebarCollapsed
    set({ isSidebarCollapsed: newCollapsed })
    const { useProjectStore } = await import('./projectStore')
    const currentConfig = useProjectStore.getState().getAppConfig()
    if (currentConfig) {
      const newConfig: AppConfig = {
        ...currentConfig,
        sidebarCollapsed: newCollapsed,
      }
      const success = await saveAppConfig(newConfig)
      if (!success) {
        console.error('保存侧边栏折叠状态失败')
      }
      useProjectStore.setState({ appConfig: newConfig })
    }
  },
  initSidebarCollapsed: (collapsed) => {
    set({ isSidebarCollapsed: !!collapsed })
  },
  // 工作流二级导航 - 默认展示工作流列表
  workflowSubPage: 'workflows',
  setWorkflowSubPage: (page) => set({ workflowSubPage: page }),
  // 知识二级导航 - 默认展示知识库
  knowledgeSubPage: 'library',
  setKnowledgeSubPage: (page) => set({ knowledgeSubPage: page }),
  // 资产二级导航 - 默认展示引用图
  assetsSubPage: 'reference-graph',
  setAssetsSubPage: (page) => set({ assetsSubPage: page }),
  // 审核二级导航 - 默认展示审核管理
  reviewSubPage: 'manage',
  setReviewSubPage: (page) => set({ reviewSubPage: page }),
  // 任务二级导航 - 默认展示任务库
  taskSubPage: 'library',
  setTaskSubPage: (page) => set({ taskSubPage: page }),
  // 代码库二级导航 - 默认展示管理页
  codebaseSubPage: 'manage',
  setCodebaseSubPage: (page) => set({ codebaseSubPage: page }),
}))
