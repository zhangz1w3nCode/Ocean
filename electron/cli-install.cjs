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
    /\/Ocean\.app\/Contents\/Resources\/cli\/ocean$/.test(normalized) ||
    /\/Resources\/cli\/bin\/ocean\.js$/.test(normalized) ||
    /\/electron\/dist\/cli\/ocean$/.test(normalized)
  )
}

// 判断候选路径上已有的 `ocean` 是否由 Ocean 自己安装，决定能否安全替换。
// 返回 { exists, kind, owned, target? }
function classifyExistingFile(target) {
  let st
  try {
    st = fs.lstatSync(target)
  } catch {
    return { exists: false, kind: 'none', owned: false }
  }
  if (st.isSymbolicLink()) {
    let link = ''
    try { link = fs.readlinkSync(target) } catch {}
    const resolvedLink = link && !path.isAbsolute(link) ? path.resolve(path.dirname(target), link) : link
    return { exists: true, kind: 'symlink', owned: isOceanSymlinkTarget(resolvedLink), target: resolvedLink }
  }
  if (st.isFile()) {
    const head = readHead(target, 4096)
    if (isLegacyOceanWrapper(head)) {
      return { exists: true, kind: 'legacy-wrapper', owned: true }
    }
    return { exists: true, kind: 'other', owned: false }
  }
  return { exists: true, kind: 'other', owned: false }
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

function placeBinary(target, binaryPath) {
  try {
    fs.symlinkSync(binaryPath, target)
    return { method: 'symlink' }
  } catch (symlinkError) {
    // 软链失败（文件系统/权限/跨卷等）→ 复制兜底，并把原因回传
    fs.copyFileSync(binaryPath, target)
    fs.chmodSync(target, 0o755)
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

// 判断路径是否为「存在的普通文件」（跟随软链）。用于「安装点是否存在」的判定：
// 文件在那儿就算已安装候选，是否可执行交给后续 --version 探测。这样 0644 / 不可执行的
// 坏 wrapper 不会被整条忽略，而是被选定后探测为 failed，UI 才能提示重新安装。
function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

// 按 PATH 顺序解析命令，语义与 `command -v` 一致；pathEnv 仅供测试注入临时 PATH。
function findCommandOnPath(name, pathEnv) {
  const entries = resolvePathEnv(pathEnv).split(path.delimiter)
  for (const entry of entries) {
    const dir = entry || '.'
    const candidate = path.resolve(dir, name)
    if (isExecutableFile(candidate)) return candidate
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
  const visible = findCommandOnPath(BIN_NAME, pathEnv)
  const installed = visible || candidates.map((p) => path.resolve(p)).find(isExecutableFile)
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
async function probeCli(commandPath, timeoutMs) {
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
    return { working: false, version: null, error: '--version --json 输出缺少 version 字段', state: 'failed' }
  } catch {
    return { working: false, version: null, error: '--version --json 输出不是合法 JSON', state: 'failed' }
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
  const binaryPath = options.binaryPath ? path.resolve(options.binaryPath) : ''
  const candidateDirs = [...new Set(
    (options.candidateDirs || defaultInstallDirs(homeDir)).map((dir) => path.resolve(dir)),
  )]

  if (!binaryPath || !fs.existsSync(binaryPath)) {
    return { success: false, error: `CLI 二进制未找到: ${binaryPath || '(未提供)'}，请先运行 build:cli` }
  }

  writeCliRoot(homeDir, options.currentProjectPath)

  const pathEnv = resolvePathEnv(options.pathEnv)
  const pathCommand = options.usePathLookup === false ? null : findCommandOnPath(BIN_NAME, pathEnv)
  const activeExisting = pathCommand ? classifyExistingFile(pathCommand) : null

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
  if (pathCommand && activeExisting && activeExisting.exists && activeExisting.owned) {
    addDir(path.dirname(pathCommand))
  }
  for (const dir of candidateDirs) addDir(dir)

  const skipped = []
  let installed = null
  for (const dir of installDirs) {
    const target = path.join(dir, BIN_NAME)
    const existing = classifyExistingFile(target)

    if (existing.exists && !existing.owned) {
      skipped.push({ dir, reason: `已存在非 Ocean 的同名文件（${existing.kind}），已跳过` })
      continue
    }

    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch (e) {
      skipped.push({ dir, reason: `无法创建目录 ${dir}: ${(e && e.code) || (e && e.message) || e}` })
      continue
    }

    if (existing.exists) {
      try {
        fs.rmSync(target, { force: true })
      } catch (e) {
        skipped.push({ dir, reason: `无法移除旧文件 ${target}: ${(e && e.code) || (e && e.message) || e}` })
        continue
      }
    }

    let placed
    try {
      placed = placeBinary(target, binaryPath)
    } catch (e) {
      skipped.push({ dir, reason: `写入 ${target} 失败: ${(e && e.code) || (e && e.message) || e}` })
      continue
    }

    const isHomeBin = path.resolve(dir) === path.resolve(homeBinDir(homeDir))
    if (isHomeBin) ensureHomeBinOnPath(homeDir)

    const note = placed.method === 'symlink'
      ? '已安装（软链指向 app 内的 CLI 二进制，随 app 更新生效）'
      : `已安装（软链失败，已复制二进制；原因 ${placed.reason}）`

    installed = {
      dir,
      path: target,
      method: placed.method,
      reason: placed.reason,
      note,
    }
    break
  }

  if (!installed) return { success: false, error: '所有候选目录安装失败', skipped }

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
    const existing = classifyExistingFile(target)
    if (!existing.exists || !existing.owned) continue
    try {
      fs.rmSync(target, { force: true })
      cleaned.push({ path: target, kind: existing.kind })
    } catch (e) {
      skipped.push({
        dir: path.dirname(target),
        reason: `无法清理旧 Ocean 产物 ${target}: ${(e && e.code) || (e && e.message) || e}`,
      })
    }
  }

  // 安装完成后立刻把安装目录前置到 App 自身的 PATH。bashTool 通过 exec 起的子进程
  // 继承 process.env，因此无需另行改 shell rc 也能解析到 ocean。
  process.env.PATH = prependPathDir(installed.dir)
  const appPath = !!findCommandOnPath(BIN_NAME, process.env.PATH)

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
 *   1) 解析：只解析出一个路径，优先级 = 登录 shell(强校验) > App PATH(command -v) > 候选里第一个存在的普通文件。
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
 * @param {number} [options.timeoutMs] 单次 --version 探测超时，默认 2000
 * @param {number} [options.shellTimeoutMs] 登录 shell 探测总预算，默认 2000
 */
async function checkCliInstalled(options = {}) {
  const homeDir = options.homeDir || os.homedir()
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : DEFAULT_PROBE_TIMEOUT_MS
  const shellTimeoutMs = typeof options.shellTimeoutMs === 'number'
    ? options.shellTimeoutMs
    : DEFAULT_SHELL_TIMEOUT_MS
  const usePathLookup = options.usePathLookup !== false
  const pathEnv = resolvePathEnv(options.pathEnv)
  const appVersion = options.appVersion || null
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

  // 步骤 2：统一解析出唯一路径。优先级 shell > App PATH > 候选（第一个存在的普通文件）。
  const appCommandPath = usePathLookup ? findCommandOnPath(BIN_NAME, pathEnv) : null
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
      if (isRegularFile(abs)) {
        commandPath = abs
        break
      }
    }
  }

  // 步骤 3：只探测选定的唯一路径；失败即 working=false，绝不再用其它候选救回。
  const probe = commandPath ? await probeCli(commandPath, timeoutMs) : null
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
