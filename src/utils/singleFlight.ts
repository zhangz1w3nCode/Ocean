// 并发去重（single-flight）：
// 多个入口（App 启动计划 / 页面挂载 effect / 审核通过后的 reload）可能在同一时刻
// 请求同一份资产列表。这里让并发调用共享同一个 Promise，避免重复 IPC 与重复读盘；
// 调用结束后立即释放，因此「再次进入页面重新读盘」的既有语义不变。
// force=true 用于审核通过后的强制重载：即使有一份请求在飞行中，也发起新请求。
export interface LoadOptions {
  force?: boolean
}

export function createSingleFlight<T>() {
  let inFlight: Promise<T> | null = null

  return (run: () => Promise<T>, options: LoadOptions = {}): Promise<T> => {
    if (inFlight && !options.force) return inFlight
    const promise = run().finally(() => {
      if (inFlight === promise) inFlight = null
    })
    inFlight = promise
    return promise
  }
}
