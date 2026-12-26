// 启动资产加载计划（渲染层）：
// 1) 当前页面需要的数据立即加载（页面组件自己也会 load，store 内的 single-flight 合并并发重复请求）
// 2) 当前页完成后才加载审核托管状态（保存提示文案 / 待审状态依赖它，且它的 git 子进程会阻塞主进程）
// 3) 其余页面资产在浏览器空闲时逐项预热，保证 @/% 引用弹窗数据完整，又不把主进程一次性塞满
//
// 顺序是严格串行的：立即加载、审核状态、空闲预热共用同一条 promise 链，
// 避免「当前页还没读完就开始预热」与「审核 git 状态与页面数据抢主进程」。
// 失败不会记为已完成：下一次 ensure/prefetch 会重试。
import type { PageType } from '../stores/appStore'
// 静态引入：reviewStore 已在启动 app-core chunk 里（appStore/审核提示链），不增加启动字节；
// 静态引入还能让 reset() 同步作废 review 的 in-flight 请求（顺序确定，不依赖动态 import 的时序）。
import { useReviewStore } from '../stores/reviewStore'
import { useAgentStore } from '../stores/agentStore'
import { useNodeStore } from '../stores/nodeStore'
import { useResourceStore } from '../stores/resourceStore'
import { useKnowledgeStore } from '../stores/knowledgeStore'
import { useSkillStore } from '../stores/skillStore'
import { useWorkflowStore } from '../stores/workflowStore'
import { useCodebaseStore } from '../stores/codebaseStore'

export type AssetKind = 'nodes' | 'workflows' | 'resources' | 'agents' | 'knowledges' | 'skills' | 'codebases'

const ALL_KINDS: AssetKind[] = ['agents', 'nodes', 'workflows', 'knowledges', 'resources', 'skills', 'codebases']

// 当前页面必需的数据：与页面自身 effect 的加载需求保持一致
export const PAGE_ASSETS: Record<PageType, AssetKind[]> = {
  project: [],
  agents: ['agents'],
  nodes: ['nodes'],
  workflows: ['workflows', 'nodes'],
  knowledges: ['knowledges'],
  'reference-graph': ['agents', 'nodes', 'resources', 'knowledges', 'skills', 'workflows'],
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

export interface ReviewLoadOptions {
  /** reset（项目/资产来源切换）后必须 force：否则会复用上一个项目 in-flight 的 review load */
  force?: boolean
}

export interface AssetSchedulerDeps {
  loaders: Record<AssetKind, () => Promise<unknown>>
  loadReviewState: (options?: ReviewLoadOptions) => Promise<unknown>
  scheduleIdle?: (cb: () => void) => number
  cancelIdle?: (handle: number) => void
  /** 代际切换（reset）时同步调用：用于作废正在飞、属于旧项目/旧资产来源的请求 */
  onReset?: () => void
  /** 各资产最近一次成功加载时间（ms epoch）；启动计划据此跳过页面自身刚加载过的 kind */
  loadedAt?: Partial<Record<AssetKind, () => number>>
}

export interface AssetScheduler {
  loadAssetNow: (kind: AssetKind) => Promise<void>
  prefetchAssets: (kinds: AssetKind[]) => void
  ensurePageAssets: (page: PageType) => void
  scheduleStartupAssets: (page: PageType) => void
  reset: () => void
  snapshot: () => { done: AssetKind[]; queue: AssetKind[]; pending: AssetKind[]; running: AssetKind[]; generation: number }
}

export function createAssetScheduler(deps: AssetSchedulerDeps): AssetScheduler {
  const scheduleIdle = deps.scheduleIdle || scheduleIdleDefault
  const cancelIdle = deps.cancelIdle || cancelIdleDefault
  const RECENT_LOAD_SKIP_MS = 1500
  const defaultLoadedAt: Record<AssetKind, () => number> = {
    agents: () => useAgentStore.getState().loadedAt,
    nodes: () => useNodeStore.getState().loadedAt,
    resources: () => useResourceStore.getState().loadedAt,
    knowledges: () => useKnowledgeStore.getState().loadedAt,
    skills: () => useSkillStore.getState().loadedAt,
    workflows: () => useWorkflowStore.getState().loadedAt,
    codebases: () => useCodebaseStore.getState().loadedAt,
  }
  const loadedAt = { ...defaultLoadedAt, ...(deps.loadedAt || {}) }
  const isRecentlyLoaded = (kind: AssetKind): boolean => {
    const at = loadedAt[kind]()
    return at > 0 && Date.now() - at < RECENT_LOAD_SKIP_MS
  }
  const onReset = deps.onReset || (() => {
    // 项目/资产来源切换：作废 review + 7 个资产 store 的 in-flight 请求，
    // 否则旧项目的结果仍会写回全局 store（旧数据可见风险）。
    useReviewStore.getState().invalidate()
    useAgentStore.getState().invalidate()
    useNodeStore.getState().invalidate()
    useResourceStore.getState().invalidate()
    useKnowledgeStore.getState().invalidate()
    useSkillStore.getState().invalidate()
    useWorkflowStore.getState().invalidate()
    useCodebaseStore.getState().invalidate()
  })

  let done = new Set<AssetKind>()
  let queue: AssetKind[] = []
  // 已入队、尚未开始执行
  let pending = new Set<AssetKind>()
  // 已开始执行（含运行中）：同一个 kind 在完成前不允许再入队，调用方拿到同一个 Promise
  let tasks = new Map<AssetKind, Promise<boolean>>()
  let retries = new Map<AssetKind, number>()
  // 失败后自动再排一次（每个 kind 一次），避免一次瞬时失败让 @/% 引用长期缺类
  const MAX_AUTO_RETRIES = 1
  let idleHandle: number | null = null
  let generation = 0
  // 串行链：所有真实加载都挂在这条链上，保证 strict 顺序
  let chain: Promise<void> = Promise.resolve()

  const execute = async (kind: AssetKind, gen: number): Promise<boolean> => {
    try {
      await deps.loaders[kind]()
      // 项目 / 资产来源已切换：旧一代结果不记为完成（新一代会重新加载）
      if (gen === generation) {
        done.add(kind)
        retries.delete(kind)
      }
      return true
    } catch (error) {
      // 不标记 done：瞬时失败允许下一次 ensure/prefetch 重试；这里再自动排一次
      console.error(`加载资产列表失败（${kind}）:`, error)
      if (gen === generation) {
        const used = retries.get(kind) ?? 0
        if (used < MAX_AUTO_RETRIES && !queue.includes(kind)) {
          retries.set(kind, used + 1)
          queue.push(kind)
        }
      }
      return false
    }
  }

  const enqueue = (kind: AssetKind, gen: number): Promise<boolean> => {
    const existing = tasks.get(kind)
    if (existing) return existing
    const runTask = chain.then(() => {
      pending.delete(kind)
      return execute(kind, gen)
    })
    const task = runTask.finally(() => {
      if (tasks.get(kind) === task) tasks.delete(kind)
      // 立即加载失败会把 kind 重新排进 queue；这里统一兜底调度，
      // 否则只有 idle 预热路径会重排，页面切换触发的 immediate load 永远不重试。
      if (gen === generation && queue.length > 0) schedulePump()
    })
    tasks.set(kind, task)
    pending.add(kind)
    chain = runTask.then(() => undefined, () => undefined)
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
    // 已经在跑：直接复用同一个 Promise，不再排第二次
    const running = tasks.get(kind)
    if (running) return running.then(() => undefined)
    // 页面自身刚加载过（<=1.5s）：启动计划不再重复读盘（P1-2：当前页只加载一次）
    if (isRecentlyLoaded(kind)) {
      done.add(kind)
      queue = queue.filter((item) => item !== kind)
      return Promise.resolve()
    }
    // 立即加载优先：从空闲队列里摘掉，并按调用顺序排进串行链
    queue = queue.filter((item) => item !== kind)
    return enqueue(kind, generation).then(() => undefined)
  }

  const prefetchAssets = (kinds: AssetKind[]): void => {
    for (const kind of kinds) {
      if (done.has(kind) || tasks.has(kind) || pending.has(kind) || queue.includes(kind)) continue
      if (isRecentlyLoaded(kind)) {
        done.add(kind)
        continue
      }
      queue.push(kind)
    }
    schedulePump()
  }

  const ensurePageAssets = (page: PageType): void => {
    for (const kind of PAGE_ASSETS[page] || []) {
      if (done.has(kind) || tasks.has(kind) || pending.has(kind) || queue.includes(kind)) continue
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
      // reset 之后（项目/资产来源切换）必须 force：否则会复用上一个项目 in-flight 的 Promise，
      // 旧项目的 status/pending 会被写回（审核复核 repro: review-reset-race）。
      try {
        await deps.loadReviewState({ force: gen > 0 })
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
    // 旧一代的运行中任务继续跑完，但不再被登记（其结果也不会写 done）
    tasks = new Map()
    retries = new Map()
    // 新一代任务不复用旧 chain：旧任务仍在旧链上跑完，但其结果已被 store 代际丢弃
    chain = Promise.resolve()
    if (idleHandle !== null) {
      cancelIdle(idleHandle)
      idleHandle = null
    }
    // 同步作废旧项目/旧资产来源的 review 请求：即使调用方随后没有 force，也不会复用旧 Promise
    try {
      onReset()
    } catch (error) {
      console.error('作废旧审核请求失败:', error)
    }
  }

  return {
    loadAssetNow,
    prefetchAssets,
    ensurePageAssets,
    scheduleStartupAssets,
    reset,
    snapshot: () => ({ done: [...done], queue: [...queue], pending: [...pending], running: [...tasks.keys()], generation }),
  }
}

const loadReviewStateDefault = async (options?: ReviewLoadOptions): Promise<unknown> =>
  useReviewStore.getState().load({ force: options?.force })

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
