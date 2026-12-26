import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'

/**
 * ocean-cli 安装 / 探测回归（临时目录模拟，不触碰真实系统路径）：
 * - 软链安装
 * - 识别并替换旧 ocean.js shell wrapper
 * - 不删除非 Ocean 的同名文件
 * - check 的 working 判定只认 `--version --json`（不再因为 stderr 非空就置 true）
 */

const require = createRequire(import.meta.url)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cliInstall = require('../../cli-install.cjs') as {
  installCli: (o: any) => any
  checkCliInstalled: (o: any) => any
  classifyExistingFile: (target: string, appBinaryPath?: string) => any
}

const tmpDirs: string[] = []
const mkTmp = (prefix: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(d)
  return d
}

const writeExecutable = (filePath: string, content: string) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
  fs.chmodSync(filePath, 0o755)
}

const VERSION_JSON_BIN = '#!/bin/sh\nprintf \'{"version":"0.0.18"}\\n\'\n'

let home: string
let binSource: string
beforeEach(() => {
  home = mkTmp('ocean-cliinstall-home-')
  binSource = path.join(mkTmp('ocean-cliinstall-src-'), 'ocean')
  writeExecutable(binSource, VERSION_JSON_BIN)
})
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('installCli 安装链路（临时目录）', () => {
  it('软链安装到首个可写候选目录', () => {
    const dir1 = path.join(mkTmp('ocean-cliinstall-cand-'), 'bin1')
    const dir2 = path.join(mkTmp('ocean-cliinstall-cand-'), 'bin2')
    const r = cliInstall.installCli({ homeDir: home, binaryPath: binSource, candidateDirs: [dir1, dir2] })
    expect(r.success).toBe(true)
    expect(r.method).toBe('symlink')
    expect(r.path).toBe(path.join(dir1, 'ocean'))
    expect(fs.lstatSync(r.path).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(r.path)).toBe(binSource)
    // 探测走同一份软链，应能读到版本
    const st = cliInstall.checkCliInstalled({ homeDir: home, usePathLookup: false, candidatePaths: [r.path] })
    expect(st).toMatchObject({ installed: true, working: true, version: '0.0.18' })
  })

  it('识别并替换旧的 ocean.js shell wrapper', () => {
    const cand = path.join(mkTmp('ocean-cliinstall-mig-'), 'bin')
    const target = path.join(cand, 'ocean')
    writeExecutable(target, '#!/bin/sh\nexec "/usr/bin/node" "/somewhere/cli/bin/ocean.js" "$@"\n')
    // 迁移前：被判定为 Ocean 旧 wrapper
    expect(cliInstall.classifyExistingFile(target, binSource).owned).toBe(true)
    const r = cliInstall.installCli({ homeDir: home, binaryPath: binSource, candidateDirs: [cand] })
    expect(r.success).toBe(true)
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(target)).toBe(binSource)
  })

  it('不删除非 Ocean 的同名文件，自动跳到下一个候选目录', () => {
    const cand1 = path.join(mkTmp('ocean-cliinstall-foreign-'), 'bin1')
    const cand2 = path.join(mkTmp('ocean-cliinstall-foreign-'), 'bin2')
    const foreign = path.join(cand1, 'ocean')
    fs.mkdirSync(cand1, { recursive: true })
    fs.writeFileSync(foreign, 'this is some other tool named ocean\nnot a wrapper\n')
    const before = fs.readFileSync(foreign, 'utf-8')
    const r = cliInstall.installCli({ homeDir: home, binaryPath: binSource, candidateDirs: [cand1, cand2] })
    expect(r.success).toBe(true)
    expect(r.path).toBe(path.join(cand2, 'ocean'))
    expect(r.skipped.length).toBe(1)
    // 非 Ocean 文件内容原样保留
    expect(fs.readFileSync(foreign, 'utf-8')).toBe(before)
  })

  it('所有候选都被非 Ocean 文件占用时失败且不破坏原文件', () => {
    const cand1 = path.join(mkTmp('ocean-cliinstall-blocked-'), 'bin1')
    const foreign = path.join(cand1, 'ocean')
    fs.mkdirSync(cand1, { recursive: true })
    fs.writeFileSync(foreign, '#!/bin/sh\necho another ocean\n')
    const before = fs.readFileSync(foreign, 'utf-8')
    const r = cliInstall.installCli({ homeDir: home, binaryPath: binSource, candidateDirs: [cand1] })
    expect(r.success).toBe(false)
    expect(fs.readFileSync(foreign, 'utf-8')).toBe(before)
  })

  it('软链失败时复制兜底，并回传原因', () => {
    const cand = path.join(mkTmp('ocean-cliinstall-copy-'), 'bin')
    const fsCjs = require('node:fs') as typeof fs
    const originalSymlink = fsCjs.symlinkSync
    ;(fsCjs as any).symlinkSync = () => {
      const e: any = new Error('simulated EPERM')
      e.code = 'EPERM'
      throw e
    }
    try {
      const r = cliInstall.installCli({ homeDir: home, binaryPath: binSource, candidateDirs: [cand] })
      expect(r.success).toBe(true)
      expect(r.method).toBe('copy')
      expect(String(r.reason)).toContain('EPERM')
      expect(fs.lstatSync(r.path).isSymbolicLink()).toBe(false)
      expect(fs.readFileSync(r.path)).toEqual(fs.readFileSync(binSource))
      expect(fs.statSync(r.path).mode & 0o777).toBe(0o755)
    } finally {
      ;(fsCjs as any).symlinkSync = originalSymlink
    }
  })
})

describe('checkCliInstalled working 判定（--version --json 契约）', () => {
  it('退出码非 0 且 stderr 非空 -> working=false（旧实现会误判 true）', () => {
    const p = path.join(mkTmp('ocean-cliprobe-bad-'), 'ocean')
    writeExecutable(p, '#!/bin/sh\necho "wrapper started but failed" 1>&2\nexit 1\n')
    const st = cliInstall.checkCliInstalled({ usePathLookup: false, candidatePaths: [p] })
    expect(st.installed).toBe(true)
    expect(st.working).toBe(false)
    expect(st.version).toBe(null)
  })

  it('stderr 有噪声但 stdout 是合法 --version --json -> working=true', () => {
    const p = path.join(mkTmp('ocean-cliprobe-ok-'), 'ocean')
    writeExecutable(p, '#!/bin/sh\necho "noise" 1>&2\nprintf \'{"version":"1.2.3"}\\n\'\n')
    const st = cliInstall.checkCliInstalled({ usePathLookup: false, candidatePaths: [p] })
    expect(st).toMatchObject({ installed: true, working: true, version: '1.2.3' })
  })

  it('输出不是合法 JSON -> working=false', () => {
    const p = path.join(mkTmp('ocean-cliprobe-nojson-'), 'ocean')
    writeExecutable(p, '#!/bin/sh\necho "ocean 1.2.3"\n')
    const st = cliInstall.checkCliInstalled({ usePathLookup: false, candidatePaths: [p] })
    expect(st.installed).toBe(true)
    expect(st.working).toBe(false)
  })

  it('未安装 -> installed=false working=false', () => {
    const p = path.join(mkTmp('ocean-cliprobe-missing-'), 'ocean')
    const st = cliInstall.checkCliInstalled({ usePathLookup: false, candidatePaths: [p] })
    expect(st).toMatchObject({ installed: false, working: false, version: null })
  })
})
