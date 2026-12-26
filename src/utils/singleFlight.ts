// 并发去重（single-flight）：
// 多个入口（App 启动计划 / 页面挂载 effect / 审核通过后的 reload）可能在同一时刻
// 请求同一份资产列表。这里让并发调用共享同一个 Promise，避免重复 IPC 与重复读盘；
// 调用结束后立即释放，因此「再次进入页面重新读盘」的既有语义不变。
//
// force=true（审核通过后的强制重载）会开启新一代请求：旧请求继续跑完，
// 但 run 里通过 `isCurrent()` 可以判断自己是否已被更新的请求取代，从而丢弃旧结果。
// 只比较 Promise 引用不够：旧请求的 set() 仍会在新请求之后执行并覆盖新内容。
export interface LoadOptions {
  force?: boolean
}

export interface LoadContext {
  /** 本次请求是否仍是最新的：被 force 请求取代后返回 false */
  isCurrent: () => boolean
}

export interface SingleFlight<T> {
  (run: (context: LoadContext) => Promise<T>, options?: LoadOptions): Promise<T>
  /** 作废所有进行中的请求（旧结果不会写入）；下一次调用会重新发起 */
  invalidate: () => void
}

export function createSingleFlight<T>(): SingleFlight<T> {
  let inFlight: Promise<T> | null = null
  let generation = 0

  const single = (run: (context: LoadContext) => Promise<T>, options: LoadOptions = {}): Promise<T> => {
    if (inFlight && !options.force) return inFlight
    const myGeneration = ++generation
    let started: Promise<T>
    try {
      // 保持「调用即发起」的时序：不额外插入 microtask
      started = Promise.resolve(run({ isCurrent: () => myGeneration === generation }))
    } catch (error) {
      started = Promise.reject(error)
    }
    const promise = started.finally(() => {
      if (inFlight === promise) inFlight = null
    })
    inFlight = promise
    return promise
  }

  return Object.assign(single, {
    invalidate: () => {
      // 只递增代际：正在飞的请求继续跑完，但 isCurrent() 会变为 false，结果被丢弃
      generation += 1
      inFlight = null
    },
  })
}
