'use strict'
// Ocean CLI 安装 / 状态探测（独立于 Electron 主进程，便于单元测试与脚本复用）。
//
// 安装目标：把 app 内的自包含 CLI 二进制以「软链优先、复制兜底」的方式放到 PATH 目录。
// 候选顺序：/usr/local/bin → /opt/homebrew/bin → ~/.ocean/bin（与旧实现保持一致）。
// 只有能确认是 Ocean 自己留下的文件（旧 ocean.js shell wrapper / 指向 Ocean CLI 产物的软链）
// 才会被替换；其它同名文件一律跳过，绝不删除。

const fs = require('fs')
const path = require('path')
const os = require('os')
const child_process = require('child_process')
const crypto = require('crypto')
const i18n = require('./i18n.cjs')

const BIN_NAME = 'ocean'

function homeBinDir(homeDir) {
  return path.join(homeDir, '.ocean', 'bin')
}

// 安装顺序（新增/替换时的候选目录）
function defaultInstallDirs(homeDir) {
  return ['/usr/local/bin', '/opt/homebrew/bin', homeBinDir(homeDir)]
}

// 候选探测顺序（candidatePaths 默认值）：与安装顺序一致，/usr/local/bin → /opt/homebrew/bin → ~/.ocean/bin。
// 仅在登录 shell 与 App PATH 都解析不到时使用，取「第一个存在的普通文件」的候选；
// 是否可执行不在这里过滤，交给后续 --version 探测判定（坏文件也算已安装，失败时提示重新安装）。
function defaultProbePaths(homeDir) {
  return [path.join('/usr/local/bin', BIN_NAME), path.join('/opt/homebrew/bin', BIN_NAME), path.join(homeBinDir(homeDir), BIN_NAME)]
}

function readHead(filePath, n) {
  let fd
  try {
    fd = fs.openSync(filePath, 'r')
    const buf = Buffer.alloc(n)
    const read = fs.readSync(fd, buf, 0, n, 0)
    return buf.subarray(0, read)
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch {}
    }
  }
}

function isLegacyOceanWrapper(head) {
  if (!head || head.length < 2) return false
  const text = head.toString('utf-8')
  // 旧实现写出的 shell 包装：`#!/bin/sh\nexec "<node>" "<...>/ocean.js" "$@"`
  return text.startsWith('#!') && /Resources[\/\\]cli[\/\\]bin[\/\\]ocean\.js/i.test(text) && /\bexec\b/.test(text)
}

function isOceanSymlinkTarget(link) {
  if (!link) return false
  const normalized = link.split(path.sep).join('/')
  return (
    // 指向 app bundle 内的 CLI 产物（含 Resources/cli/ 下任意子路径）
    normalized.includes('/Ocean.app/Contents/Resources/cli/') ||
    // 指向 Ocean 自己的 home 安装目录
    normalized.includes('/.ocean/bin/') ||
    /\/Resources\/cli\/bin\/ocean\.js$/.test(normalized) ||
    /\/electron\/dist\/cli\/ocean$/.test(normalized)
  )
}

// 判断两个路径是否为「同一份产物」（逐字节相同）。用于「与我们已知产物同源」的所有权判定：
// 仅当 installCli/checkCliInstalled 显式传入 knownBinaryPath（本 app 内的 CLI 二进制）时才启用。
function sameFileContent(a, b) {
  if (!a || !b) return false
  try {
    const sa = fs.statSync(a)
    const sb = fs.statSync(b)
    if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size) return false
    return fs.readFileSync(a).equals(fs.readFileSync(b))
  } catch {
    return false
  }
}

// 统一「安装点判定」：候选回退、App PATH 命中、既有文件分类、清理前判定都走这里。
// 返回 { path, exists, installed, kind, owned, executable, broken, target, reason }
//   - exists    : lstat 能否看到该目录项（悬空软链也算存在）
//   - installed : 是否是可接受的安装点（普通文件 / 软链指向普通文件 / 指向 Ocean 产物的悬空软链）
//   - owned     : 是否能确认由 Ocean 自己写入（旧 wrapper / 与已知产物同源 / 指向 Ocean 产物）
//   - executable: 跟随软链后是否可执行；仅作参考，绝不作为 installed 的唯一依据
//   - broken    : 指向 Ocean 产物但目标已不存在的软链（已安装但损坏）
// 关键规则：目录或其它类型一律不是安装点；悬空软链只有在指向 Ocean 自己的产物时才当作「已安装但损坏」。
function validatePath(target, options = {}) {
  const knownBinaryPath = options && options.knownBinaryPath ? path.resolve(options.knownBinaryPath) : null
  let st
  try {
    st = fs.lstatSync(target)
  } catch {
    return { path: target, exists: false, installed: false, kind: 'none', owned: false, executable: false, broken: false, target: null, reason: 'missing' }
  }

  if (st.isSymbolicLink()) {
    let link = ''
    try { link = fs.readlinkSync(target) } catch {}
    const resolved = link && !path.isAbsolute(link) ? path.resolve(path.dirname(target), link) : link
    let followed = null
    try { followed = fs.statSync(target) } catch { followed = null }
    if (followed && followed.isFile()) {
      const executable = isExecutableFile(target)
      const owned = isOceanSymlinkTarget(resolved) ||
        (knownBinaryPath ? sameFileContent(resolved, knownBinaryPath) : false)
      return { path: target, exists: true, installed: true, kind: 'symlink', owned, executable, broken: false, target: resolved, reason: null }
    }
    if (followed) {
      // 软链指向目录 / 设备等：不是安装点
      return { path: target, exists: true, installed: false, kind: 'symlink', owned: false, executable: false, broken: false, target: resolved, reason: 'target-not-regular-file' }
    }
    // 悬空软链：只有指向 Ocean 自己的产物才算「已安装但损坏」，其它一律不算安装点
    const owned = isOceanSymlinkTarget(resolved)
    return {
      path: target,
      exists: true,
      installed: owned,
      kind: 'dangling-symlink',
      owned,
      executable: false,
      broken: owned,
      target: resolved,
      reason: owned ? 'dangling-ocean-symlink' : 'dangling-foreign-symlink',
    }
  }

  if (st.isFile()) {
    const executable = isExecutableFile(target)
    const legacyWrapper = isLegacyOceanWrapper(readHead(target, 4096))
    const owned = legacyWrapper || (knownBinaryPath ? sameFileContent(target, knownBinaryPath) : false)
    return { path: target, exists: true, installed: true, kind: legacyWrapper ? 'legacy-wrapper' : 'file', owned, executable, broken: false, target: null, reason: null }
  }

  // 目录或其它类型：不算安装点（这是「名为 ocean 的目录被当成已安装」的根因）
  return {
    path: target,
    exists: true,
    installed: false,
    kind: st.isDirectory() ? 'directory' : 'other',
    owned: false,
    executable: false,
    broken: false,
    target: null,
    reason: 'not-a-file',
  }
}

// 兼容旧调用点：保留 { exists, kind, owned, target } 形状（kind 仍区分 legacy-wrapper）。
function classifyExistingFile(target, options = {}) {
  const v = validatePath(target, options)
  return { exists: v.exists, kind: v.kind, owned: v.owned, target: v.target, installed: v.installed, executable: v.executable, broken: v.broken }
}

// 候选回退的录取规则：只接受「确认是我们的」或「可执行」的安装点。
// 若已知本 app 的产物路径（knownBinaryPath），则仅接受可确认属于 Ocean 的候选，
// 别人的同名可执行文件也不再冒充；未提供时退化为传统 command -v 的可执行语义。
// 悬空但指向 Ocean 产物的软链（broken=true, owned=true）仍录取，交给探测判 failed。
function isAcceptableProbeCandidate(v, knownBinaryPath) {
  if (!v || !v.installed) return false
  if (v.owned) return true
  if (knownBinaryPath) return false
  return v.executable
}

function writeCliRoot(homeDir, projectPath) {
  if (!projectPath) return
  try {
    const dir = path.join(homeDir, '.ocean')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'cli-root'), projectPath)
  } catch {
    // 忽略
  }
}

// 为 ~/.ocean/bin 兜底安装写 PATH（仅在落到 home bin 且提供了 rc 文件时）
function ensureHomeBinOnPath(homeDir) {
  const zshrc = path.join(homeDir, '.zshrc')
  const bashrc = path.join(homeDir, '.bashrc')
  const exportLine = 'export PATH="$HOME/.ocean/bin:$PATH"'
  let handled = false
  for (const rcFile of [zshrc, bashrc]) {
    if (fs.existsSync(rcFile)) {
      try {
        const content = fs.readFileSync(rcFile, 'utf-8')
        if (!content.includes('.ocean/bin')) {
          fs.appendFileSync(rcFile, `\n# Ocean ocean-cli\n${exportLine}\n`)
        }
        handled = true
      } catch {
        // 忽略
      }
      break
    }
  }
  if (!handled) {
    try { fs.writeFileSync(zshrc, `# Ocean ocean-cli\n${exportLine}\n`) } catch {}
  }
}

// 删除一个已确认属于 Ocean 的安装点。
// 软链一律 unlinkSync：fs.rmSync 对「悬空软链」会因 stat 失败而静默不动（force:true 也不报错），
// 残留的软链会让后续 copyFileSync 写穿到链接目标。普通文件才用 rmSync。
function removeInstallPoint(target, info) {
  if (info && (info.kind === 'symlink' || info.kind === 'dangling-symlink')) {
    try {
      fs.unlinkSync(target)
    } catch (e) {
      if (!e || e.code !== 'ENOENT') throw e
    }
    return
  }
  fs.rmSync(target, { force: true })
}

// 软链优先；失败时用「同目录临时文件 + rename」原子复制兜底。
// 绝不向已存在的软链写入：目标若是软链，先 unlink 再创建 / rename；rename 只替换目录项，不跟随软链。
function placeBinary(target, binaryPath) {
  try {
    const st = fs.lstatSync(target)
    if (st.isSymbolicLink()) fs.unlinkSync(target)
    else throw Object.assign(new Error(`目标已存在且不是软链: ${target}`), { code: 'EEXIST' })
  } catch (e) {
    if (!e || e.code !== 'ENOENT') throw e
  }
  try {
    fs.symlinkSync(binaryPath, target)
    return { method: 'symlink' }
  } catch (symlinkError) {
    const dir = path.dirname(target)
    const tmp = path.join(dir, `.ocean-ocean-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.tmp`)
    try {
      fs.copyFileSync(binaryPath, tmp)
      fs.chmodSync(tmp, 0o755)
      fs.renameSync(tmp, target)
    } catch (copyError) {
      try { fs.unlinkSync(tmp) } catch {}
      throw copyError
    }
    const code = (symlinkError && symlinkError.code) || 'unknown'
    const message = (symlinkError && symlinkError.message) || String(symlinkError)
    return { method: 'copy', reason: `${code}: ${message}` }
  }
}

function resolvePathEnv(pathEnv) {
  if (typeof pathEnv === 'string') return pathEnv
  return process.env.PATH || ''
}

function isExecutableFile(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

// 按 PATH 顺序解析命令。命中判定统一走 validatePath：必须是一个安装点
// （普通文件 / 软链指向普通文件 / 指向 Ocean 产物的悬空软链），目录或其它类型一律跳过。
// 是否可执行不在这里过滤，交给后续 --version 探测判定。pathEnv 仅供测试注入临时 PATH。
function findCommandOnPath(name, pathEnv, options = {}) {
  const entries = resolvePathEnv(pathEnv).split(path.delimiter)
  for (const entry of entries) {
    const dir = entry || '.'
    const candidate = path.resolve(dir, name)
    if (validatePath(candidate, options).installed) return candidate
  }
  return null
}

// 登录 shell 探测降级为辅助信息：异步执行、2s 硬超时、对输出做强校验。
// 它绝不参与 cliUsable 判定，也绝不因为 alias/function/builtin/超时把 working 置 false。
const DEFAULT_SHELL_TIMEOUT_MS = 2000

// 校验 `command -v` 的最后一行：必须是绝对路径，且文件存在、是普通文件。
// 不要求可执行（可执行性交由统一探测判定）；alias/function/builtin/非路径输出一律返回 unknown。
function classifyShellOutput(stdout) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const last = lines.length > 0 ? lines[lines.length - 1] : ''
  if (!last) return { state: 'unknown', path: null, reason: 'empty' }
  if (!path.isAbsolute(last)) return { state: 'unknown', path: null, reason: 'alias-or-nonpath', raw: last }
  let st
  try {
    st = fs.statSync(last)
  } catch {
    return { state: 'unknown', path: null, reason: 'not-found', raw: last }
  }
  if (!st.isFile()) {
    return { state: 'unknown', path: null, reason: 'not-regular-file', raw: last }
  }
  return { state: 'found', path: last, reason: null }
}

// CLI `--version --json` 探测总预算（替换旧的同步阻塞探测：默认 5s，且超时只杀直接子进程）。统一收紧到 2s 硬超时。
const DEFAULT_PROBE_TIMEOUT_MS = 2000

// 统一「探测子进程」原语：异步 spawn + 独立进程组 + 到点 SIGKILL 整组，绝不阻塞事件循环。
// 登录 shell 探测与 CLI `--version --json` 探测共用同一套「超时 / 杀进程组 / unknown」语义：
//   { status: 'ok' | 'exit' | 'unknown', reason, code, signal, stdout, stderr, error }
//   - ok      ：子进程 exit 0
//   - exit    ：子进程正常结束但退出码非 0（确定失败）
//   - unknown ：超时（timeout）或无法启动（spawn-error）；spawn-error 会带 node 的 err.code，
//               供上层区分「执行被拒（EACCES/ENOEXEC/EPERM -> 确定失败）」与「资源瞬时错误（无法判定）」
function runProbeCommand(file, args, options = {}) {
  const budgetMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : DEFAULT_PROBE_TIMEOUT_MS
  const captureStderr = options.captureStderr !== false
  return new Promise((resolve) => {
    let settled = false
    let child = null
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      // detached 时子进程是本进程组的首进程，-pid 即整组；
      // 连同 wrapper 派生的子进程一起 SIGKILL，避免只杀直接子进程导致孙进程残留。
      if (child && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch {}
      }
      try { if (child) child.kill('SIGKILL') } catch {}
      finish({ status: 'unknown', reason: 'timeout', code: null, signal: 'SIGKILL', stdout: '', stderr: '' })
    }, Math.max(1, budgetMs))
    try {
      child = child_process.spawn(file, args, {
        stdio: ['ignore', 'pipe', captureStderr ? 'pipe' : 'ignore'],
        env: process.env,
        detached: true, // 独立进程组，超时可整组 SIGKILL，避免 wrapper 子进程残留
      })
    } catch (e) {
      finish({ status: 'unknown', reason: 'spawn-error', code: (e && e.code) || null, signal: null, stdout: '', stderr: '', error: (e && e.message) || String(e) })
      return
    }
    let stdout = ''
    let stderr = ''
    if (child.stdout) {
      child.stdout.setEncoding('utf-8')
      child.stdout.on('data', (chunk) => { stdout += chunk })
    }
    if (captureStderr && child.stderr) {
      child.stderr.setEncoding('utf-8')
      child.stderr.on('data', (chunk) => { stderr += chunk })
    }
    child.on('error', (e) => finish({ status: 'unknown', reason: 'spawn-error', code: (e && e.code) || null, signal: null, stdout, stderr, error: (e && e.message) || String(e) }))
    child.on('close', (code, signal) => finish({ status: code === 0 ? 'ok' : 'exit', reason: null, code, signal, stdout, stderr }))
  })
}

// 单次 shell 尝试：复用统一原语；超时 / 无法启动即 unknown，其余按输出强校验后分类。
async function runShellProbeAttempt(shell, mode, name, budgetMs) {
  const r = await runProbeCommand(shell, [mode, `command -v ${name}`], { timeoutMs: budgetMs, captureStderr: false })
  if (r.status === 'unknown') return { state: 'unknown', path: null, reason: r.reason }
  return classifyShellOutput(r.stdout)
}

// 在总预算内依次尝试 -ilc / -lc：任一尝试命中有效绝对路径即 found；
// 超时立即返回 unknown，不再追加尝试（硬上限 2000ms）。
async function probeLoginShellVisibility(options = {}) {
  const shell = options.shellExecutable || process.env.SHELL || '/bin/zsh'
  const name = options.name || BIN_NAME
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : DEFAULT_SHELL_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  let last = { state: 'unknown', path: null, reason: 'unknown' }
  for (const mode of ['-ilc', '-lc']) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return { state: 'unknown', path: null, reason: 'timeout' }
    last = await runShellProbeAttempt(shell, mode, name, remaining)
    if (last.state === 'found') return last
    if (last.reason === 'timeout') return last
  }
  return last
}

// 兼容旧调用点：只返回命中的绝对路径（找不到或无法确认一律 null）。
async function findCommandInLoginShell(name, shellExecutable, timeoutMs) {
  const result = await probeLoginShellVisibility({ name, shellExecutable, timeoutMs })
  return result.state === 'found' ? result.path : null
}

// 将目录前置到 PATH；重复调用保持幂等，不会制造重复项。
function prependPathDir(dir, currentPath = process.env.PATH || '') {
  const abs = path.resolve(dir)
  const rest = String(currentPath || '')
    .split(path.delimiter)
    .filter((entry) => entry && path.resolve(entry) !== abs)
  return [abs, ...rest].join(path.delimiter)
}

// App 启动时恢复安装目录注入，保证后续 bashTool 子进程能直接解析 ocean。
function restoreCliOnAppPath(options = {}) {
  const homeDir = options.homeDir || os.homedir()
  const pathEnv = resolvePathEnv(options.pathEnv)
  const candidates = options.candidatePaths || defaultProbePaths(homeDir)
  const visible = findCommandOnPath(BIN_NAME, pathEnv, options)
  let installed = visible
  if (!installed) {
    for (const p of candidates) {
      if (!p) continue
      const abs = path.resolve(p)
      const v = validatePath(abs, options)
      // 恢复 PATH 只前置真正能跑的安装点：悬空软链或不可执行文件不注入
      if (v.installed && !v.broken && v.executable) {
        installed = abs
        break
      }
    }
  }
  if (!installed) return null
  const dir = path.dirname(installed)
  process.env.PATH = prependPathDir(dir, pathEnv)
  return { path: installed, dir }
}

// 异步探测单个已解析路径：`--version --json`，复用统一原语（2s 硬超时 + 进程组 SIGKILL）。
// 返回 { working, version, error, state }：
//   state='ok'      ：--version --json 成功且含 version 字段（working=true）
//   state='failed'  ：进程正常结束但退出码非 0 / 输出非法 JSON / 无法启动（spawn-error，如不可执行）——确定失败
//   state='unknown' ：仅超时（无法判定，working=false，但不当成确定失败）
async function probeCli(commandPath, timeoutMs, lang) {
  const budgetMs = typeof timeoutMs === 'number' ? timeoutMs : DEFAULT_PROBE_TIMEOUT_MS
  const r = await runProbeCommand(commandPath, ['--version', '--json'], { timeoutMs: budgetMs, captureStderr: true })
  if (r.status === 'unknown') {
    // 执行被拒导致无法启动（EACCES/ENOEXEC/EPERM，如 0644 不可执行触发 EACCES）说明该文件确实跑不起来
    // -> failed，UI 提示「无法正常运行，请重新安装」。超时、EAGAIN/EMFILE 等无法判定/瞬时错误 -> unknown。
    const execDenied = r.reason === 'spawn-error' && (r.code === 'EACCES' || r.code === 'ENOEXEC' || r.code === 'EPERM')
    const state = execDenied ? 'failed' : 'unknown'
    return { working: false, version: null, error: r.reason || 'unknown', state }
  }
  if (r.status === 'exit') {
    const stderr = String(r.stderr || '').trim()
    const status = typeof r.code === 'number' ? `exit ${r.code}` : (r.signal ? `signal ${r.signal}` : 'probe failed')
    return { working: false, version: null, error: stderr || status, state: 'failed' }
  }
  try {
    const info = JSON.parse(r.stdout)
    if (info && info.version) {
      return { working: true, version: String(info.version), error: null, state: 'ok' }
    }
    return { working: false, version: null, error: i18n.tMain('cli.probe.missingVersion', lang), state: 'failed' }
  } catch {
    return { working: false, version: null, error: i18n.tMain('cli.probe.invalidJson', lang), state: 'failed' }
  }
}

/**
 * 安装 CLI。
 * @param {object} options
 * @param {string} options.binaryPath   app 内 CLI 二进制绝对路径
 * @param {string} [options.homeDir]    用户 home（默认 os.homedir()）
 * @param {string[]} [options.candidateDirs] 覆盖候选目录（测试用）
 * @param {string|null} [options.currentProjectPath] 写入 ~/.ocean/cli-root
 * @param {string} [options.pathEnv]    解析 PATH 的字符串（测试用）
 * @param {boolean} [options.usePathLookup] 是否优先处理 PATH 上实际生效的 Ocean 安装点（默认 true）
 */
function installCli(options = {}) {
  const homeDir = options.homeDir || os.homedir()
  const lang = options.lang
  const binaryPath = options.binaryPath ? path.resolve(options.binaryPath) : ''
  const candidateDirs = [...new Set(
    (options.candidateDirs || defaultInstallDirs(homeDir)).map((dir) => path.resolve(dir)),
  )]

  if (!binaryPath || !fs.existsSync(binaryPath)) {
    return { success: false, error: i18n.tMain('cli.install.binaryNotFound', lang, { path: binaryPath || i18n.tMain('cli.install.binaryNotProvided', lang) }) }
  }

  writeCliRoot(homeDir, options.currentProjectPath)

  const pathEnv = resolvePathEnv(options.pathEnv)
  const validateOpts = { knownBinaryPath: binaryPath }
  const pathCommand = options.usePathLookup === false ? null : findCommandOnPath(BIN_NAME, pathEnv, validateOpts)
  const activeExisting = pathCommand ? validatePath(pathCommand, validateOpts) : null

  // PATH 上实际生效的 Ocean 安装点优先；其次是默认候选目录。
  const installDirs = []
  const seenDirs = new Set()
  const addDir = (dir) => {
    if (!dir) return
    const abs = path.resolve(dir)
    if (seenDirs.has(abs)) return
    seenDirs.add(abs)
    installDirs.push(abs)
  }
  if (pathCommand && activeExisting && activeExisting.installed && activeExisting.owned) {
    addDir(path.dirname(pathCommand))
  }
  for (const dir of candidateDirs) addDir(dir)

  const skipped = []
  let installed = null
  for (const dir of installDirs) {
    const target = path.join(dir, BIN_NAME)
    const existing = validatePath(target, validateOpts)

    if (existing.exists) {
      if (!existing.installed) {
        skipped.push({ dir, reason: i18n.tMain('cli.install.skipNonRegular', lang, { kind: existing.kind }) })
        continue
      }
      if (!existing.owned) {
        skipped.push({ dir, reason: i18n.tMain('cli.install.skipNonOceanSameName', lang, { kind: existing.kind }) })
        continue
      }
    }

    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch (e) {
      skipped.push({ dir, reason: i18n.tMain('cli.install.skipMkdir', lang, { dir, error: (e && e.code) || (e && e.message) || e }) })
      continue
    }

    if (existing.exists) {
      try {
        removeInstallPoint(target, existing)
      } catch (e) {
        skipped.push({ dir, reason: i18n.tMain('cli.install.skipRemove', lang, { target, error: (e && e.code) || (e && e.message) || e }) })
        continue
      }
    }

    let placed
    try {
      placed = placeBinary(target, binaryPath)
    } catch (e) {
      skipped.push({ dir, reason: i18n.tMain('cli.install.skipWrite', lang, { target, error: (e && e.code) || (e && e.message) || e }) })
      continue
    }

    const isHomeBin = path.resolve(dir) === path.resolve(homeBinDir(homeDir))
    if (isHomeBin) ensureHomeBinOnPath(homeDir)

    const note = placed.method === 'symlink'
      ? i18n.tMain('cli.install.noteSymlink', lang)
      : i18n.tMain('cli.install.noteCopy', lang, { reason: placed.reason })

    installed = {
      dir,
      path: target,
      method: placed.method,
      reason: placed.reason,
      note,
    }
    break
  }

  if (!installed) return { success: false, error: i18n.tMain('cli.install.allCandidatesFailed', lang), skipped }

  // 安装成功后，清理其它候选位置上由 Ocean 自己留下的旧产物；非 Ocean 文件绝不删除。
  const cleanupTargets = []
  const seenTargets = new Set()
  const addCleanupTarget = (target) => {
    if (!target) return
    const abs = path.resolve(target)
    if (seenTargets.has(abs) || abs === path.resolve(installed.path)) return
    seenTargets.add(abs)
    cleanupTargets.push(abs)
  }
  if (pathCommand) addCleanupTarget(pathCommand)
  for (const dir of installDirs) addCleanupTarget(path.join(dir, BIN_NAME))

  const cleaned = []
  for (const target of cleanupTargets) {
    const existing = validatePath(target, validateOpts)
    if (!existing.exists || !existing.installed || !existing.owned) continue
    try {
      removeInstallPoint(target, existing)
      cleaned.push({ path: target, kind: existing.kind })
    } catch (e) {
      skipped.push({
        dir: path.dirname(target),
        reason: i18n.tMain('cli.install.skipCleanup', lang, { target, error: (e && e.code) || (e && e.message) || e }),
      })
    }
  }

  // 安装完成后立刻把安装目录前置到 App 自身的 PATH。bashTool 通过 exec 起的子进程
  // 继承 process.env，因此无需另行改 shell rc 也能解析到 ocean。
  process.env.PATH = prependPathDir(installed.dir)
  const appPath = !!findCommandOnPath(BIN_NAME, process.env.PATH, validateOpts)

  return {
    success: true,
    ...installed,
    appPath,
    cleaned,
    skipped,
  }
}

/**
 * 探测 CLI 是否已安装且可运行。
 * 「解析」与「探测」严格分离，各只做一件事：
 *   1) 解析：只解析出一个路径，优先级 = 登录 shell(强校验) > App PATH(command -v) > 候选里第一个属于 Ocean 或可执行的安装点。
 *   2) 探测：一旦选定路径，只对该路径执行 `--version --json`；失败即 working=false，绝不再用其它候选救回。
 * UI 语义：installed = 解析到了路径（与探测成败无关）；working = 该路径 --version --json 成功；
 *   workingState='failed'（含不可执行导致的 spawn-error）视为「已安装但无法运行」，提示重新安装；
 *   workingState='unknown'（仅探测超时）不当作确定失败，显示为中性的「状态未知」。
 * 探测与登录 shell 探测共用同一套异步 + 2s 硬超时 + 进程组 SIGKILL 原语，绝不阻塞事件循环。
 * @param {object} options
 * @param {string} [options.homeDir]
 * @param {string[]} [options.candidatePaths] 覆盖探测路径（测试用）
 * @param {boolean} [options.usePathLookup] 是否走登录 shell / App PATH 解析（默认 true）
 * @param {string} [options.pathEnv] 解析 App PATH 的字符串（测试用）
 * @param {string} [options.shellExecutable] 登录 shell 路径（测试用）
 * @param {string|null} [options.appVersion] 当前 app 版本，用于设置页提示更新
 * @param {string} [options.binaryPath] 本 app 内的 CLI 二进制；用于「与我们已知产物同源」的所有权判定
 * @param {number} [options.timeoutMs] 单次 --version 探测超时，默认 2000
 * @param {number} [options.shellTimeoutMs] 登录 shell 探测总预算，默认 2000
 */
async function checkCliInstalled(options = {}) {
  const homeDir = options.homeDir || os.homedir()
  const lang = options.lang
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : DEFAULT_PROBE_TIMEOUT_MS
  const shellTimeoutMs = typeof options.shellTimeoutMs === 'number'
    ? options.shellTimeoutMs
    : DEFAULT_SHELL_TIMEOUT_MS
  const usePathLookup = options.usePathLookup !== false
  const pathEnv = resolvePathEnv(options.pathEnv)
  const appVersion = options.appVersion || null
  const knownBinaryPath = options.binaryPath ? path.resolve(options.binaryPath) : null
  const validateOpts = { knownBinaryPath }
  const candidates = options.candidatePaths || defaultProbePaths(homeDir)

  // 步骤 1：登录 shell 强校验解析（异步、硬超时、进程组 SIGKILL）。命中有效绝对路径即最高优先级。
  let shell
  if (usePathLookup) {
    try {
      shell = await probeLoginShellVisibility({ shellExecutable: options.shellExecutable, timeoutMs: shellTimeoutMs })
    } catch {
      shell = { state: 'unknown', path: null, reason: 'probe-error' }
    }
  } else {
    shell = { state: 'unknown', path: null, reason: 'skipped' }
  }
  const shellFound = shell.state === 'found' && !!shell.path

  // 步骤 2：统一解析出唯一路径。优先级 shell > App PATH > 候选（第一个属于 Ocean / 可执行的安装点）。
  const appCommandPath = usePathLookup ? findCommandOnPath(BIN_NAME, pathEnv, validateOpts) : null
  const appPath = !!appCommandPath
  let commandPath = null
  if (shellFound) {
    commandPath = shell.path
  } else if (appCommandPath) {
    commandPath = appCommandPath
  } else {
    for (const candidate of candidates) {
      if (!candidate) continue
      const abs = path.resolve(candidate)
      const v = validatePath(abs, validateOpts)
      if (isAcceptableProbeCandidate(v, knownBinaryPath)) {
        commandPath = abs
        break
      }
    }
  }

  // 步骤 3：只探测选定的唯一路径；失败即 working=false，绝不再用其它候选救回。
  // 悬空的 Ocean 软链已安装但确定跑不起来：直接判 failed（spawn 悬空软链只会得到 ENOENT）。
  let probe = null
  let commandInfo = null
  if (commandPath) {
    commandInfo = validatePath(commandPath, validateOpts)
    probe = commandInfo.broken
      ? { working: false, version: null, error: 'dangling-symlink', state: 'failed' }
      : await probeCli(commandPath, timeoutMs, lang)
  }
  const installed = !!commandPath
  const working = !!(probe && probe.working)
  const workingState = installed ? (probe ? probe.state : 'failed') : null

  const shellState = shellFound ? 'found' : 'unknown'
  return {
    installed,
    working,
    version: probe ? probe.version : null,
    cliVersion: probe ? probe.version : null,
    appVersion,
    commandPath,
    wrapperPath: commandPath,
    commandOwned: commandInfo ? commandInfo.owned : null,
    commandKind: commandInfo ? commandInfo.kind : null,
    // shellPath 仅为向后兼容的派生布尔，不再参与可用性判定。
    shellPath: shellState === 'found',
    shellState, // 'found' | 'unknown'（unknown = 超时/alias/function/非路径/异常）
    shellPathReason: shell.reason || null,
    appPath,
    workingState, // 'ok' | 'failed' | 'unknown'（null = 未解析到路径）
    error: probe ? probe.error : null,
  }
}

module.exports = {
  BIN_NAME,
  homeBinDir,
  defaultInstallDirs,
  defaultProbePaths,
  validatePath,
  classifyExistingFile,
  isLegacyOceanWrapper,
  findCommandOnPath,
  findCommandInLoginShell,
  classifyShellOutput,
  probeLoginShellVisibility,
  prependPathDir,
  restoreCliOnAppPath,
  installCli,
  checkCliInstalled,
}
