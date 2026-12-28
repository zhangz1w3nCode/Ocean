import { describe, expect, it, beforeEach, afterEach, beforeAll } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import * as crypto from 'node:crypto'
import {
  canInstallCli,
  getCliPathHint,
  getCliStatusText,
  isCliUsable,
  type CliTranslate,
} from '../../../src/utils/cliStatus'
import i18n, { initI18n } from '../../../src/i18n'

/**
 * ocean-cli 安装 / 探测回归（临时目录模拟，不触碰真实系统路径）：
 * - 软链安装
 * - 识别并替换旧 ocean.js shell wrapper
 * - 不删除非 Ocean 的同名文件
 * - check 的 working 判定只认 `--version --json`（不再因为 stderr 非空就置 true）
 */

// 状态文案已迁到 i18n 资源：用真实 zh-CN 资源断言 UI 语义
let t: CliTranslate
beforeAll(async () => {
  await initI18n('zh-CN')
  t = (key, options) => i18n.t(key, { ns: 'settings', ...(options ?? {}) })
})

const require = createRequire(import.meta.url)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cliInstall = require('../../cli-install.cjs') as {
  installCli: (o: any) => any
  checkCliInstalled: (o: any) => any
  classifyExistingFile: (target: string, options?: any) => any
  validatePath: (target: string, options?: any) => any
  findCommandOnPath: (name: string, pathEnv?: string, options?: any) => string | null
  restoreCliOnAppPath: (o: any) => any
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
let emptyShell: string
let originalPath: string | undefined
let originalShell: string | undefined
beforeEach(() => {
  originalPath = process.env.PATH
  originalShell = process.env.SHELL
  home = mkTmp('ocean-cliinstall-home-')
  binSource = path.join(mkTmp('ocean-cliinstall-src-'), 'ocean')
  writeExecutable(binSource, VERSION_JSON_BIN)
  emptyShell = path.join(mkTmp('ocean-cliinstall-shell-empty-'), 'shell')
  writeExecutable(emptyShell, '#!/bin/sh\nexit 0\n')
  process.env.SHELL = emptyShell
})
afterEach(() => {
  if (originalPath === undefined) delete process.env.PATH
  else process.env.PATH = originalPath
  if (originalShell === undefined) delete process.env.SHELL
  else process.env.SHELL = originalShell
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('installCli 安装链路（临时目录）', () => {
  it('软链安装到首个可写候选目录', async () => {
    const dir1 = path.join(mkTmp('ocean-cliinstall-cand-'), 'bin1')
    const dir2 = path.join(mkTmp('ocean-cliinstall-cand-'), 'bin2')
    const r = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [dir1, dir2],
      usePathLookup: false,
    })
    expect(r.success).toBe(true)
    expect(r.method).toBe('symlink')
    expect(r.path).toBe(path.join(dir1, 'ocean'))
    expect(fs.lstatSync(r.path).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(r.path)).toBe(binSource)
    // 探测走同一份软链，应能读到版本
    const st = await cliInstall.checkCliInstalled({ homeDir: home, usePathLookup: false, candidatePaths: [r.path] })
    expect(st).toMatchObject({ installed: true, working: true, version: '0.0.18' })
  })

  it('识别并替换旧的 ocean.js shell wrapper', () => {
    const cand = path.join(mkTmp('ocean-cliinstall-mig-'), 'bin')
    const target = path.join(cand, 'ocean')
    writeExecutable(
      target,
      '#!/bin/sh\nexec "/usr/bin/node" "/Applications/Ocean.app/Contents/Resources/cli/bin/ocean.js" "$@"\n',
    )
    // 迁移前：被判定为 Ocean 旧 wrapper
    expect(cliInstall.classifyExistingFile(target).owned).toBe(true)
    const r = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [cand],
      usePathLookup: false,
    })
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
    const r = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [cand1, cand2],
      usePathLookup: false,
    })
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
    const r = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [cand1],
      usePathLookup: false,
    })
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
      const r = cliInstall.installCli({
        homeDir: home,
        binaryPath: binSource,
        candidateDirs: [cand],
        usePathLookup: false,
      })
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

  it('PATH 首位旧 wrapper、次位可写目录 -> 原位替换首位后再执行清理', async () => {
    const firstDir = path.join(mkTmp('ocean-cliinstall-path-first-'), 'bin')
    const secondDir = path.join(mkTmp('ocean-cliinstall-path-second-'), 'bin')
    const first = path.join(firstDir, 'ocean')
    fs.mkdirSync(secondDir, { recursive: true })
    writeExecutable(
      first,
      '#!/bin/sh\nexec "/usr/bin/node" "/Applications/Ocean.app/Contents/Resources/cli/bin/ocean.js" "$@"\n',
    )

    const pathEnv = [firstDir, secondDir].join(path.delimiter)
    const r = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [firstDir, secondDir],
      pathEnv,
    })

    expect(r).toMatchObject({
      success: true,
      path: first,
      method: 'symlink',
      appPath: true,
    })
    expect(fs.lstatSync(first).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(first)).toBe(binSource)
    expect(fs.readFileSync(first, 'utf-8')).toBe(VERSION_JSON_BIN)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv,
      candidatePaths: [first, path.join(secondDir, 'ocean')],
      appVersion: '0.0.18',
    })
    expect(st).toMatchObject({
      installed: true,
      working: true,
      cliVersion: '0.0.18',
      appVersion: '0.0.18',
      commandPath: first,
      shellPath: false,
      appPath: true,
    })
  })

  it('安装后清理其它候选位置的 Ocean 旧 wrapper，但保留非 Ocean 同名文件', () => {
    const installDir = path.join(mkTmp('ocean-cliinstall-clean-install-'), 'bin')
    const staleDir = path.join(mkTmp('ocean-cliinstall-clean-stale-'), 'bin')
    const foreignDir = path.join(mkTmp('ocean-cliinstall-clean-foreign-'), 'bin')
    const stale = path.join(staleDir, 'ocean')
    const foreign = path.join(foreignDir, 'ocean')
    writeExecutable(
      stale,
      '#!/bin/sh\nexec "/usr/bin/node" "/Applications/Ocean.app/Contents/Resources/cli/bin/ocean.js" "$@"\n',
    )
    fs.mkdirSync(foreignDir, { recursive: true })
    fs.writeFileSync(foreign, '#!/bin/sh\necho another ocean\n')

    // staleDir 故意不放进 PATH：安装点落在 installDir，同时仍需清理 staleDir 的 Ocean 旧产物。
    const r = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [installDir, staleDir, foreignDir],
      pathEnv: installDir,
    })

    expect(r.success).toBe(true)
    expect(r.path).toBe(path.join(installDir, 'ocean'))
    // 先断言真实清理效果，再断言新字段；这样该用例在旧实现上会先暴露“未清理”而不是 undefined。
    expect(fs.existsSync(stale)).toBe(false)
    expect(fs.readFileSync(foreign, 'utf-8')).toBe('#!/bin/sh\necho another ocean\n')
    expect(r.appPath).toBe(true)
    expect(r.cleaned).toEqual([{ path: stale, kind: 'legacy-wrapper' }])
  })

  it('launchd PATH + 登录 shell 可见：shellPath=true、appPath=false 仍可用且 UI 不要求重装', async () => {
    const launchdPath = '/usr/bin:/bin:/usr/sbin:/sbin'
    const homebrewDir = path.join(mkTmp('ocean-cliinstall-launchd-'), 'opt', 'homebrew', 'bin')
    process.env.PATH = launchdPath

    const installed = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [homebrewDir],
      pathEnv: launchdPath,
      usePathLookup: false,
    })
    expect(installed.success).toBe(true)
    expect(installed.path).toBe(path.join(homebrewDir, 'ocean'))
    expect(installed.appPath).toBe(true)

    // 安装后 App 的 PATH 已前置安装目录；用 node 子进程（与 bashTool 一样继承 env）验证解析。
    expect(process.env.PATH?.split(path.delimiter)[0]).toBe(homebrewDir)
    const child = spawnSync(process.execPath, [
      '-e',
      "process.stdout.write(require('node:child_process').execFileSync('ocean', ['--version', '--json'], { encoding: 'utf8' }))",
    ], { encoding: 'utf-8', env: process.env })
    expect(child.status).toBe(0)
    expect(JSON.parse(child.stdout)).toEqual({ version: '0.0.18' })

    // 还原为 launchd PATH，模拟“登录 shell 能看到、App 初始 PATH 看不到”的独立探测口径。
    process.env.PATH = launchdPath
    const loginShell = path.join(mkTmp('ocean-cliinstall-shell-found-'), 'shell')
    writeExecutable(loginShell, `#!/bin/sh\nprintf '%s\\n' '${installed.path}'\n`)
    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: launchdPath,
      candidatePaths: [installed.path],
      shellExecutable: loginShell,
    })

    expect(st).toMatchObject({
      installed: true,
      working: true,
      commandPath: installed.path,
      shellPath: true,
      appPath: false,
    })
    expect(isCliUsable(st)).toBe(true)
    expect(getCliStatusText(st, t)).toBe('已安装且可用')
    expect(getCliStatusText(st, t)).not.toContain('重新安装')
    expect(canInstallCli(st)).toBe(false)
  })

  it('App 启动时从已知安装点恢复 PATH 前置注入', () => {
    const launchdPath = '/usr/bin:/bin:/usr/sbin:/sbin'
    const installDir = path.join(mkTmp('ocean-cliinstall-restore-'), 'bin')
    const installed = path.join(installDir, 'ocean')
    writeExecutable(installed, VERSION_JSON_BIN)
    process.env.PATH = launchdPath

    const restored = cliInstall.restoreCliOnAppPath({
      homeDir: home,
      pathEnv: launchdPath,
      candidatePaths: [installed],
    })

    expect(restored).toEqual({ path: installed, dir: installDir })
    expect(process.env.PATH?.split(path.delimiter)[0]).toBe(installDir)
  })
})

describe('checkCliInstalled working 判定（--version --json 契约）', () => {
  it.each([126, 127])('PATH 首位坏 wrapper（exit %i）、次位好软链 -> working=false 且 commandPath=首位', async (exitCode) => {
    const badDir = path.join(mkTmp('ocean-cliprobe-path-bad-'), 'bin')
    const goodDir = path.join(mkTmp('ocean-cliprobe-path-good-'), 'bin')
    const bad = path.join(badDir, 'ocean')
    const good = path.join(goodDir, 'ocean')
    writeExecutable(bad, `#!/bin/sh\necho "broken wrapper" 1>&2\nexit ${exitCode}\n`)
    fs.mkdirSync(goodDir, { recursive: true })
    fs.symlinkSync(binSource, good)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: [badDir, goodDir].join(path.delimiter),
      candidatePaths: [bad, good],
    })

    expect(st).toMatchObject({
      installed: true,
      working: false,
      version: null,
      cliVersion: null,
      commandPath: bad,
      shellPath: false,
      appPath: true,
    })
    expect(String(st.error)).toContain('broken wrapper')
  })

  it('PATH 找不到时回退候选扫描，并标记 shellPath/appPath=false', async () => {
    const goodDir = path.join(mkTmp('ocean-cliprobe-offpath-'), 'bin')
    const emptyDir = mkTmp('ocean-cliprobe-empty-path-')
    const good = path.join(goodDir, 'ocean')
    writeExecutable(good, VERSION_JSON_BIN)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: emptyDir,
      candidatePaths: [good],
      appVersion: '2.0.0',
    })

    expect(st).toMatchObject({
      installed: true,
      working: true,
      version: '0.0.18',
      cliVersion: '0.0.18',
      appVersion: '2.0.0',
      commandPath: good,
      shellPath: false,
      appPath: false,
    })
  })

  it('登录 shell 探测为空但 App PATH 可见时退化为 appPath，仍判定可用', async () => {
    const goodDir = path.join(mkTmp('ocean-cliprobe-app-path-'), 'bin')
    const good = path.join(goodDir, 'ocean')
    writeExecutable(good, VERSION_JSON_BIN)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: goodDir,
      candidatePaths: [good],
      shellExecutable: emptyShell,
    })

    expect(st).toMatchObject({
      installed: true,
      working: true,
      commandPath: good,
      shellPath: false,
      appPath: true,
    })
    expect(isCliUsable(st)).toBe(true)
    expect(getCliPathHint(st, t)).toBe(
      `已安装到 ${good}，未检测到 shell 内置命令，可手动把该目录加入 PATH`,
    )
  })

  it('-ilc 失败后改用 -lc，仍能拿到登录 shell 的命令路径', async () => {
    const good = path.join(mkTmp('ocean-cliprobe-shell-retry-'), 'ocean')
    writeExecutable(good, VERSION_JSON_BIN)
    const retryShell = path.join(mkTmp('ocean-cliprobe-shell-retry-script-'), 'shell')
    writeExecutable(
      retryShell,
      `#!/bin/sh\nif [ "$1" = "-ilc" ]; then exit 1; fi\nprintf '%s\\n' '${good}'\n`,
    )

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: mkTmp('ocean-cliprobe-shell-retry-path-'),
      candidatePaths: [good],
      shellExecutable: retryShell,
    })

    expect(st).toMatchObject({
      installed: true,
      working: true,
      commandPath: good,
      shellPath: true,
      appPath: false,
    })
  })

  it('登录 shell 为空且 appPath 不可见时，working 仍按候选真实执行结果判定', async () => {
    const good = path.join(mkTmp('ocean-cliprobe-shell-miss-'), 'ocean')
    const emptyPath = mkTmp('ocean-cliprobe-shell-miss-path-')
    writeExecutable(good, VERSION_JSON_BIN)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: emptyPath,
      candidatePaths: [good],
      shellExecutable: emptyShell,
    })

    expect(st).toMatchObject({
      installed: true,
      working: true,
      commandPath: good,
      shellPath: false,
      appPath: false,
    })
  })

  it('退出码非 0 且 stderr 非空 -> working=false（旧实现会误判 true）', async () => {
    const p = path.join(mkTmp('ocean-cliprobe-bad-'), 'ocean')
    writeExecutable(p, '#!/bin/sh\necho "wrapper started but failed" 1>&2\nexit 1\n')
    const st = await cliInstall.checkCliInstalled({ usePathLookup: false, candidatePaths: [p] })
    expect(st.installed).toBe(true)
    expect(st.working).toBe(false)
    expect(st.version).toBe(null)
  })

  it('stderr 有噪声但 stdout 是合法 --version --json -> working=true', async () => {
    const p = path.join(mkTmp('ocean-cliprobe-ok-'), 'ocean')
    writeExecutable(p, '#!/bin/sh\necho "noise" 1>&2\nprintf \'{"version":"1.2.3"}\\n\'\n')
    const st = await cliInstall.checkCliInstalled({ usePathLookup: false, candidatePaths: [p] })
    expect(st).toMatchObject({ installed: true, working: true, version: '1.2.3' })
  })

  it('输出不是合法 JSON -> working=false', async () => {
    const p = path.join(mkTmp('ocean-cliprobe-nojson-'), 'ocean')
    writeExecutable(p, '#!/bin/sh\necho "ocean 1.2.3"\n')
    const st = await cliInstall.checkCliInstalled({ usePathLookup: false, candidatePaths: [p] })
    expect(st.installed).toBe(true)
    expect(st.working).toBe(false)
  })

  it('未安装 -> installed=false working=false', async () => {
    const p = path.join(mkTmp('ocean-cliprobe-missing-'), 'ocean')
    const st = await cliInstall.checkCliInstalled({ usePathLookup: false, candidatePaths: [p] })
    expect(st).toMatchObject({ installed: false, working: false, version: null })
  })

  it('alias 场景：SHELL 输出 "ocean: aliased to ..." 时 shellState=unknown，working 仍按真实执行结果判定', async () => {
    const goodDir = path.join(mkTmp('ocean-cliprobe-alias-'), 'bin')
    const good = path.join(goodDir, 'ocean')
    writeExecutable(good, VERSION_JSON_BIN)
    const aliasShell = path.join(mkTmp('ocean-cliprobe-alias-shell-'), 'shell')
    writeExecutable(aliasShell, `#!/bin/sh\nprintf '%s\n' 'ocean: aliased to /usr/bin/true'\n`)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: goodDir,
      candidatePaths: [good],
      shellExecutable: aliasShell,
    })

    // alias 输出不是绝对路径，只能标记 unknown，绝不能把真实可用的 CLI 判成不可用。
    expect(st).toMatchObject({
      installed: true,
      working: true,
      version: '0.0.18',
      commandPath: good,
      appPath: true,
      shellPath: false,
      shellState: 'unknown',
    })
    expect(st.shellPathReason).toBe('alias-or-nonpath')
    expect(isCliUsable(st)).toBe(true)
  })

  it('挂起 SHELL（sleep 60）时 2.5s 内返回，主流程先完成且 working 正确', async () => {
    const goodDir = path.join(mkTmp('ocean-cliprobe-hang-'), 'bin')
    const good = path.join(goodDir, 'ocean')
    const marker = path.join(mkTmp('ocean-cliprobe-hang-marker-'), 'probed')
    // 主流程真实执行的二进制先落标记，证明已解析路径的探测没有被挂起的 shell 阻塞。
    writeExecutable(good, `#!/bin/sh\nprintf 'probed' > '${marker}'\nprintf '{"version":"0.0.18"}\n'`)
    const hangShell = path.join(mkTmp('ocean-cliprobe-hang-shell-'), 'shell')
    writeExecutable(hangShell, '#!/bin/sh\nexec sleep 60\n')

    const startedAt = Date.now()
    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: goodDir,
      candidatePaths: [good],
      shellExecutable: hangShell,
      shellTimeoutMs: 2000,
    })
    const elapsed = Date.now() - startedAt

    expect(elapsed).toBeLessThan(2500)
    expect(st).toMatchObject({
      installed: true,
      working: true,
      version: '0.0.18',
      commandPath: good,
      shellPath: false,
      shellState: 'unknown',
    })
    expect(st.shellPathReason).toBe('timeout')
    expect(fs.existsSync(marker)).toBe(true)
    expect(isCliUsable(st)).toBe(true)
  })

  it('超时/异常：SHELL 输出空或 exit 1 时 shellState=unknown，不显示为错误', async () => {
    const goodDir = path.join(mkTmp('ocean-cliprobe-shell-unknown-'), 'bin')
    const good = path.join(goodDir, 'ocean')
    writeExecutable(good, VERSION_JSON_BIN)
    const exitOneShell = path.join(mkTmp('ocean-cliprobe-exit1-shell-'), 'shell')
    writeExecutable(exitOneShell, '#!/bin/sh\nexit 1\n')

    for (const shellExecutable of [emptyShell, exitOneShell]) {
      const st = await cliInstall.checkCliInstalled({
        homeDir: home,
        pathEnv: goodDir,
        candidatePaths: [good],
        shellExecutable,
      })
      expect(st).toMatchObject({
        installed: true,
        working: true,
        shellPath: false,
        shellState: 'unknown',
      })
      expect(isCliUsable(st)).toBe(true)
      // unknown 不是错误：状态文案仍是「已安装且可用」，不会提示重新安装。
      expect(getCliStatusText(st, t)).toBe('已安装且可用')
      expect(getCliStatusText(st, t)).not.toContain('重新安装')
    }
  })

  it('PATH 注入幂等：启动恢复与安装后注入都不重复累加，只前置安装目录本身', () => {
    const launchdPath = '/usr/bin:/bin:/usr/sbin:/sbin'

    // 启动恢复：重复调用只保留一条安装目录，且位于 PATH 首位。
    const restoreDir = path.join(mkTmp('ocean-cliprobe-restore-idem-'), 'bin')
    const restored = path.join(restoreDir, 'ocean')
    writeExecutable(restored, VERSION_JSON_BIN)
    process.env.PATH = launchdPath
    expect(cliInstall.restoreCliOnAppPath({ homeDir: home, candidatePaths: [restored] }))
      .toEqual({ path: restored, dir: restoreDir })
    expect(cliInstall.restoreCliOnAppPath({ homeDir: home, candidatePaths: [restored] }))
      .toEqual({ path: restored, dir: restoreDir })
    const restoredEntries = String(process.env.PATH).split(path.delimiter)
    expect(restoredEntries[0]).toBe(restoreDir)
    expect(restoredEntries.filter((entry) => path.resolve(entry) === path.resolve(restoreDir)).length).toBe(1)
    expect(restoredEntries).not.toContain(restored)

    // 安装后注入：只前置安装目录本身；与启动恢复共用同一幂等原语，再注入一次也不累加。
    const installDir = path.join(mkTmp('ocean-cliprobe-install-idem-'), 'bin')
    process.env.PATH = launchdPath
    const i1 = cliInstall.installCli({ homeDir: home, binaryPath: binSource, candidateDirs: [installDir], usePathLookup: false })
    expect(i1.success).toBe(true)
    process.env.PATH = cliInstall.prependPathDir(installDir, process.env.PATH)
    const installEntries = String(process.env.PATH).split(path.delimiter)
    expect(installEntries[0]).toBe(installDir)
    expect(installEntries.filter((entry) => path.resolve(entry) === path.resolve(installDir)).length).toBe(1)
    expect(installEntries).not.toContain(path.join(installDir, 'ocean'))
  })
})

/**
 * PR #142 第四轮复核新增回归（在 7fc55fa 上必须失败）：
 * - P2-1：登录 shell 强校验出的自定义绝对路径（不在 App PATH 与候选里）必须被解析并探测 → installed/working=true
 * - P2-2：探测挂起的 ocean 时异步 2s 硬超时 + 进程组 SIGKILL，不阻塞事件循环、不残留孙进程
 * - P2-2：electron/cli-install.cjs 内不得再出现任何同步 spawn（execSync / execFileSync / spawnSync）
 */
describe('PR #142 第四轮复核回归', () => {
  it('P2-1 登录 shell 强校验出的自定义绝对路径（App PATH 与候选都不含）→ installed=true working=true', async () => {
    const customDir = mkTmp('ocean-cliinstall-shellonly-')
    const customOcean = path.join(customDir, 'ocean')
    writeExecutable(customOcean, VERSION_JSON_BIN)
    // 模拟「用户只在 .zshrc 里把 ~/bin 加进 PATH」：App PATH 与默认候选都不含该目录。
    const appPathDir = mkTmp('ocean-cliinstall-shellonly-apppath-')
    const candidateMiss = path.join(mkTmp('ocean-cliinstall-shellonly-cand-'), 'ocean')
    const shellOnly = path.join(mkTmp('ocean-cliinstall-shellonly-shell-'), 'shell')
    writeExecutable(shellOnly, `#!/bin/sh\nprintf '%s\\n' '${customOcean}'\n`)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: appPathDir,
      candidatePaths: [candidateMiss],
      shellExecutable: shellOnly,
    })

    expect(st).toMatchObject({
      installed: true,
      working: true,
      version: '0.0.18',
      commandPath: customOcean,
      shellPath: true,
      shellState: 'found',
      appPath: false,
    })
    expect(isCliUsable(st)).toBe(true)
  })

  it('P2-2 探测挂起（sleep & wait）→ 总耗时≤2500ms、事件循环未阻塞、无残留 sleep', async () => {
    const hangDir = mkTmp('ocean-cliprobe-hang2-')
    const hang = path.join(hangDir, 'ocean')
    const pidFile = path.join(mkTmp('ocean-cliprobe-hang2-pid-'), 'sleep.pid')
    // 目标 ocean 挂起：后台 sleep 62 后 wait。脚本把后台 sleep 的 PID 写盘，便于检查是否残留。
    writeExecutable(hang, `#!/bin/sh\nsleep 62 &\necho $! > '${pidFile}'\nwait\n`)

    // 心跳：异步探测期间事件循环应持续运转；若用同步阻塞探测，心跳几乎不增长。
    let beats = 0
    const hb = setInterval(() => { beats += 1 }, 50)
    const startedAt = Date.now()
    let st
    try {
      st = await cliInstall.checkCliInstalled({
        homeDir: home,
        pathEnv: hangDir,
        candidatePaths: [hang],
        shellExecutable: emptyShell,
        // 不传 timeoutMs，验证默认探测总预算已从旧的 5s 收紧到 2s
      })
    } finally {
      clearInterval(hb)
    }
    const elapsed = Date.now() - startedAt

    // 1) 2s 硬超时，总耗时不超过 2.5s（旧实现 execFileSync 默认 5s 会直接超时失败）
    expect(elapsed).toBeLessThan(2500)
    // 2) 主进程事件循环未被阻塞：约 2s 探测期间 50ms 心跳至少 3 次
    expect(beats).toBeGreaterThanOrEqual(3)
    // 3) 解析到路径即 installed=true；探测超时归为 unknown，不当作「未安装」
    expect(st).toMatchObject({ installed: true, working: false, commandPath: hang, workingState: 'unknown' })
    // 3b) unknown 不影响可用性显示：不显示「未安装」，也不误报「请重新安装」
    expect(getCliStatusText(st, t)).not.toBe('未安装')
    expect(getCliStatusText(st, t)).not.toContain('重新安装')

    // 4) 无残留：超时整组 SIGKILL 后，后台 sleep 的 PID 必须消失（SIGKILL 异步投递，最多轮询 500ms）
    const sleepPid = Number(fs.readFileSync(pidFile, 'utf-8').trim())
    expect(Number.isInteger(sleepPid) && sleepPid > 0).toBe(true)
    let dead = false
    const waitStart = Date.now()
    while (Date.now() - waitStart < 500) {
      try {
        process.kill(sleepPid, 0)
        dead = false
      } catch {
        dead = true
        break
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(dead).toBe(true)
  })

  it('P2-2 静态断言：electron/cli-install.cjs 不再出现 execSync / execFileSync / spawnSync', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../electron/cli-install.cjs'), 'utf-8')
    expect(src).not.toMatch(/\bexecSync\b/)
    expect(src).not.toMatch(/\bexecFileSync\b/)
    expect(src).not.toMatch(/\bspawnSync\b/)
  })
})

// 第五轮 E2E 复验回归：坏候选（0644 不可执行）必须算「已安装」，unknown 态不得给重装入口。
describe('PR #142 第五轮 E2E 复验回归', () => {
  const writeNonExecutable = (filePath: string, content: string) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, content)
    fs.chmodSync(filePath, 0o644)
  }

  it('P1 候选是 0644 不可执行旧 wrapper -> installed=true working=false workingState=failed commandPath=该文件', async () => {
    const p = path.join(mkTmp('ocean-cliprobe-nonexec-'), 'ocean')
    // 复刻 E2E：把 /opt/homebrew/bin/ocean 换成 0644 不可执行的旧 wrapper
    writeNonExecutable(p, '#!/bin/sh\nexec "/Applications/Ocean.app/Contents/Resources/cli/bin/ocean.js" "$@"\n')
    // 前置断言：确认该文件确实不可执行，避免环境差异造成假阳性
    expect(() => fs.accessSync(p, fs.constants.X_OK)).toThrow()

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      usePathLookup: false,
      candidatePaths: [p],
    })

    expect(st).toMatchObject({
      installed: true,
      working: false,
      workingState: 'failed',
      commandPath: p,
    })
    // 不可执行 -> spawn-error（EACCES）应归为 failed，而非 unknown
    expect(st.error).toBe('spawn-error')
    expect(isCliUsable(st)).toBe(false)
    // 坏文件要给出修复入口：可「重新安装」，状态文案提示无法正常运行
    expect(canInstallCli(st)).toBe(true)
    expect(getCliStatusText(st, t)).toContain('无法正常运行')
  })

  it('P1 候选首位 0644 不可执行、次位可执行 -> 仍选定首位（不回退）并判 failed', async () => {
    const bad = path.join(mkTmp('ocean-cliprobe-nonexec-first-'), 'ocean')
    const good = path.join(mkTmp('ocean-cliprobe-nonexec-second-'), 'ocean')
    // 首位是「不可执行但确属 Ocean 的旧 wrapper」：所有权由 wrapper 特征确认，
    // 非 Ocean 的 0644 普通文件不在此列（见第六轮 not-owned 回归）。
    writeNonExecutable(bad, '#!/bin/sh\nexec "/Applications/Ocean.app/Contents/Resources/cli/bin/ocean.js" "$@"\nexit 1\n')
    writeExecutable(good, VERSION_JSON_BIN)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      usePathLookup: false,
      candidatePaths: [bad, good],
    })

    // 选定即唯一、失败不回退：仍锁定首位坏文件
    expect(st).toMatchObject({
      installed: true,
      working: false,
      workingState: 'failed',
      commandPath: bad,
    })
    expect(canInstallCli(st)).toBe(true)
  })

  it('P3 unknown（真实探测超时）：canInstallCli=false（不给重装按钮），状态文案不含「重新安装」', async () => {
    const hang = path.join(mkTmp('ocean-cliprobe-unknown-ui-'), 'ocean')
    writeExecutable(hang, '#!/bin/sh\nsleep 62\n')

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      usePathLookup: false,
      candidatePaths: [hang],
      timeoutMs: 300,
    })

    // 真实探测超时 -> unknown（与 P2-2 同一语义）
    expect(st).toMatchObject({ installed: true, working: false, workingState: 'unknown' })
    // UI：unknown 不给「重新安装 CLI」按钮
    expect(canInstallCli(st)).toBe(false)
    // 主状态文案中性，不出现「重新安装」
    expect(getCliStatusText(st, t)).not.toContain('重新安装')
    expect(getCliStatusText(st, t)).not.toContain('无法正常运行')
  })
})

/**
 * PR #142 第六轮复核回归（307b014 上必挂）：
 * - BUG1：App PATH 命中不能只按 X_OK 判定，名为 ocean 的目录不算安装点
 * - BUG2：候选回退不能把「任意同名普通文件」当成我们的 CLI，非 Ocean 文件不显示为可用
 * - BUG3：悬空 Ocean 软链算「已安装但损坏」；重装先 unlink 再创建，绝不写穿到 app bundle
 *         copy 兜底用同目录临时文件 + rename 原子落盘，同样不写穿软链
 */
describe('PR #142 第六轮复核回归（validatePath / 所有权 / 不写穿软链）', () => {
  const sha256 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

  it('BUG1 目录名为 ocean（带 x 位）→ App PATH 不判 installed', async () => {
    const pathDir = mkTmp('ocean-validate-dir-path-')
    const oceanDir = path.join(pathDir, 'ocean')
    fs.mkdirSync(oceanDir, { recursive: true })
    fs.chmodSync(oceanDir, 0o755) // 目录带 x 位：旧实现 accessSync(X_OK) 会误判成已安装

    // 前置断言：目录确实带 x 位，排除环境差异
    expect(() => fs.accessSync(oceanDir, fs.constants.X_OK)).not.toThrow()
    expect(cliInstall.findCommandOnPath('ocean', pathDir)).toBe(null)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      pathEnv: pathDir,
      shellExecutable: emptyShell,
      candidatePaths: [],
    })
    expect(st.installed).toBe(false)
    expect(st.working).toBe(false)
    expect(st.commandPath).toBe(null)
  })

  it('BUG2 候选里别人的 0644 同名普通文件 → 不算已安装', async () => {
    const dir = mkTmp('ocean-validate-foreign-file-')
    const foreign = path.join(dir, 'ocean')
    fs.writeFileSync(foreign, 'this is some other tool named ocean\n')
    fs.chmodSync(foreign, 0o644)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      usePathLookup: false,
      candidatePaths: [foreign],
    })
    expect(st.installed).toBe(false)
    expect(st.commandPath).toBe(null)
    expect(st.working).toBe(false)
    expect(isCliUsable(st)).toBe(false)
  })

  it('BUG2 提供已知产物时，别人的可执行同名文件也不冒充 Ocean', async () => {
    const dir = mkTmp('ocean-validate-foreign-exec-')
    const foreign = path.join(dir, 'ocean')
    writeExecutable(foreign, '#!/bin/sh\necho "another ocean"\nexit 3\n')

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      usePathLookup: false,
      candidatePaths: [foreign],
      binaryPath: binSource,
    })
    expect(st.installed).toBe(false)
    expect(st.commandPath).toBe(null)
    expect(st.working).toBe(false)
    expect(st.commandOwned).toBe(null)
  })

  it('BUG2 与本 app 产物逐字节相同的候选仍算 Ocean 所有（避免误杀自身副本）', async () => {
    const dir = mkTmp('ocean-validate-own-copy-')
    const own = path.join(dir, 'ocean')
    fs.copyFileSync(binSource, own)
    fs.chmodSync(own, 0o755)

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      usePathLookup: false,
      candidatePaths: [own],
      binaryPath: binSource,
    })
    expect(st).toMatchObject({ installed: true, working: true, commandPath: own, commandOwned: true })
  })

  it('BUG3 悬空 Ocean 软链 → installed/failed；重装换有效软链且不写穿 app bundle', async () => {
    const root = mkTmp('ocean-validate-dangling-')
    const bundleDir = path.join(root, 'Ocean.app', 'Contents', 'Resources', 'cli')
    fs.mkdirSync(bundleDir, { recursive: true })
    const bundleBin = path.join(bundleDir, 'ocean')
    fs.writeFileSync(bundleBin, 'BUNDLE-ORIGINAL-CLI-BINARY')
    fs.chmodSync(bundleBin, 0o755)
    const originalSha = sha256(bundleBin)
    // 改名制造悬空，同时保留原始二进制用于 sha256 比对
    const backupBin = path.join(bundleDir, 'ocean.orig')
    fs.renameSync(bundleBin, backupBin)

    const binDir = path.join(root, 'bin')
    fs.mkdirSync(binDir, { recursive: true })
    const link = path.join(binDir, 'ocean')
    fs.symlinkSync(bundleBin, link)
    // 前置：确实是悬空软链
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(() => fs.statSync(link)).toThrow()

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      usePathLookup: false,
      candidatePaths: [link],
    })
    expect(st).toMatchObject({ installed: true, working: false, workingState: 'failed', commandPath: link })
    expect(st.error).toBe('dangling-symlink')
    expect(isCliUsable(st)).toBe(false)

    const r = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [binDir],
      usePathLookup: false,
    })
    expect(r.success).toBe(true)
    expect(r.method).toBe('symlink')
    // 链接被替换为指向新产物的有效软链
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(link)).toBe(binSource)
    expect(fs.statSync(link).isFile()).toBe(true)
    // 绝不写穿：链接目标（app bundle 内二进制）没有被创建 / 覆盖
    expect(fs.existsSync(bundleBin)).toBe(false)
    // app bundle 内原始二进制 sha256 未被修改
    expect(sha256(backupBin)).toBe(originalSha)
  })

  it('BUG3 悬空但指向非 Ocean 位置的软链 → 不算已安装，install 也不覆盖', async () => {
    const root = mkTmp('ocean-validate-dangling-foreign-')
    const binDir = path.join(root, 'bin')
    fs.mkdirSync(binDir, { recursive: true })
    const link = path.join(binDir, 'ocean')
    const foreignTarget = path.join(root, 'other-tool', 'ocean')
    fs.symlinkSync(foreignTarget, link)
    expect(() => fs.statSync(link)).toThrow()

    const st = await cliInstall.checkCliInstalled({
      homeDir: home,
      usePathLookup: false,
      candidatePaths: [link],
    })
    expect(st.installed).toBe(false)
    expect(st.commandPath).toBe(null)

    const r = cliInstall.installCli({
      homeDir: home,
      binaryPath: binSource,
      candidateDirs: [binDir],
      usePathLookup: false,
    })
    expect(r.success).toBe(false)
    // 别人的悬空软链原样保留，绝不删除 / 写穿
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(link)).toBe(foreignTarget)
    expect(fs.existsSync(foreignTarget)).toBe(false)
  })

  it('BUG3 copy 兜底遇到软链也不写穿（同目录临时文件 + rename）', async () => {
    const root = mkTmp('ocean-validate-copy-nosymwrite-')
    const bundleDir = path.join(root, 'Ocean.app', 'Contents', 'Resources', 'cli')
    fs.mkdirSync(bundleDir, { recursive: true })
    const bundleBin = path.join(bundleDir, 'ocean')
    fs.writeFileSync(bundleBin, 'BUNDLE-ORIGINAL')
    fs.chmodSync(bundleBin, 0o755)
    const originalSha = sha256(bundleBin)

    const binDir = path.join(root, 'bin')
    fs.mkdirSync(binDir, { recursive: true })
    const link = path.join(binDir, 'ocean')
    fs.symlinkSync(bundleBin, link) // 有效软链指向 app bundle 内二进制

    const fsCjs = require('node:fs') as typeof fs
    const originalSymlink = fsCjs.symlinkSync
    ;(fsCjs as any).symlinkSync = () => {
      const e: any = new Error('simulated EPERM')
      e.code = 'EPERM'
      throw e
    }
    try {
      const r = cliInstall.installCli({
        homeDir: home,
        binaryPath: binSource,
        candidateDirs: [binDir],
        usePathLookup: false,
      })
      expect(r.success).toBe(true)
      expect(r.method).toBe('copy')
      // 目录项变成普通文件，内容为 binSource
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(false)
      expect(fs.readFileSync(link).equals(fs.readFileSync(binSource))).toBe(true)
      // app bundle 内原二进制 sha256 未变
      expect(sha256(bundleBin)).toBe(originalSha)
    } finally {
      ;(fsCjs as any).symlinkSync = originalSymlink
    }
  })
})
