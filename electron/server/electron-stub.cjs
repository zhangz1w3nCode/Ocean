// 纯 node 环境下伪造 electron 模块，让 launch.cjs 不经修改即可加载。
// 关键点：whenReady 必须 resolve，否则 createWindow 不执行、mainWindow 恒为 null，
// launch.cjs:749/751/2371 的推送会静默 no-op（这些推送就是网页端的 SSE 数据源）。
const path = require('path')
const os = require('os')
const { EventEmitter } = require('events')
const { execFile } = require('child_process')

const pushEmitter = new EventEmitter()
pushEmitter.setMaxListeners(0)

// 与真实 Electron 的 userData 保持一致（本机已验证为 ~/Library/Application Support/ocean），
// 网页端与桌面端共享 flow-editor-config.json（最近项目、侧边栏顺序等）
const userDataDir = process.env.OCEAN_USER_DATA
  || path.join(os.homedir(), 'Library', 'Application Support', 'ocean')

// launch.cjs 在 require 时注册 whenReady().then(createWindow)，
// 此 Promise 上的回调按注册顺序执行，因此 await ready 可保证 mainWindow 已赋值
const ready = Promise.resolve()

const handlers = new Map()

const app = {
  // 供 webServerHost.cjs 识别：当前处于网页端子进程（stub 环境），宿主逻辑须禁用
  isOceanStub: true,
  getPath: () => userDataDir,
  getVersion: () => require('../../package.json').version,
  isPackaged: false,
  whenReady: () => ready,
  on: () => {},
  quit: () => {},
}

const ipcMain = {
  handle: (channel, fn) => handlers.set(channel, fn),
}

class BrowserWindow {
  constructor() {
    this.webContents = {
      // launch.cjs 的两处主动推送在这里变成事件流，由 HTTP 层转成 SSE
      send: (channel, payload) => pushEmitter.emit('push', { channel, payload }),
      openDevTools: () => {},
    }
  }
  loadURL() {}
  loadFile() {}
  on() {}
  isDestroyed() { return false }
}

// AppleScript 字符串转义，避免本地化标题里的引号/反斜杠破坏脚本。
const escapeAppleScriptString = (value) => String(value)
  .replace(/\\/g, '\\\\')
  .replace(/"/g, '\\"')

// 网页端没有 Electron 原生对话框，用本地化 title 生成 osascript prompt；title 缺失时保持
// 旧中文兜底，兼容非 launch.cjs 的旧调用方。
function buildChooseFolderPrompt(options) {
  const title = options && typeof options.title === 'string' && options.title.trim()
    ? options.title
    : '选择 Ocean 项目文件夹'
  return `POSIX path of (choose folder with prompt "${escapeAppleScriptString(title)}")`
}

// macOS 上用 osascript 弹原生目录选择框，替代 Electron 的 dialog.showOpenDialog。
// OCEAN_NO_DIALOG=1 时直接取消（测试/无 GUI 环境用，避免自动化测试弹出真实对话框）。
// 取消/无 GUI 环境时按 Electron 语义返回 { canceled: true, filePaths: [] }。
function chooseFolder(options) {
  if (process.env.OCEAN_NO_DIALOG) return Promise.resolve({ canceled: true, filePaths: [] })
  return new Promise((resolve) => {
    execFile(
      'osascript',
      ['-e', buildChooseFolderPrompt(options)],
      (err, stdout) => {
        if (err) return resolve({ canceled: true, filePaths: [] })
        const p = String(stdout || '').trim().replace(/\/+$/, '')
        if (!p) return resolve({ canceled: true, filePaths: [] })
        resolve({ canceled: false, filePaths: [p] })
      },
    )
  })
}

const dialog = {
  // 同时兼容 showOpenDialog(options) 与 showOpenDialog(browserWindow, options) 两种 Electron 签名。
  showOpenDialog: async (windowOrOptions, maybeOptions) => chooseFolder(maybeOptions ?? windowOrOptions),
}

module.exports = {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  handlers,
  pushEmitter,
  ready,
  userDataDir,
  buildChooseFolderPrompt,
}
