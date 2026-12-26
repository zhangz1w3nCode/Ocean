import { describe, expect, it } from 'vitest'
import { createSingleFlight } from './singleFlight'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('createSingleFlight', () => {
  it('并发调用共享同一个 Promise，只执行一次', async () => {
    const single = createSingleFlight<string>()
    const gate = deferred<string>()
    let runs = 0
    const run = () => { runs += 1; return gate.promise }

    const first = single(run)
    const second = single(run)
    expect(first).toBe(second)
    await Promise.resolve()
    expect(runs).toBe(1)

    gate.resolve('ok')
    await expect(first).resolves.toBe('ok')
    expect(runs).toBe(1)
  })

  it('force 请求会作废旧请求（旧 run 的 isCurrent 变为 false）', async () => {
    const single = createSingleFlight<string>()
    const oldGate = deferred<string>()
    const newGate = deferred<string>()
    let oldCurrent: boolean | null = null
    let newCurrent: boolean | null = null

    const oldLoad = single(async ({ isCurrent }) => {
      const value = await oldGate.promise
      oldCurrent = isCurrent()
      return value
    })
    const forced = single(async ({ isCurrent }) => {
      const value = await newGate.promise
      newCurrent = isCurrent()
      return value
    }, { force: true })

    expect(oldLoad).not.toBe(forced)
    newGate.resolve('new')
    await expect(forced).resolves.toBe('new')
    oldGate.resolve('old')
    await expect(oldLoad).resolves.toBe('old')

    expect(newCurrent).toBe(true)
    expect(oldCurrent).toBe(false)
  })

  it('请求完成后释放，下一次调用会重新执行', async () => {
    const single = createSingleFlight<number>()
    let runs = 0
    const run = async () => { runs += 1; return runs }
    await expect(single(run)).resolves.toBe(1)
    await expect(single(run)).resolves.toBe(2)
    expect(runs).toBe(2)
  })
})
