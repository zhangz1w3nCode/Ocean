import { describe, expect, it, vi } from 'vitest'
import { createAssetScheduler, type AssetKind } from './assetPrefetch'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function makeScheduler(events: string[], loaders: Partial<Record<AssetKind, () => Promise<unknown>>> = {}) {
  const idleQueue: Array<() => void> = []
  const base: Record<AssetKind, () => Promise<unknown>> = {
    nodes: async () => { events.push('nodes') },
    workflows: async () => { events.push('workflows') },
    resources: async () => { events.push('resources') },
    agents: async () => { events.push('agents') },
    knowledges: async () => { events.push('knowledges') },
    skills: async () => { events.push('skills') },
    codebases: async () => { events.push('codebases') },
  }
  const scheduler = createAssetScheduler({
    loaders: { ...base, ...loaders },
    loadReviewState: async () => { events.push('review') },
    scheduleIdle: (cb) => { idleQueue.push(cb); return idleQueue.length },
    cancelIdle: () => {},
  })
  const drainIdle = async () => {
    // 空闲回调一次只跑一项，跑完会再排一个；这里循环清空
    for (let i = 0; i < 20 && idleQueue.length > 0; i += 1) {
      const cb = idleQueue.shift()
      cb?.()
      await flush()
    }
  }
  return { scheduler, drainIdle }
}

describe('assetPrefetch 调度顺序', () => {
  it('当前页 → 审核状态 → 空闲预热，严格串行', async () => {
    const events: string[] = []
    const { scheduler, drainIdle } = makeScheduler(events)
    scheduler.scheduleStartupAssets('agents')
    await flush()
    expect(events).toEqual(['agents', 'review'])

    await drainIdle()
    // 预热按 ALL_KINDS 顺序补齐剩余项（agents 已完成、不重复）
    expect(events.slice(0, 2)).toEqual(['agents', 'review'])
    // agents 只加载一次（已完成的不再被空闲预热带入）
    expect(events.filter((event) => event === 'agents')).toHaveLength(1)
    expect(new Set(events)).toEqual(new Set(['agents', 'review', 'nodes', 'workflows', 'knowledges', 'resources', 'skills', 'codebases']))
  })

  it('立即加载会在当前空闲项之后、下一项空闲预热之前执行', async () => {
    const events: string[] = []
    const gate = deferred<void>()
    const { scheduler, drainIdle } = makeScheduler(events, {
      nodes: async () => { events.push('nodes'); await gate.promise },
    })
    scheduler.loadAssetNow('nodes')
    scheduler.prefetchAssets(['workflows'])
    await flush()
    expect(events).toEqual(['nodes'])

    scheduler.loadAssetNow('agents') // 立即加载，应插到 workflows 之前
    gate.resolve()
    await flush()
    await drainIdle()
    expect(events.indexOf('agents')).toBeLessThan(events.indexOf('workflows'))
  })
})

describe('assetPrefetch reset', () => {
  it('reset 会同步调用 onReset（用于作废各 store 的 in-flight 请求）', async () => {
    const events: string[] = []
    const idleQueue: Array<() => void> = []
    let resetCalls = 0
    const scheduler = createAssetScheduler({
      loaders: {
        nodes: async () => {}, workflows: async () => {}, resources: async () => {}, agents: async () => {},
        knowledges: async () => {}, skills: async () => {}, codebases: async () => {},
      },
      loadReviewState: async () => {},
      scheduleIdle: (cb) => { idleQueue.push(cb); return idleQueue.length },
      cancelIdle: () => {},
      onReset: () => { resetCalls += 1; events.push('reset') },
    })
    scheduler.reset()
    expect(resetCalls).toBe(1)
    expect(scheduler.snapshot().generation).toBe(1)
  })
})

describe('assetPrefetch 失败处理', () => {
  it('失败不标记 done，下一次会重试', async () => {
    const events: string[] = []
    let calls = 0
    const { scheduler } = makeScheduler(events, {
      nodes: async () => {
        calls += 1
        if (calls === 1) throw new Error('boom')
        events.push('nodes:ok')
      },
    })

    await scheduler.loadAssetNow('nodes')
    expect(calls).toBe(1)
    expect(scheduler.snapshot().done).not.toContain('nodes')

    await scheduler.loadAssetNow('nodes')
    expect(calls).toBe(2)
    expect(scheduler.snapshot().done).toContain('nodes')
    expect(events).toContain('nodes:ok')
  })

  it('已完成的 kind 不会被空闲预热重复加载', async () => {
    const events: string[] = []
    const { scheduler, drainIdle } = makeScheduler(events)
    await scheduler.loadAssetNow('nodes')
    scheduler.prefetchAssets(['nodes'])
    await drainIdle()
    expect(events.filter((e) => e === 'nodes')).toHaveLength(1)
  })
})
