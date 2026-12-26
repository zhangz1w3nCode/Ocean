import { describe, expect, it } from 'vitest'
import { createAssetScheduler, type AssetKind } from './assetPrefetch'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const baseLoaders = (events: string[]): Record<AssetKind, () => Promise<unknown>> => ({
  nodes: async () => { events.push('nodes') },
  workflows: async () => { events.push('workflows') },
  resources: async () => { events.push('resources') },
  agents: async () => { events.push('agents') },
  knowledges: async () => { events.push('knowledges') },
  skills: async () => { events.push('skills') },
  codebases: async () => { events.push('codebases') },
})

describe('assetPrefetch 近期加载跳过', () => {
  it('页面自身刚加载过（loadedAt 新鲜）时，启动计划不再重复加载该 kind', async () => {
    const events: string[] = []
    const loaders = baseLoaders(events)
    const idle: Array<() => void> = []
    const scheduler = createAssetScheduler({
      loaders,
      loadReviewState: async () => {},
      scheduleIdle: (cb) => { idle.push(cb); return idle.length },
      cancelIdle: () => {},
      // 模拟页面 mount 刚刚加载过 agents
      loadedAt: { agents: () => Date.now() - 50 },
    })
    await scheduler.loadAssetNow('agents')
    scheduler.prefetchAssets(['agents'])
    for (let i = 0; i < 3 && idle.length > 0; i += 1) { idle.shift()?.(); await flush() }
    expect(events.filter((event) => event === 'agents')).toHaveLength(0)
    expect(scheduler.snapshot().done).toContain('agents')
  })
})

describe('assetPrefetch 运行中去重', () => {
  it('同 kind 运行中不会被再次入队（prefetch / loadAssetNow 都复用同一个 Promise）', async () => {
    const events: string[] = []
    const gate = deferred<void>()
    const loaders = baseLoaders(events)
    loaders.nodes = async () => { events.push('nodes:start'); await gate.promise; events.push('nodes:end') }
    const idle: Array<() => void> = []
    const scheduler = createAssetScheduler({
      loaders,
      loadReviewState: async () => {},
      scheduleIdle: (cb) => { idle.push(cb); return idle.length },
      cancelIdle: () => {},
    })

    const first = scheduler.loadAssetNow('nodes')
    await flush()
    expect(scheduler.snapshot().running).toContain('nodes')
    // 运行中再请求：复用同一个 Promise，不产生第二次加载
    const second = scheduler.loadAssetNow('nodes')
    scheduler.prefetchAssets(['nodes'])
    gate.resolve()
    await Promise.all([first, second])
    for (let i = 0; i < 5 && idle.length > 0; i += 1) {
      idle.shift()?.()
      await flush()
    }
    expect(events.filter((event) => event === 'nodes:start')).toHaveLength(1)
    expect(scheduler.snapshot().done).toContain('nodes')
    expect(scheduler.snapshot().running).not.toContain('nodes')
  })

  it('立即加载失败也会自动重排（不依赖 idle 预热路径）', async () => {
    const events: string[] = []
    const loaders = baseLoaders(events)
    let attempts = 0
    loaders.nodes = async () => {
      attempts += 1
      events.push(`nodes:${attempts}`)
      if (attempts === 1) throw new Error('boom')
    }
    const idle: Array<() => void> = []
    const scheduler = createAssetScheduler({
      loaders,
      loadReviewState: async () => {},
      scheduleIdle: (cb) => { idle.push(cb); return idle.length },
      cancelIdle: () => {},
    })
    await scheduler.loadAssetNow('nodes')
    expect(attempts).toBe(1)
    // 失败后 kind 会重新排队，并且必须已经安排了下一次调度（不能等 idle 预热）
    expect(scheduler.snapshot().queue).toContain('nodes')
    expect(idle.length).toBeGreaterThan(0)
    for (let i = 0; i < 6 && idle.length > 0; i += 1) {
      idle.shift()?.()
      await flush()
    }
    expect(attempts).toBe(2)
    expect(scheduler.snapshot().done).toContain('nodes')
  })

  it('失败后自动重排一次（每个 kind 最多一次）', async () => {
    const events: string[] = []
    let attempts = 0
    const loaders = baseLoaders(events)
    loaders.nodes = async () => {
      attempts += 1
      events.push(`nodes:${attempts}`)
      if (attempts === 1) throw new Error('boom')
    }
    const idle: Array<() => void> = []
    const scheduler = createAssetScheduler({
      loaders,
      loadReviewState: async () => {},
      scheduleIdle: (cb) => { idle.push(cb); return idle.length },
      cancelIdle: () => {},
    })
    scheduler.prefetchAssets(['nodes'])
    for (let i = 0; i < 6 && idle.length > 0; i += 1) {
      idle.shift()?.()
      await flush()
    }
    expect(events).toEqual(['nodes:1', 'nodes:2'])
    expect(scheduler.snapshot().done).toContain('nodes')
  })
})
