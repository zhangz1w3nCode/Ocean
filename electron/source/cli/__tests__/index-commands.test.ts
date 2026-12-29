import { describe, expect, it } from 'vitest'
import { parseSearchContext, parseSearchTop } from '../assetSearch'
import { parseAutoSyncInterval } from '../index'
import { UsageError } from '../common'

describe('CLI index/search argument parsing', () => {
  it('parses search paging like knowledge search', () => {
    expect(parseSearchTop(undefined)).toBe(5)
    expect(parseSearchContext(undefined)).toBe(2)
    expect(parseSearchTop('20')).toBe(20)
    expect(parseSearchContext('0')).toBe(0)
  })

  it('rejects non-integer or out-of-range paging values', () => {
    expect(() => parseSearchTop('1.5')).toThrow(UsageError)
    expect(() => parseSearchTop('201')).toThrow(UsageError)
    expect(() => parseSearchContext('-1')).toThrow(UsageError)
    expect(() => parseSearchContext(true)).toThrow(UsageError)
  })

  it('parses auto sync interval and rejects invalid minutes', () => {
    expect(parseAutoSyncInterval(undefined)).toBeUndefined()
    expect(parseAutoSyncInterval('5')).toBe(5)
    expect(parseAutoSyncInterval('60')).toBe(60)
    expect(() => parseAutoSyncInterval('0')).toThrow(UsageError)
    expect(() => parseAutoSyncInterval('1.5')).toThrow(UsageError)
    expect(() => parseAutoSyncInterval(true)).toThrow(UsageError)
  })
})
