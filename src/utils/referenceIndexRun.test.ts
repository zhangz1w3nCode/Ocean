import { describe, expect, it, vi } from 'vitest'
import { executeReferenceInit, type ReferenceInitApi } from './referenceIndexRun'
import type { ReferenceInitResult } from '../types'

const NOW = '2026-12-28T06:32:10.000Z'

const makeApi = (overrides: Partial<ReferenceInitApi> = {}, settings: Record<string, unknown> | null = {}) => {
  const saved: Record<string, unknown>[] = []
  let current = settings
  const api: ReferenceInitApi = {
    loadGeneralSettings: async () => ({ success: true, settings: current }),
    saveGeneralSettings: async (next) => {
      saved.push(next)
      current = next
      return { success: true }
    },
    ...overrides,
  }
  return { api, saved, get current() { return current } }
}

describe('executeReferenceInit：counts → 四指标 + 落盘', () => {
  it('全部一致：done、四指标取真实 counts、写入 reference.index 且保留未知键', async () => {
    const { api, saved } = makeApi({}, {
      language: 'zh-CN',
      webServerEnabled: true,
      reference: { graphDepth: 3, other: 'keep' },
    })
    api.referenceInit = async () => ({
      success: true,
      data: { total: 10, counts: { upToDate: 7, queued: 2, pendingExists: 1, failed: 0 }, results: [] },
    })

    const out = await executeReferenceInit(api, 'zh-CN', NOW)
    expect(out.status).toBe('done')
    expect(out.counts).toEqual({ upToDate: 7, queued: 2, pendingExists: 1, failed: 0 })
    expect(out.lastRunAt).toBe(NOW)
    expect(out.errorSummary).toBeNull()
    expect(out.persisted).toBe(true)

    expect(saved).toHaveLength(1)
    expect(saved[0]).toEqual({
      language: 'zh-CN',
      webServerEnabled: true,
      reference: {
        graphDepth: 3,
        other: 'keep',
        index: { lastRunAt: NOW, counts: { upToDate: 7, queued: 2, pendingExists: 1, failed: 0 } },
      },
    })
  })

  it('部分失败：success=true 但 failed>0 → failed 态，ZH 摘要用首条 reason，指标照常落盘', async () => {
    const { api, saved } = makeApi()
    api.referenceInit = async () => ({
      success: true,
      data: {
        total: 3,
        counts: { upToDate: 1, queued: 1, pendingExists: 0, failed: 1 },
        results: [
          { kind: 'nodes', name: 'ok', action: 'up-to-date' },
          { kind: 'nodes', name: 'bad', action: 'failed', reason: '正文畸形：[[ 未闭合' },
        ],
      },
    })
    const out = await executeReferenceInit(api, 'zh-CN', NOW)
    expect(out.status).toBe('failed')
    expect(out.errorSummary).toBe('正文畸形：[[ 未闭合')
    expect(out.counts.failed).toBe(1)
    expect(saved).toHaveLength(1)
  })

  it('部分失败 + EN：摘要为英文计数，不含 CJK', async () => {
    const { api } = makeApi()
    api.referenceInit = async () => ({
      success: true,
      data: {
        total: 2,
        counts: { upToDate: 0, queued: 1, pendingExists: 0, failed: 1 },
        results: [{ kind: 'nodes', name: 'bad', action: 'failed', reason: '正文畸形' }],
      },
    })
    const out = await executeReferenceInit(api, 'en-US', NOW)
    expect(out.errorSummary).toBe('1 failed')
    expect(/[\u3400-\u9fff]/.test(out.errorSummary ?? '')).toBe(false)
  })
})

describe('executeReferenceInit：错误路径', () => {
  it('入口失败（未托管）：failed 态、不落盘、不覆盖上次运行', async () => {
    const { api, saved } = makeApi()
    api.referenceInit = async () => ({ success: false, error: '尚未开启资产托管（.ocean/.git 不存在）' })
    const out = await executeReferenceInit(api, 'zh-CN', NOW)
    expect(out.status).toBe('failed')
    expect(out.lastRunAt).toBeNull()
    expect(out.persisted).toBe(false)
    expect(out.errorSummary).toContain('尚未开启资产托管')
    expect(saved).toHaveLength(0)
  })

  it('入口失败 + EN：摘要英文且不含 CJK', async () => {
    const { api } = makeApi()
    api.referenceInit = async () => ({ success: false, error: '尚未开启资产托管' })
    const out = await executeReferenceInit(api, 'en-US', NOW)
    expect(out.errorSummary).toBe('Asset management is not enabled yet. Initialize asset management first.')
  })

  it('IPC 抛异常：failed 态，不抛出', async () => {
    const { api } = makeApi()
    api.referenceInit = () => Promise.reject(new Error('ipc broken'))
    const out = await executeReferenceInit(api, 'zh-CN', NOW)
    expect(out.status).toBe('failed')
    expect(out.errorSummary).toContain('初始化引用失败')
    expect(out.lastRunAt).toBeNull()
  })

  it('当前环境没有 referenceInit：failed 态 + 明确的英文/中文提示', async () => {
    const { api } = makeApi()
    const zh = await executeReferenceInit(api, 'zh-CN', NOW)
    const en = await executeReferenceInit(api, 'en-US', NOW)
    expect(zh.errorSummary).toBe('当前环境不支持初始化引用')
    expect(en.errorSummary).toBe('Reference initialization is not available in this environment.')
  })

  it('保存失败不影响结果展示：persisted=false 但状态与指标照常', async () => {
    const { api } = makeApi({
      saveGeneralSettings: async () => ({ success: false, error: 'disk full' }),
    })
    api.referenceInit = async () => ({
      success: true,
      data: { total: 1, counts: { upToDate: 1, queued: 0, pendingExists: 0, failed: 0 }, results: [] },
    })
    const out = await executeReferenceInit(api, 'zh-CN', NOW)
    expect(out.status).toBe('done')
    expect(out.persisted).toBe(false)
    expect(out.counts.upToDate).toBe(1)
  })

  it('读取设置抛异常也不阻断保存结果的展示', async () => {
    const { api } = makeApi({
      loadGeneralSettings: () => Promise.reject(new Error('read failed')),
    })
    api.referenceInit = async () => ({
      success: true,
      data: { total: 0, counts: { upToDate: 0, queued: 0, pendingExists: 0, failed: 0 }, results: [] },
    })
    const out = await executeReferenceInit(api, 'zh-CN', NOW)
    expect(out.status).toBe('done')
    expect(out.persisted).toBe(false)
  })
})

describe('executeReferenceInit：调用契约', () => {
  it('只调用一次 referenceInit，成功时只写一次 general.json', async () => {
    const { api } = makeApi()
    const init = vi.fn(async (): Promise<ReferenceInitResult> => ({
      success: true,
      data: { total: 0, counts: { upToDate: 0, queued: 0, pendingExists: 0, failed: 0 }, results: [] },
    }))
    api.referenceInit = init
    const save = vi.spyOn(api, 'saveGeneralSettings')
    await executeReferenceInit(api, 'zh-CN', NOW)
    expect(init).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
  })
})
