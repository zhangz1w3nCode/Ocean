import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { referenceInit } from '../reference-init'
import {
  emptyReferenceInitCounts,
  referenceInitFailure,
  toReferenceInitIpcResult,
} from '../reference-init-result'
import type { ReferenceInitReport } from '../reference-init'

const roots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-reference-init-ipc-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const report = (patch: Partial<ReferenceInitReport>): ReferenceInitReport => ({
  schemaVersion: 1,
  success: true,
  total: 0,
  results: [],
  counts: emptyReferenceInitCounts(),
  ...patch,
})

describe('reference-init IPC 结果映射', () => {
  it('把 core 报告裁成 { success, data: { total, counts, results } }，不泄露 CLI 专用字段', () => {
    const out = toReferenceInitIpcResult(report({
      total: 6,
      counts: { upToDate: 1, queued: 2, pendingExists: 2, failed: 1 },
      results: [
        { kind: 'nodes', name: 'a', action: 'up-to-date' },
        { kind: 'skills', name: 's', action: 'queued', timestamp: '20261228-101010-000' },
        { kind: 'agents', name: 'g', action: 'pending-exists' },
        { kind: 'workflows', name: 'w', action: 'failed', reason: '正文畸形' },
      ],
      notManaged: false,
    }))
    expect(out).toEqual({
      success: true,
      data: {
        total: 6,
        counts: { upToDate: 1, queued: 2, pendingExists: 2, failed: 1 },
        results: [
          { kind: 'nodes', name: 'a', action: 'up-to-date' },
          { kind: 'skills', name: 's', action: 'queued', timestamp: '20261228-101010-000' },
          { kind: 'agents', name: 'g', action: 'pending-exists' },
          { kind: 'workflows', name: 'w', action: 'failed', reason: '正文畸形' },
        ],
      },
    })
    // schemaVersion / notManaged 是 CLI 机读字段，IPC 层不返回
    expect('schemaVersion' in out).toBe(false)
    expect('notManaged' in out).toBe(false)
    expect('error' in out).toBe(false)
  })

  it('counts 的四个键原样映射到四个指标（顺序由页面常量决定，这里只断言值）', () => {
    const out = toReferenceInitIpcResult(report({ counts: { upToDate: 7, queued: 0, pendingExists: 3, failed: 5 } }))
    expect(Object.keys(out.data!.counts)).toEqual(['upToDate', 'queued', 'pendingExists', 'failed'])
    expect(out.data!.counts).toEqual({ upToDate: 7, queued: 0, pendingExists: 3, failed: 5 })
  })

  it('边界输入按不可信处理：缺键 / 负数 / NaN / 非数组 results 一律兜底', () => {
    const out = toReferenceInitIpcResult({
      schemaVersion: 1,
      success: true,
      total: Number.NaN,
      results: null as unknown as ReferenceInitReport['results'],
      counts: { upToDate: -1, queued: Number.NaN, pendingExists: 2.9 } as unknown as ReferenceInitReport['counts'],
    })
    expect(out.data).toEqual({
      total: 0,
      counts: { upToDate: 0, queued: 0, pendingExists: 2, failed: 0 },
      results: [],
    })
  })

  it('入口级失败保留 error 文案且 data 为空账本（页面渲染失败态，不访问 undefined）', () => {
    const out = toReferenceInitIpcResult(report({
      success: false,
      error: '尚未开启资产托管',
      results: null as unknown as ReferenceInitReport['results'],
    }))
    expect(out.success).toBe(false)
    expect(out.error).toBe('尚未开启资产托管')
    expect(out.data).toEqual({
      total: 0,
      counts: { upToDate: 0, queued: 0, pendingExists: 0, failed: 0 },
      results: [],
    })
  })

  it('success=false 但没有 error 时补默认文案，避免页面显示空字符串', () => {
    const out = toReferenceInitIpcResult(report({ success: false }))
    expect(out.success).toBe(false)
    expect(out.error && out.error.length > 0).toBe(true)
  })

  it('异常兜底工厂返回同一形状', () => {
    expect(referenceInitFailure('boom')).toEqual({
      success: false,
      data: { total: 0, counts: { upToDate: 0, queued: 0, pendingExists: 0, failed: 0 }, results: [] },
      error: 'boom',
    })
  })
})

describe('reference-init 错误路径（真实 core，未托管项目）', () => {
  it('未托管 root 走 success=false + notManaged，经 IPC 映射后 error 透传且 data 全 0', () => {
    const root = tmpRoot()
    const raw = referenceInit(root)
    expect(raw.success).toBe(false)
    expect(raw.notManaged).toBe(true)

    const out = toReferenceInitIpcResult(raw)
    expect(out.success).toBe(false)
    expect(out.error).toContain('尚未开启资产托管')
    expect(out.data!.counts).toEqual({ upToDate: 0, queued: 0, pendingExists: 0, failed: 0 })
    expect(out.data!.results).toEqual([])
  })
})
