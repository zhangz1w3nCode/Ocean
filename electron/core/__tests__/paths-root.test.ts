import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolveRoot } from '../executor'

let root: string
let originalCwd: string

beforeEach(() => {
  originalCwd = process.cwd()
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-root-'))
  fs.mkdirSync(path.join(root, '.ocean', 'workflows'), { recursive: true })
})

afterEach(() => {
  process.chdir(originalCwd)
  fs.rmSync(root, { recursive: true, force: true })
})

describe('resolveRoot', () => {
  it('从项目子目录向上找到 .ocean/workflows', () => {
    const deep = path.join(root, 'a', 'b')
    fs.mkdirSync(deep, { recursive: true })
    process.chdir(deep)
    // resolveRoot 返回的是 process.cwd() 上溯到的目录，macOS 下 tmpdir 经 realpath 解析
    expect(resolveRoot()).toBe(fs.realpathSync(root))
  })

  it('显式 --root 原样返回，不做向上探测', () => {
    expect(resolveRoot(root)).toBe(root)
  })

  it('找不到 .ocean/workflows 时报新路径的错误信息', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-empty-'))
    try {
      process.chdir(empty)
      // 屏蔽 ~/.ocean/cli-root 回退，确保走到抛错分支
      const originalHome = process.env.HOME
      process.env.HOME = empty
      try {
        expect(() => resolveRoot()).toThrow('未找到 .ocean/workflows 目录')
      } finally {
        process.env.HOME = originalHome
      }
    } finally {
      process.chdir(originalCwd)
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })
})