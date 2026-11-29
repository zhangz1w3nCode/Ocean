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
  it('从项目子目录向上找到 .ocean', () => {
    const deep = path.join(root, 'a', 'b')
    fs.mkdirSync(deep, { recursive: true })
    process.chdir(deep)
    // resolveRoot 返回的是 process.cwd() 上溯到的目录，macOS 下 tmpdir 经 realpath 解析
    expect(resolveRoot()).toBe(fs.realpathSync(root))
  })

  it('显式 --root 原样返回，不做向上探测', () => {
    expect(resolveRoot(root)).toBe(root)
  })

  it('cwd 有 .ocean 但没有 workflows 子目录时，仍然认 cwd 为项目根', () => {
    // 回归保护：此前只认 .ocean/workflows，导致「只有知识库」的项目在 cwd 下被判定失败
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-nokwf-'))
    fs.mkdirSync(path.join(proj, '.ocean', 'knowledges'), { recursive: true })
    // HOME 必须指向**另一个**空目录：把 HOME 设成 proj 会触发「HOME 不算项目根」的排除规则
    const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-nohome-'))
    const originalHome = process.env.HOME
    process.env.HOME = emptyHome
    try {
      process.chdir(proj)
      expect(resolveRoot()).toBe(fs.realpathSync(proj))
    } finally {
      process.env.HOME = originalHome
      process.chdir(originalCwd)
      fs.rmSync(proj, { recursive: true, force: true })
      fs.rmSync(emptyHome, { recursive: true, force: true })
    }
  })

  it('cwd 自身有 .ocean 时优先用它，不再向上找祖先项目', () => {
    const inner = path.join(root, 'inner')
    fs.mkdirSync(path.join(inner, '.ocean', 'nodes'), { recursive: true })
    process.chdir(inner)
    expect(resolveRoot()).toBe(fs.realpathSync(inner))
  })

  it('找不到 .ocean 时报错信息', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-empty-'))
    try {
      process.chdir(empty)
      // 屏蔽 ~/.ocean/cli-root 回退，确保走到抛错分支
      const originalHome = process.env.HOME
      process.env.HOME = empty
      try {
        expect(() => resolveRoot()).toThrow('未找到 .ocean 目录')
      } finally {
        process.env.HOME = originalHome
      }
    } finally {
      process.chdir(originalCwd)
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('resolveRoot 的 ~/.ocean/cli-root 回退探针', () => {
  let fakeHome: string
  let realHome: string | undefined

  function restoreHome() {
    if (realHome === undefined) delete process.env.HOME
    else process.env.HOME = realHome
  }

  beforeEach(() => {
    realHome = process.env.HOME
    fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-home-'))
    fs.mkdirSync(path.join(fakeHome, '.ocean'), { recursive: true })
    process.env.HOME = fakeHome
  })

  afterEach(() => {
    restoreHome()
    fs.rmSync(fakeHome, { recursive: true, force: true })
  })

  it('cwd 上溯找不到时，回退到 cli-root 记录的项目根', () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cliroot-'))
    fs.mkdirSync(path.join(projectRoot, '.ocean', 'workflows'), { recursive: true })
    fs.writeFileSync(path.join(fakeHome, '.ocean', 'cli-root'), projectRoot, 'utf-8')

    const unrelated = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-unrelated-'))
    try {
      process.chdir(unrelated)
      expect(resolveRoot()).toBe(projectRoot)
    } finally {
      process.chdir(originalCwd)
      fs.rmSync(projectRoot, { recursive: true, force: true })
      fs.rmSync(unrelated, { recursive: true, force: true })
    }
  })

  it('cli-root 记录的项目根没有 .ocean 时抛错（旧版 .workflows 不被认）', () => {
    const staleRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cliroot-stale-'))
    // 只放旧版目录，证明探针不会再认旧路径
    fs.mkdirSync(path.join(staleRoot, '.workflows'), { recursive: true })
    fs.writeFileSync(path.join(fakeHome, '.ocean', 'cli-root'), staleRoot, 'utf-8')

    const unrelated = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-unrelated2-'))
    try {
      process.chdir(unrelated)
      expect(() => resolveRoot()).toThrow('未找到 .ocean 目录')
    } finally {
      process.chdir(originalCwd)
      fs.rmSync(staleRoot, { recursive: true, force: true })
      fs.rmSync(unrelated, { recursive: true, force: true })
    }
  })

  it('$HOME/.ocean 是全局配置目录，不被当作项目根', () => {
    // 在 HOME 的子目录执行：上溯会碰到 fakeHome/.ocean，必须排除并继续回退到 cli-root
    const sub = path.join(fakeHome, 'work', 'sub')
    fs.mkdirSync(sub, { recursive: true })
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-real-'))
    fs.mkdirSync(path.join(projectRoot, '.ocean', 'knowledges'), { recursive: true })
    fs.writeFileSync(path.join(fakeHome, '.ocean', 'cli-root'), projectRoot, 'utf-8')

    try {
      process.chdir(sub)
      expect(resolveRoot()).toBe(projectRoot)
    } finally {
      process.chdir(originalCwd)
      fs.rmSync(projectRoot, { recursive: true, force: true })
    }
  })
})