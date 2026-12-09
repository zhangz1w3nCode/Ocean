import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  isAssetKind,
  isDirKind,
  normalizeAssetName,
  reviewQueueEntryDir,
  liveAssetPath,
  nextTimestamp,
} from '../review-paths'

describe('review-paths', () => {
  it('识别六类资产类型', () => {
    expect(isAssetKind('nodes')).toBe(true)
    expect(isAssetKind('tasks')).toBe(false)
    expect(isDirKind('skills')).toBe(true)
    expect(isDirKind('nodes')).toBe(false)
  })

  it('规范化资产名：去扩展名、拒绝越界路径', () => {
    expect(normalizeAssetName('巡检.md')).toBe('巡检')
    expect(normalizeAssetName('entities/foo.md')).toBe('entities/foo')
    expect(normalizeAssetName('../etc/passwd')).toBeNull()
    expect(normalizeAssetName('/abs/path')).toBeNull()
    expect(normalizeAssetName('a\\b')).toBeNull()
    expect(normalizeAssetName('   ')).toBeNull()
  })

  it('队列与线上路径', () => {
    const root = '/tmp/ocean'
    expect(reviewQueueEntryDir(root, 'nodes', '巡检', '1733901234567'))
      .toBe('/tmp/ocean/.ocean/reviewQueue/nodes/巡检/1733901234567')
    expect(liveAssetPath(root, 'nodes', '巡检')).toBe('/tmp/ocean/.ocean/nodes/巡检.md')
    expect(liveAssetPath(root, 'skills', 'code-review')).toBe('/tmp/ocean/.ocean/skills/code-review')
  })

  it('同一毫秒内时间戳递增避让', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rv-ts-'))
    fs.mkdirSync(path.join(dir, '1000'))
    expect(nextTimestamp(dir, 1000)).toBe('1001')
    expect(nextTimestamp(dir, 1000)).toBe('1002')
  })
})