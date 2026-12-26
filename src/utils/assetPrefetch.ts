// 启动资产加载计划（渲染层）：
// 1) 当前页面需要的数据立即加载（页面组件自己也会 load，store 内的 single-flight 合并并发重复请求）
// 2) 当前页完成后才加载审核托管状态（保存提示文案 / 待审状态依赖它，且它的 git 子进程会阻塞主进程）
// 3) 其余页面资产在浏览器空闲时逐项预热，保证 @/% 引用弹窗数据完整，又不把主进程一次性塞满
//
// 顺序是严格串行的：立即加载、审核状态、空闲预热共用同一条 promise 链，
// 避免「当前页还没读完就开始预热」与「审核 git 状态与页面数据抢主进程」。
// 失败不会记为已完成：下一次 ensure/prefetch 会重试。
import type { PageType } from '../stores/appStore'

export type AssetKind = 'nodes' | 'workflows' | 'resources' | 'agents' | 'knowledges' | 'skills' | 'codebases'

const ALL_KINDS: AssetKind[] = ['agents', 'nodes', 'workflows', 'knowledges', 'resources', 'skills', 'codebases']

// 当前页面必需的数据：与页面自身 effect 的加载需求保持一致
export const PAGE_ASSETS: Record<PageType, AssetKind[]> = {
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

const defaultLoaders: Record<AssetKind, () => Promise<unknown>> = {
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

const scheduleIdleDefault = (cb: () => void): number => {
  if (typeof window === 'undefined') return setTimeout(cb, 0) as unknown as number
  const w = window as IdleWindow
  if (typeof w.requestIdleCallback === 'function') return w.requestIdleCallback(cb, { timeout: 1500 })
  return window.setTimeout(cb, 48)
}

const cancelIdleDefault = (handle: number): void => {
  if (typeof window === 'undefined') {
    clearTimeout(handle as unknown as ReturnType<typeof setTimeout>)
    return
  }
  const w = window as IdleWindow
  if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(handle)
  else window.clearTimeout(handle)
}

export interface AssetSchedulerDeps {
  loaders: Record<AssetKind, () => Promise<unknown>>
  loadReviewState: () => Promise<unknown>
  scheduleIdle?: (cb: () => void) => number
  cancelIdle?: (handle: number) => void
}

export interface AssetScheduler {
  loadAssetNow: (kind: AssetKind) => Promise<void>
  prefetchAssets: (kinds: AssetKind[]) => void
  ensurePageAssets: (page: PageType) => void
  scheduleStartupAssets: (page: PageType) => void
  reset: () => void
  snapshot: () => { done: AssetKind[]; queue: AssetKind[]; pending: AssetKind[]; generation: number }
}

export function createAssetScheduler(deps: AssetSchedulerDeps): AssetScheduler {
  const scheduleIdle = deps.scheduleIdle || scheduleIdleDefault
  const cancelIdle = deps.cancelIdle || cancelIdleDefault

  let done = new Set<AssetKind>()
  let queue: AssetKind[] = []
  let pending = new Set<AssetKind>()
  let idleHandle: number | null = null
  let generation = 0
  // 串行链：所有真实加载都挂在这条链上，保证 strict 顺序
  let chain: Promise<void> = Promise.resolve()

  const execute = async (kind: AssetKind, gen: number): Promise<boolean> => {
    try {
      await deps.loaders[kind]()
      // 项目 / 资产来源已切换：旧一代结果不记为完成（新一代会重新加载）
      if (gen === generation) done.add(kind)
      return true
    } catch (error) {
      // 不标记 done：瞬时失败允许下一次 ensure/prefetch 重试
      console.error(`加载资产列表失败（${kind}）:`, error)
      return false
    }
  }

  const enqueue = (kind: AssetKind, gen: number): Promise<boolean> => {
    const task = chain.then(() => {
      pending.delete(kind)
      return execute(kind, gen)
    })
    chain = task.then(() => undefined, () => undefined)
    pending.add(kind)
    return task
  }

  const schedulePump = (): void => {
    if (idleHandle !== null || queue.length === 0) return
    idleHandle = scheduleIdle(() => {
      idleHandle = null
      pumpOne()
    })
  }

  const pumpOne = (): void => {
    if (queue.length === 0) return
    const kind = queue.shift() as AssetKind
    const gen = generation
    void enqueue(kind, gen).finally(() => {
      if (gen !== generation) return
      schedulePump()
    })
  }

  const loadAssetNow = (kind: AssetKind): Promise<void> => {
    // 立即加载优先：从空闲队列里摘掉，并按调用顺序排进串行链
    queue = queue.filter((item) => item !== kind)
    return enqueue(kind, generation).then(() => undefined)
  }

  const prefetchAssets = (kinds: AssetKind[]): void => {
    for (const kind of kinds) {
      if (done.has(kind) || pending.has(kind) || queue.includes(kind)) continue
      queue.push(kind)
    }
    schedulePump()
  }

  const ensurePageAssets = (page: PageType): void => {
    for (const kind of PAGE_ASSETS[page] || []) {
      if (done.has(kind) || pending.has(kind) || queue.includes(kind)) continue
      void loadAssetNow(kind)
    }
  }

  const scheduleStartupAssets = (page: PageType): void => {
    const immediate = PAGE_ASSETS[page] || []
    const gen = generation
    const run = async () => {
      for (const kind of immediate) {
        if (gen !== generation) return
        if (done.has(kind)) continue
        await loadAssetNow(kind)
      }
      if (gen !== generation) return
      // 审核状态：保存提示（已入队/已保存）与托管状态依赖它。
      // 它的 git 子进程会阻塞主进程，必须等当前页数据落库后再跑。
      try {
        await deps.loadReviewState()
      } catch (error) {
        console.error('加载审核状态失败:', error)
      }
      if (gen !== generation) return
      prefetchAssets(ALL_KINDS.filter((kind) => !immediate.includes(kind)))
    }
    void run()
  }

  const reset = (): void => {
    generation += 1
    done = new Set()
    queue = []
    pending = new Set()
    if (idleHandle !== null) {
      cancelIdle(idleHandle)
      idleHandle = null
    }
  }

  return {
    loadAssetNow,
    prefetchAssets,
    ensurePageAssets,
    scheduleStartupAssets,
    reset,
    snapshot: () => ({ done: [...done], queue: [...queue], pending: [...pending], generation }),
  }
}

const loadReviewStateDefault = async (): Promise<unknown> => {
  const module = await import('../stores/reviewStore')
  return module.useReviewStore.getState().load()
}

const defaultScheduler = createAssetScheduler({
  loaders: defaultLoaders,
  loadReviewState: loadReviewStateDefault,
})

export const loadAssetNow = defaultScheduler.loadAssetNow
export const prefetchAssets = defaultScheduler.prefetchAssets
export const ensurePageAssets = defaultScheduler.ensurePageAssets
export const scheduleStartupAssets = defaultScheduler.scheduleStartupAssets
// 兼容既有调用名（App.tsx）
export const resetAssetPrefetch = defaultScheduler.reset
