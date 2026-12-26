import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listCodebases = vi.fn()
const originalWindow = (globalThis as unknown as { window?: unknown }).window

beforeEach(() => {
  listCodebases.mockReset()
  ;(globalThis as unknown as { window: unknown }).window = {
    process: { cwd: () => '/tmp/ocean-codebase-store-test' },
    require: (id: string) => {
      if (id === 'fs') return { existsSync: () => true }
      return { listCodebases }
    },
  }
})

afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as unknown as { window?: unknown }).window
  else (globalThis as unknown as { window: unknown }).window = originalWindow
})

describe('codebaseStore 加载失败语义', () => {
  it('IPC 失败不写 loadedAt/isLoaded，下一次仍可重试成功', async () => {
    const { useCodebaseStore } = await import('./codebaseStore')
    useCodebaseStore.getState().invalidate()
    useCodebaseStore.setState({ codebases: [], isLoaded: false, loadedAt: 0 })

    listCodebases.mockResolvedValueOnce({ success: false, error: 'boom' })
    await expect(useCodebaseStore.getState().loadCodebases()).resolves.toBe(false)
    expect(useCodebaseStore.getState().isLoaded).toBe(false)
    expect(useCodebaseStore.getState().loadedAt).toBe(0)

    listCodebases.mockResolvedValueOnce({
      success: true,
      codebases: [{ name: 'repo', source: 'local' }],
    })
    await expect(useCodebaseStore.getState().loadCodebases()).resolves.toBe(true)
    expect(useCodebaseStore.getState().isLoaded).toBe(true)
    expect(useCodebaseStore.getState().loadedAt).toBeGreaterThan(0)
    expect(useCodebaseStore.getState().codebases.map((item) => item.name)).toEqual(['repo'])
  })
})
