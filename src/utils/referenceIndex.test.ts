import { describe, expect, it } from 'vitest'
import {
  formatLastRunAt,
  mergeReferenceIndexSetting,
  parseReferenceIndexSetting,
  referenceIndexMetrics,
} from './referenceIndex'
import { summarizeReferenceInitError } from './referenceIndexCopy'

const counts = { upToDate: 3, queued: 4, pendingExists: 5, failed: 1 }

describe('counts → 四指标', () => {
  it('顺序固定为 已一致 / 新增待审 / 已在队列 / 失败，值与 counts 一一对应', () => {
    expect(referenceIndexMetrics(counts)).toEqual([
      { key: 'upToDate', value: 3 },
      { key: 'queued', value: 4 },
      { key: 'pendingExists', value: 5 },
      { key: 'failed', value: 1 },
    ])
  })

  it('负数 / NaN / 小数统一收敛为非负整数', () => {
    const messy = { upToDate: -2, queued: Number.NaN, pendingExists: 2.7, failed: Number.POSITIVE_INFINITY }
    expect(referenceIndexMetrics(messy)).toEqual([
      { key: 'upToDate', value: 0 },
      { key: 'queued', value: 0 },
      { key: 'pendingExists', value: 2 },
      { key: 'failed', value: 0 },
    ])
  })
})

describe('reference.index 读写的键保留（与 language 共存）', () => {
  const index = { lastRunAt: '2026-12-28T06:32:10.000Z', counts }

  it('写入只覆盖 reference.index，language / webServerEnabled / reference.graphDepth 原样保留', () => {
    const before = {
      language: 'en-US',
      webServerEnabled: true,
      reference: { graphDepth: 2, other: 'keep' },
      unrelated: { nested: [1, 2, 3] },
    }
    const after = mergeReferenceIndexSetting(before, index)
    expect(after).toEqual({
      language: 'en-US',
      webServerEnabled: true,
      reference: { graphDepth: 2, other: 'keep', index: { lastRunAt: index.lastRunAt, counts } },
      unrelated: { nested: [1, 2, 3] },
    })
    // 输入对象不被就地修改
    expect((before.reference as Record<string, unknown>).index).toBeUndefined()
  })

  it('空设置 / null / 非对象都能安全生成 reference.index', () => {
    for (const before of [null, undefined, {}, 'broken' as unknown]) {
      expect(mergeReferenceIndexSetting(before, index)).toEqual({
        reference: { index: { lastRunAt: index.lastRunAt, counts } },
      })
    }
  })

  it('reference 不是对象时整体替换为只含 index 的对象（没有可保留的兄弟键）', () => {
    expect(mergeReferenceIndexSetting({ reference: 'oops', language: 'zh-CN' }, index)).toEqual({
      reference: { index: { lastRunAt: index.lastRunAt, counts } },
      language: 'zh-CN',
    })
  })

  it('写入后可被自己读回（round-trip）', () => {
    const after = mergeReferenceIndexSetting({ language: 'en-US' }, index)
    expect(parseReferenceIndexSetting(after)).toEqual({
      lastRunAt: '2026-12-28T06:32:10.000Z',
      counts,
    })
  })
})

describe('reference.index 解析的容错', () => {
  it('缺文件内容 / 缺 reference / 缺 index / 畸形时间一律返回 null（按从未运行显示）', () => {
    expect(parseReferenceIndexSetting(null)).toBeNull()
    expect(parseReferenceIndexSetting({})).toBeNull()
    expect(parseReferenceIndexSetting({ reference: { graphDepth: 2 } })).toBeNull()
    expect(parseReferenceIndexSetting({ reference: { index: { counts } } })).toBeNull()
    expect(parseReferenceIndexSetting({ reference: { index: { lastRunAt: 'not-a-date', counts } } })).toBeNull()
  })

  it('counts 缺键补 0，负数收敛为 0', () => {
    const parsed = parseReferenceIndexSetting({
      reference: { index: { lastRunAt: '2026-12-28T06:32:10.000Z', counts: { upToDate: 2, failed: -1 } } },
    })
    expect(parsed).toEqual({
      lastRunAt: '2026-12-28T06:32:10.000Z',
      counts: { upToDate: 2, queued: 0, pendingExists: 0, failed: 0 },
    })
  })
})

describe('上次运行时间格式', () => {
  it('格式固定 yyyy-mm-dd hh:mm（本地时区，无语言相关文案）', () => {
    const text = formatLastRunAt(new Date(2026, 0, 5, 7, 8).toISOString())
    expect(text).toBe('2026-01-05 07:08')
  })

  it('非法时间返回 null', () => {
    expect(formatLastRunAt('nope')).toBeNull()
  })
})

describe('错误摘要（EN 零中文）', () => {
  it('ZH 直接使用 core 原文', () => {
    const raw = '尚未开启资产托管（.ocean/.git 不存在）；请先运行 ocean review init 再补齐引用'
    expect(summarizeReferenceInitError(raw, 'zh-CN')).toBe(raw)
  })

  it('EN 输出英文摘要，已知三类入口错误都有对应英文', () => {
    const zhRaw = [
      '尚未开启资产托管（.ocean/.git 不存在）；请先运行 ocean review init 再补齐引用',
      '资产托管仓库不可用，无法补齐引用: boom',
      '无法读取托管分支 HEAD: boom',
      '其它未知错误',
    ]
    const out = zhRaw.map((raw) => summarizeReferenceInitError(raw, 'en-US'))
    expect(out).toEqual([
      'Asset management is not enabled yet. Initialize asset management first.',
      'The asset management repository is unavailable, so references cannot be filled.',
      'The managed branch HEAD cannot be read, so references cannot be filled.',
      'Reference initialization failed',
    ])
    for (const text of out) expect(/[\u3400-\u9fff]/.test(text)).toBe(false)
  })
})
