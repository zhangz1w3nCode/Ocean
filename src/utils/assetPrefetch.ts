// 启动资产加载计划（渲染层）：
// - 当前页面需要的数据立即加载（页面组件自己也会 load，store 内的 single-flight 保证不重复请求）
// - 审核托管状态紧跟其后加载（保存提示文案 / 待审状态依赖它）
// - 其余页面资产在浏览器空闲时逐项预热，既保证 @/% 引用弹窗数据完整，
//   又不在启动瞬间把主进程塞满同步 fs（旧实现一次触发 8 类资产、约 1000 次 IPC）
import type { PageType } from '../stores/appStore'

export type AssetKind = 'nodes' | 'workflows' | 'resources' | 'agents' | 'knowledges' | 'skills' | 'codebases'

const ALL_KINDS: AssetKind[] = ['agents', 'nodes', 'workflows', 'knowledges', 'resources', 'skills', 'codebases']

// 当前页面必需的数据：与页面自身 effect 的加载需求保持一致
const PAGE_ASSETS: Record<PageType, AssetKind[]> = {
  project: [],
  agents: ['agents'],
  nodes: ['nodes'],
  workflows: ['workflows', 'nodes'],
  knowledges: ['knowledges'],
  skills: ['skills'],
  resources: ['resources'],
  codebases: ['codebases'],
  review: [],
  tasks: [],
  settings: [],
}

const loaders: Record<AssetKind, () => Promise<unknown>> = {
  nodes: async () => (await import('../stores/nodeStore')).useNodeStore.getState().loadNodeDefinitions(),
  workflows: async () => (await import('../stores/workflowStore')).useWorkflowStore.getState().loadWorkflows(),
  resources: async () => (await import('../stores/resourceStore')).useResourceStore.getState().loadResourceFiles(),
  agents: async () => (await import('../stores/agentStore')).useAgentStore.getState().loadAgentFiles(),
  knowledges: async () => (await import('../stores/knowledgeStore')).useKnowledgeStore.getState().loadKnowledgeFiles(),
  skills: async () => (await import('../stores/skillStore')).useSkillStore.getState().loadSkillFiles(),
  codebases: async () => (await import('../stores/codebaseStore')).useCodebaseStore.getState().loadCodebases(),
}

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
  cancelIdleCallback?: (handle: number) => void
}

const scheduleIdle = (cb: () => void): number => {
  const w = window as IdleWindow
  if (typeof w.requestIdleCallback === 'function') return w.requestIdleCallback(cb, { timeout: 1500 })
  return window.setTimeout(cb, 48)
}

const cancelIdle = (handle: number): void => {
  const w = window as IdleWindow
  if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(handle)
  else window.clearTimeout(handle)
}

let done = new Set<AssetKind>()
let queue: AssetKind[] = []
let running: AssetKind | null = null
let idleHandle: number | null = null
let generation = 0

const runLoader = (kind: AssetKind, gen: number): Promise<void> =>
  Promise.resolve()
    .then(() => loaders[kind]())
    .then(() => undefined)
    .catch((error) => {
      // 与旧实现一致：单个资产加载失败不阻断其它资产（store 内部已记录空列表/错误）
      console.error(`加载资产列表失败（${kind}）:`, error)
    })
    .finally(() => {
      if (gen === generation) done.add(kind)
    })

const pump = (): void => {
  idleHandle = null
  if (running || queue.length === 0) return
  const kind = queue.shift() as AssetKind
  running = kind
  const gen = generation
  void runLoader(kind, gen).finally(() => {
    if (gen !== generation) return
    running = null
    if (queue.length > 0) idleHandle = scheduleIdle(pump)
  })
}

// 立即加载（当前页 / 审核状态前置）
export const loadAssetNow = (kind: AssetKind): Promise<void> => {
  if (queue.includes(kind)) queue = queue.filter((item) => item !== kind)
  return runLoader(kind, generation)
}

// 空闲预热：按顺序一项一项加载，任意两次之间都会让出主线程
export const prefetchAssets = (kinds: AssetKind[]): void => {
  for (const kind of kinds) {
    if (done.has(kind) || running === kind || queue.includes(kind)) continue
    queue.push(kind)
  }
  if (queue.length > 0 && idleHandle === null && !running) idleHandle = scheduleIdle(pump)
}

// 项目 / 资产来源切换：清空已完成标记，允许按新来源重新预热
export const resetAssetPrefetch = (): void => {
  generation += 1
  done = new Set()
  queue = []
  running = null
  if (idleHandle !== null) {
    cancelIdle(idleHandle)
    idleHandle = null
  }
}

// 页面需要的数据：已经加载/正在加载/已排队时不再触发，
// 页面自身的 mount effect 仍会重新读盘（保持「切回页面刷新」的既有语义），
// 这里只负责补上「页面自己不加载、但全局 UI 需要」的那部分，避免多打一遍 IPC。
export const ensurePageAssets = (page: PageType): void => {
  for (const kind of PAGE_ASSETS[page] || []) {
    if (done.has(kind) || running === kind || queue.includes(kind)) continue
    void loadAssetNow(kind)
  }
}

// 启动计划：当前页立即加载 → 审核状态 → 其余资产空闲预热
export const scheduleStartupAssets = (page: PageType): void => {
  const immediate = PAGE_ASSETS[page] || []
  ensurePageAssets(page)
  // 审核状态：保存提示（已入队/已保存）与托管状态依赖它，必须在用户可能保存之前就绪
  void import('../stores/reviewStore')
    .then((m) => m.useReviewStore.getState().load())
    .catch((error) => { console.error('加载审核状态失败:', error) })
  prefetchAssets(ALL_KINDS.filter((kind) => !immediate.includes(kind)))
}
