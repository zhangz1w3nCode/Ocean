'use strict'
// Ocean CLI 安装 / 状态探测（独立于 Electron 主进程，便于单元测试与脚本复用）。
//
// 安装目标：把 app 内的自包含 CLI 二进制以「软链优先、复制兜底」的方式放到 PATH 目录。
// 候选顺序：/usr/local/bin → /opt/homebrew/bin → ~/.ocean/bin（与旧实现保持一致）。
// 只有能确认是 Ocean 自己留下的文件（旧 wrapper / 指向 ocean 二进制的软链 / 与当前二进制完全一致的副本）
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

// 探测顺序（查找已安装命令时，尽量沿用旧实现的优先级）
function defaultProbePaths(homeDir) {
  return [path.join(homeBinDir(homeDir), BIN_NAME), path.join('/usr/local/bin', BIN_NAME), path.join('/opt/homebrew/bin', BIN_NAME)]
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

function isMachO(head) {
  if (!head || head.length < 4) return false
  const be = head.readUInt32BE(0)
  const le = head.readUInt32LE(0)
  // MH_MAGIC / MH_MAGIC_64 / FAT_MAGIC / FAT_CIGAM，按大小端各取一次
  const magics = [0xfeedface, 0xfeedfacf, 0xcafebabe, 0xbebafeca]
  return magics.includes(be) || magics.includes(le)
}

function isLegacyOceanWrapper(head) {
  if (!head || head.length < 2) return false
  const text = head.toString('utf-8')
  // 旧实现写出的 shell 包装：`#!/bin/sh\nexec "<node>" "<...>/ocean.js" "$@"`
  return text.startsWith('#!') && /ocean\.js/i.test(text) && /\bexec\b/.test(text)
}

function isOceanSymlinkTarget(link) {
  if (!link) return false
  const normalized = link.split(path.sep).join('/')
  return (
    /\/Resources\/cli\/ocean$/.test(normalized) ||
    /\/dist\/cli\/ocean$/.test(normalized) ||
    /\/Ocean\.app\/Contents\/Resources\/cli\/ocean$/.test(normalized) ||
    /(^|\/)ocean\.js$/.test(normalized)
  )
}

function filesEqual(a, b) {
  try {
    const sa = fs.statSync(a)
    const sb = fs.statSync(b)
    if (sa.size !== sb.size) return false
    return fs.readFileSync(a).equals(fs.readFileSync(b))
  } catch {
    return false
  }
}

// 判断候选路径上已有的 `ocean` 是否由 Ocean 自己安装，决定能否安全替换。
// 返回 { exists, kind, owned, target? }
function classifyExistingFile(target, appBinaryPath) {
  let st
  try {
    st = fs.lstatSync(target)
  } catch {
    return { exists: false, kind: 'none', owned: false }
  }
  if (st.isSymbolicLink()) {
    let link = ''
    try { link = fs.readlinkSync(target) } catch {}
    return { exists: true, kind: 'symlink', owned: isOceanSymlinkTarget(link), target: link }
  }
  if (st.isFile()) {
    const head = readHead(target, 4096)
    if (isLegacyOceanWrapper(head)) {
      return { exists: true, kind: 'legacy-wrapper', owned: true }
    }
    if (appBinaryPath && isMachO(head) && filesEqual(target, appBinaryPath)) {
      return { exists: true, kind: 'binary-copy', owned: true }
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

/**
 * 安装 CLI。
 * @param {object} options
 * @param {string} options.binaryPath   app 内 CLI 二进制绝对路径
 * @param {string} [options.homeDir]    用户 home（默认 os.homedir()）
 * @param {string[]} [options.candidateDirs] 覆盖候选目录（测试用）
 * @param {string|null} [options.currentProjectPath] 写入 ~/.ocean/cli-root
 */
function installCli(options = {}) {
  const homeDir = options.homeDir || os.homedir()
  const binaryPath = options.binaryPath ? path.resolve(options.binaryPath) : ''
  const candidateDirs = options.candidateDirs || defaultInstallDirs(homeDir)

  if (!binaryPath || !fs.existsSync(binaryPath)) {
    return { success: false, error: `CLI 二进制未找到: ${binaryPath || '(未提供)'}，请先运行 build:cli` }
  }

  writeCliRoot(homeDir, options.currentProjectPath)

  const skipped = []
  for (const dir of candidateDirs) {
    const target = path.join(dir, BIN_NAME)
    const existing = classifyExistingFile(target, binaryPath)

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

    return {
      success: true,
      path: target,
      method: placed.method,
      reason: placed.reason,
      note,
      skipped,
    }
  }

  return { success: false, error: '所有候选目录安装失败', skipped }
}

/**
 * 探测 CLI 是否已安装且可运行。
 * 契约：用 `--version --json` 判定，5 秒超时；任何执行/解析失败都算 working=false。
 * @param {object} options
 * @param {string} [options.homeDir]
 * @param {string[]} [options.candidatePaths] 覆盖探测路径（测试用）
 * @param {boolean} [options.usePathLookup] 是否先走 `command -v ocean`（默认 true）
 * @param {number} [options.timeoutMs] 默认 5000
 */
function checkCliInstalled(options = {}) {
  const homeDir = options.homeDir || os.homedir()
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 5000
  const usePathLookup = options.usePathLookup !== false
  const candidates = options.candidatePaths || defaultProbePaths(homeDir)

  const ordered = []
  const seen = new Set()
  const push = (p) => {
    if (!p) return
    const abs = path.resolve(p)
    if (seen.has(abs)) return
    seen.add(abs)
    ordered.push(abs)
  }

  if (usePathLookup) {
    try {
      const found = child_process.execSync('command -v ocean', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      if (found) push(found)
    } catch {
      // App 的 PATH 里没有 ocean，回退到已知安装位置
    }
  }
  for (const p of candidates) push(p)

  let firstExisting = null
  let lastError = null
  for (const commandPath of ordered) {
    if (!fs.existsSync(commandPath)) continue
    if (!firstExisting) firstExisting = commandPath
    try {
      const out = child_process.execSync(`"${commandPath}" --version --json`, {
        encoding: 'utf-8',
        timeout: timeoutMs,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const info = JSON.parse(out)
      if (info && info.version) {
        return { installed: true, working: true, version: info.version, commandPath, wrapperPath: commandPath, error: null }
      }
      lastError = '--version --json 输出缺少 version 字段'
    } catch (e) {
      // 执行失败 / 超时 / 非 JSON：一律视为不可用（不再根据 stderr 猜测）
      lastError = (e && e.stderr && e.stderr.toString().trim()) || (e && e.message) || 'probe failed'
    }
  }

  return {
    installed: !!firstExisting,
    working: false,
    version: null,
    commandPath: firstExisting,
    wrapperPath: firstExisting,
    error: firstExisting ? lastError : null,
  }
}

module.exports = {
  BIN_NAME,
  homeBinDir,
  defaultInstallDirs,
  defaultProbePaths,
  classifyExistingFile,
  isLegacyOceanWrapper,
  installCli,
  checkCliInstalled,
}
