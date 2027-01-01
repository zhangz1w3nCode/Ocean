// Electron启动脚本（开发模式）
const { app, BrowserWindow, ipcMain, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const os = require('os')
const cliInstall = require('./cli-install.cjs')
const generalSettings = require('./server/generalSettings.cjs')
const i18n = require('./i18n.cjs')
const dialogOptions = require('./dialogOptions.cjs')
// 错误文案本地化的唯一 choke point：所有 ipcMain.handle 的返回值/异常在这里统一过一遍
// electron/i18n/errors/{zh,en}.json，界面侧（toast / inline / i18n 插值）不再分别接线。
// 必须在任何 handler 注册之前安装：下面的 webServerHost.cjs 在 require 时就会注册 handler。
// 语言延迟解析（handler 执行时才读当前项目），避免启动期项目未定就锁死语言。
// 词典/安装失败只降级成「不翻译」，不允许把应用启动打挂。
let errorI18n = null
try {
  errorI18n = require('./i18n/errors.cjs')
  errorI18n.installIpcErrorLocalization(ipcMain, {
    getLanguage: () => mainLanguage(),
    isDev: !app.isPackaged,
  })
} catch (error) {
  errorI18n = null
  console.warn('[i18n] 主进程错误文案映射未启用，错误文案将原样透出:', error)
}

// 网页端宿主：自己注册 web-server-* IPC handler；在网页端子进程内自动禁用
require('./server/webServerHost.cjs')

let mainWindow = null
let currentProjectPath = null  // 当前项目路径
// 资产索引管理器（设置 → 索引）：按当前项目懒创建，项目切换时丢弃
let assetIndexManager = null

// 应用配置文件路径（存储在用户目录）
const getAppConfigPath = () => {
  const userDir = app.getPath('userData')
  return path.join(userDir, 'flow-editor-config.json')
}

// 读取已落盘的 AppConfig.lastLanguage：无当前项目 / 项目没有语言记录时，原生对话框
// 的冷启动语言要和渲染层 resolveStartupLanguage 一致（lastLanguage 或 zh-CN）。
// 语言缓存失效后按需读盘（文件很小），以便立即看到渲染层刚通过 save-app-config 写入的新值。
const readPersistedLastLanguage = () => {
  try {
    const configPath = getAppConfigPath()
    if (!fs.existsSync(configPath)) return undefined
    const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
    return config && typeof config.lastLanguage === 'string' ? config.lastLanguage : undefined
  } catch {
    return undefined
  }
}

// 主进程当前语言：显式参数 > 当前实际项目 .ocean/setting/general.json > AppConfig.lastLanguage > 缺省 zh-CN。
// 项目选择页会通过 set-project-path(null) 清空 currentProjectPath；此时不能沿用
// flow-editor-config.json 的 lastProjectPath，否则页面已重置中文但原生对话框仍是旧项目语言；
// 但仍应沿用 lastLanguage，保证冷启动无项目时对话框语言与页面一致。
// 进程内缓存：项目内每个 handler 都会调用 mainLanguage()，若每次都读盘（general.json），
// 100 个 IPC 就是 100 次同步读。改为缓存最近一次结果，在「切换项目 / 保存通用设置 / 保存 AppConfig」时失效。
let mainLanguageCache = { projectPath: undefined, value: null }
const invalidateMainLanguageCache = () => { mainLanguageCache = { projectPath: undefined, value: null } }
const mainLanguage = (explicitLang) => {
  // 显式语言直接采用，不进缓存（避免把它记到项目键上）
  if (i18n.isSupportedLanguage(explicitLang)) return explicitLang
  const cacheKey = currentProjectPath || ''
  if (mainLanguageCache.projectPath === cacheKey && mainLanguageCache.value) return mainLanguageCache.value
  const value = i18n.resolveLanguage({
    explicitLang,
    appConfig: currentProjectPath
      ? { lastProjectPath: currentProjectPath, lastLanguage: readPersistedLastLanguage() }
      : { lastLanguage: readPersistedLastLanguage() },
    readGeneralSettings: generalSettings.readGeneralSettings,
  })
  mainLanguageCache = { projectPath: cacheKey, value }
  return value
}

// 生成路径 hash 作为项目 ID
const generateProjectId = (projectPath) => {
  return crypto.createHash('md5').update(projectPath).digest('hex').slice(0, 16)
}

// 获取当前项目路径
const getProjectRoot = () => {
  if (currentProjectPath) {
    return currentProjectPath
  }
  // 开发环境默认使用上级目录
  return path.join(__dirname, '..')
}

// 设置项目路径
const setProjectPath = (projectPath) => {
  currentProjectPath = typeof projectPath === 'string' && projectPath ? projectPath : null
  // 项目切换：语言缓存失效，下次 mainLanguage() 重新读取目标项目的 general.json
  invalidateMainLanguageCache()
  // 项目切换：索引管理器绑定项目路径，必须重建；进行中的 worker 结果按 generation 丢弃
  try { assetIndexManager?.dispose() } catch {}
  assetIndexManager = null
  if (!currentProjectPath) return
  // 网页端按目标项目的通用设置自动启停/跟随
  try { require('./server/webServerHost.cjs').syncProject(currentProjectPath) } catch {}
  // 同步更新 CLI 默认 root 配置，wrapper 脚本会读取
  try {
    const cliRootDir = path.join(os.homedir(), '.ocean')
    fs.mkdirSync(cliRootDir, { recursive: true })
    fs.writeFileSync(path.join(cliRootDir, 'cli-root'), currentProjectPath)
  } catch {
    // 忽略写入失败
  }
}

// 工作流数据存储目录（.ocean/workflows）
const getWorkflowsDir = () => {
  const dataDir = path.join(getProjectRoot(), '.ocean', 'workflows')
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
  return dataDir
}

// 节点数据存储目录（.ocean/nodes）
const getNodesDir = () => {
  const dataDir = path.join(getProjectRoot(), '.ocean', 'nodes')
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
  return dataDir
}

// 资源文件存储目录（.ocean/resources）
const getResourcesDir = () => {
  const dataDir = path.join(getProjectRoot(), '.ocean', 'resources')
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
  return dataDir
}

// 工具文件存储目录（agents）
const getAgentsDir = () => {
  const dataDir = path.join(getProjectRoot(), '.ocean', 'agents')
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
  return dataDir
}

// 知识库文件存储目录（.ocean/knowledges）
const getKnowledgesDir = () => {
  const dataDir = path.join(getProjectRoot(), '.ocean', 'knowledges')
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
  return dataDir
}

// 技能文件存储目录（skills）
const getSkillsDir = () => {
  const dataDir = path.join(getProjectRoot(), '.ocean', 'skills')
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
  return dataDir
}

// 获取技能子目录路径
const getSkillSubDir = (skillName, subDir) => {
  const skillDir = path.join(getSkillsDir(), skillName)
  const subDirPath = path.join(skillDir, subDir)
  if (!fs.existsSync(subDirPath)) {
    fs.mkdirSync(subDirPath, { recursive: true })
  }
  return subDirPath
}

// 获取所有工作流列表文件路径
const getAllWorkflowsFilePath = () => {
  return path.join(getWorkflowsDir(), 'workflows.json')
}

// 获取节点定义文件路径
const getNodeDefinitionsFilePath = () => {
  return path.join(getNodesDir(), 'definitions.json')
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.dev.cjs'),
      nodeIntegration: true,
      contextIsolation: false,
    },
  })

  // 判断是开发环境还是生产环境
  const devServerURL = process.env.VITE_DEV_SERVER_URL

  if (devServerURL) {
    // 开发环境：加载 Vite 开发服务器
    console.log('Loading from dev server:', devServerURL)
    mainWindow.loadURL(devServerURL)

    // 开发环境自动打开开发者工具
    mainWindow.webContents.openDevTools()
  } else {
    // 生产环境：加载打包后的 index.html
    const indexPath = path.join(__dirname, '..', 'dist', 'index.html')
    console.log('Loading from production build:', indexPath)
    mainWindow.loadFile(indexPath)
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(() => {
  // launchd/Finder 启动时 PATH 只有系统目录；恢复已安装 CLI 的目录注入，
  // 保证 App 内 bashTool 子进程可以直接解析 ocean。
  try { cliInstall.restoreCliOnAppPath({ homeDir: os.homedir() }) } catch {}
  createWindow()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow()
  }
})

// ===== IPC 通信 =====

ipcMain.handle('get-app-version', () => {
  return app.getVersion()
})

// ===== 工作流文件相关 IPC（Markdown 格式）=====

// ===== 资产审核托管（.ocean/.git + reviewQueue）=====
// 逻辑全部在 electron/core/*.ts（编译产物 electron/dist/core），handler 只做转调与错误包装
const reviewCore = () => ({
  assetWrite: require('./dist/core/asset-write.js'),
  actions: require('./dist/core/review-actions.js'),
  git: require('./dist/core/review-git.js'),
  queue: require('./dist/core/review-queue.js'),
  sync: require('./dist/core/review-sync.js'),
})

// 引用查询全部读线上 .ocean 磁盘内容，每次请求重新扫描，不做任何缓存。
const referenceCore = () => ({
  scan: require('./dist/core/asset-scan.js'),
  graph: require('./dist/core/reference-graph.js'),
  paths: require('./dist/core/review-paths.js'),
})

const parseReferenceSelector = (kind, name) => {
  const { paths } = referenceCore()
  if (typeof kind !== 'string' || !paths.isAssetKind(kind)) {
    return { error: i18n.tMain('prompts.unknownAssetType', mainLanguage(), { kind: String(kind ?? '') }) }
  }
  if (typeof name !== 'string') return { error: i18n.tMain('prompts.assetNameRequired', mainLanguage()) }
  const normalized = paths.normalizeAssetNameForKind(kind, name)
  if (!normalized) return { error: i18n.tMain('prompts.invalidAssetName', mainLanguage(), { name }) }
  return { kind, name: normalized }
}

const buildLiveReferenceGraph = (root) => {
  const { scan, graph } = referenceCore()
  return graph.buildReferenceGraph(scan.scanAssets(root))
}

// 统一写入：托管开启时入队，未开启时直落盘。返回值带上 queued 供前端提示
// source 不传时由 saveAsset 按线上是否存在推断（新建 = create / 更新 = update）。
// extra 透传给 saveAsset（如 replaceScopes 表示这些目录的直接子文件以调用方为准）
// skippedBinaryFiles：目录型资产里被丢弃的非文本文件（P1-A/P2-R2），必须透传到 UI/CLI，
// 否则用户会以为「编辑已保存」而实际被跳过。
// unchanged：托管态下剥离审核字段后与线上一致、什么都没入队（与 CLI 同一句提示），
// 不透传的话桌面端会静默，用户看不到「与线上无差异，未入队」。
// referenceUnresolved / non-asset referenceIgnored / referenceWarnings：与 CLI 的
// printWriteResult 同一份结构化结果，桌面端同样必须展示，否则保存含 [[unknown]] 时仍静默。
// malformed-wikilink 已在 referenceUnresolved 中逐条给出，warning 不再重复透传。
const toIpcSaveResult = (res) => {
  if (!res.success) return { success: false, error: res.error }
  const out = { success: true, queued: !!res.queued, timestamp: res.timestamp }
  if (res.unchanged) out.unchanged = true
  if (Array.isArray(res.skippedBinaryFiles) && res.skippedBinaryFiles.length > 0) {
    out.skippedBinaryFiles = res.skippedBinaryFiles
  }
  if (Array.isArray(res.referenceUnresolved) && res.referenceUnresolved.length > 0) {
    out.referenceUnresolved = res.referenceUnresolved
  }
  const ignored = Array.isArray(res.referenceIgnored)
    ? res.referenceIgnored.filter((link) => link && link.reason === 'non-asset')
    : []
  if (ignored.length > 0) out.referenceIgnored = ignored
  const warnings = Array.isArray(res.referenceWarnings)
    ? res.referenceWarnings.filter((warning) => warning && warning.code !== 'malformed-wikilink')
    : []
  if (warnings.length > 0) out.referenceWarnings = warnings
  return out
}

const saveAssetViaReview = (kind, name, files, source, extra) => {
  // 桌面端写入统一走这个函数（可单测）：避免 IPC 层自己硬编码 source，与 CLI 行为保持一致
  const { saveAssetFromDesktop } = require('./dist/source/desktop/assetSave.js')
  return toIpcSaveResult(saveAssetFromDesktop(getProjectRoot(), { kind, name, files, source, ...(extra || {}) }))
}

// 托管状态（none/managed/error）：error 不能当「未托管」处理，否则会绕过审核直写线上
const reviewManagedState = () => {
  try {
    return reviewCore().assetWrite.reviewManagedState(getProjectRoot())
  } catch (error) {
    return { state: 'error', error: String(error) }
  }
}

// 托管开启时结构性操作（删除/重命名/建目录）统一关闭（D6：没有直写逃生口）
// 仓库不可用（error）时同样拒绝，并带上 git stderr
// 结构性动作以逻辑 key 传入：
// - 向 core 的 structuralWriteBlock 仍传中文动作（core 文案不在本次范围，行为保持不变）；
// - launch.cjs 自己的 catch 兜底文案按当前语言本地化。
const structuralBlock = (actionKey) => {
  const lang = mainLanguage()
  const coreAction = i18n.tMain(`prompts.action.${actionKey}`, i18n.DEFAULT_LANGUAGE)
  try {
    return reviewCore().assetWrite.structuralWriteBlock(getProjectRoot(), coreAction)
  } catch (error) {
    return i18n.tMain('prompts.assetHostingCheckFailedRefuse', lang, {
      action: i18n.tMain(`prompts.action.${actionKey}`, lang),
      error: String(error),
    })
  }
}

// ===== 工作流文件夹操作 IPC（新版文件夹结构）=====

// 获取工作流文件夹路径
const getWorkflowFolderPath = (name) => {
  return path.join(getWorkflowsDir(), name)
}

// 获取工作流meta-data目录路径
const getWorkflowMetaDataPath = (name) => {
  return path.join(getWorkflowFolderPath(name), 'meta-data')
}

// 创建工作流文件夹
ipcMain.handle('create-workflow-folder', (_, name) => {
  try {
    // 托管开启时目录只在审核通过时创建：这里不落盘，避免未审内容出现在资产目录（D1）
    const state = reviewManagedState()
    if (state.state === 'error') {
      return { success: false, error: i18n.tMain('prompts.assetHostingUnavailableRefuseCreateDir', mainLanguage(), { error: state.error }) }
    }
    if (state.state === 'managed') return { success: true, queued: true }
    const folderPath = getWorkflowFolderPath(name)
    const metaDataPath = getWorkflowMetaDataPath(name)

    // 创建工作流文件夹
    if (!fs.existsSync(folderPath)) {
      fs.mkdirSync(folderPath, { recursive: true })
    }

    // 创建meta-data目录
    if (!fs.existsSync(metaDataPath)) {
      fs.mkdirSync(metaDataPath, { recursive: true })
    }

    return { success: true, folderPath }
  } catch (error) {
    console.error('创建工作流文件夹失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载工作流文件夹的WORKFLOW.md内容
ipcMain.handle('load-workflow-md', (_, name) => {
  try {
    const filePath = path.join(getWorkflowFolderPath(name), 'WORKFLOW.md')
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null, mtime: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const stats = fs.statSync(filePath)
    return { success: true, content, mtime: stats.mtime.toISOString() }
  } catch (error) {
    console.error('加载WORKFLOW.md失败:', error)
    return { success: false, error: String(error), content: null, mtime: null }
  }
})

// 保存工作流文件夹的WORKFLOW.md内容（走统一写入入口：托管时入队）
ipcMain.handle('save-workflow-md', (_, name, content) => {
  try {
    return saveAssetViaReview('workflows', name, [{ relPath: 'WORKFLOW.md', content }])
  } catch (error) {
    console.error('保存WORKFLOW.md失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载工作流的flow.json
ipcMain.handle('load-workflow-flow-json', (_, name) => {
  try {
    const filePath = path.join(getWorkflowMetaDataPath(name), 'flow.json')
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null, mtime: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const stats = fs.statSync(filePath)
    return { success: true, content, mtime: stats.mtime.toISOString() }
  } catch (error) {
    console.error('加载flow.json失败:', error)
    return { success: false, error: String(error), content: null, mtime: null }
  }
})

// 一次保存整份工作流资产：WORKFLOW.md + meta-data/flow.json + 局部节点 nodes/*.md 进同一条快照
// （托管时一次待审）。载荷 → 文件集的映射在 dist/source/desktop/workflowAssetSave.js（可单测）。
ipcMain.handle('save-workflow-asset', (_, name, payload) => {
  try {
    const { saveWorkflowAssetFromDesktop } = require('./dist/source/desktop/workflowAssetSave.js')
    return toIpcSaveResult(saveWorkflowAssetFromDesktop(getProjectRoot(), name, payload || {}))
  } catch (error) {
    console.error('保存工作流资产失败:', error)
    return { success: false, error: String(error) }
  }
})

// 保存工作流的flow.json（走统一写入入口：托管时入队）
ipcMain.handle('save-workflow-flow-json', (_, name, content) => {
  try {
    return saveAssetViaReview('workflows', name, [{ relPath: 'meta-data/flow.json', content }])
  } catch (error) {
    console.error('保存flow.json失败:', error)
    return { success: false, error: String(error) }
  }
})

// 旧单文件工作流（.ocean/workflows/<name>.md）：只读检测，供列表页横幅提示（P2-24）
ipcMain.handle('load-legacy-workflows', () => {
  try {
    const workflowsDir = getWorkflowsDir()
    if (!fs.existsSync(workflowsDir)) return { success: true, files: [] }
    const files = fs.readdirSync(workflowsDir, { withFileTypes: true })
      .filter((dirent) => dirent.isFile() && dirent.name.toLowerCase().endsWith('.md'))
      .map((dirent) => dirent.name.replace(/\.md$/i, ''))
      .sort()
    return { success: true, files }
  } catch (error) {
    console.error('检测旧单文件工作流失败:', error)
    return { success: false, error: String(error), files: [] }
  }
})

// 加载所有工作流文件夹列表（返回所有文件夹名）
ipcMain.handle('load-all-workflow-folders', () => {
  try {
    const workflowsDir = getWorkflowsDir()
    if (!fs.existsSync(workflowsDir)) {
      return { success: true, folders: [] }
    }
    const folders = fs.readdirSync(workflowsDir, { withFileTypes: true })
      .filter(dirent => dirent.isDirectory())
      .map(dirent => dirent.name)
    return { success: true, folders }
  } catch (error) {
    console.error('加载工作流文件夹列表失败:', error)
    return { success: false, error: String(error), folders: [] }
  }
})

// 删除工作流文件夹
ipcMain.handle('delete-workflow-folder', (_, name) => {
  try {
    const blocked = structuralBlock('delete')
    if (blocked) return { success: false, error: blocked }
    const folderPath = getWorkflowFolderPath(name)
    if (fs.existsSync(folderPath)) {
      fs.rmSync(folderPath, { recursive: true, force: true })
    }
    return { success: true }
  } catch (error) {
    console.error('删除工作流文件夹失败:', error)
    return { success: false, error: String(error) }
  }
})

// 重命名工作流文件夹
ipcMain.handle('rename-workflow-folder', (_, oldName, newName) => {
  try {
    // 重命名直接改线上目录，与「入队后再落盘」冲突，托管开启时先关闭
    const blocked = structuralBlock('rename')
    if (blocked) return { success: false, error: blocked }
    const oldPath = getWorkflowFolderPath(oldName)
    const newPath = getWorkflowFolderPath(newName)
    if (fs.existsSync(oldPath)) {
      fs.renameSync(oldPath, newPath)
    }
    return { success: true }
  } catch (error) {
    console.error('重命名工作流文件夹失败:', error)
    return { success: false, error: String(error) }
  }
})

// ===== 工作流实例相关 IPC =====

// 列出所有工作流实例（扫描 .ocean/workflows/*/instance/*/ 目录，解析 process.md frontmatter）
ipcMain.handle('list-workflow-instances', () => {
  try {
    const workflowsDir = getWorkflowsDir()
    if (!fs.existsSync(workflowsDir)) {
      return { success: true, instances: [] }
    }
    const instances = []
    const workflowDirs = fs.readdirSync(workflowsDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
    for (const wfName of workflowDirs) {
      const instanceDir = path.join(workflowsDir, wfName, 'instance')
      if (!fs.existsSync(instanceDir)) continue
      const instanceDirs = fs.readdirSync(instanceDir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name)
      for (const instId of instanceDirs) {
        const instPath = path.join(instanceDir, instId)
        const stat = fs.statSync(instPath)
        // 统计产物数量（artifacts/{node}/{invoke}/detail.md）
        let artifactCount = 0
        const artDir = path.join(instPath, 'artifacts')
        if (fs.existsSync(artDir)) {
          const nodeDirs = fs.readdirSync(artDir, { withFileTypes: true }).filter(d => d.isDirectory())
          for (const nd of nodeDirs) {
            const invokeDir = path.join(artDir, nd.name)
            if (fs.existsSync(invokeDir)) {
              artifactCount += fs.readdirSync(invokeDir, { withFileTypes: true }).filter(d => d.isDirectory()).length
            }
          }
        }
        // 从 status.json 读取状态
        let status = 'unknown'
        let initialInput = null
        let currentName = ''
        let step = 0
        let loopCount = 0
        let retryCount = 0
        let lastNode = null
        let completedNodes = []
        const statusJsonPath = path.join(instPath, 'status.json')
        if (fs.existsSync(statusJsonPath)) {
          try {
            const s = JSON.parse(fs.readFileSync(statusJsonPath, 'utf-8'))
            if (s.status) status = s.status
            if (s.initial_input) initialInput = s.initial_input
            if (s.current_name) currentName = s.current_name
            if (s.step != null) step = s.step
            if (s.loop_count != null) loopCount = s.loop_count
            if (s.retry_count != null) retryCount = s.retry_count
            if (s.last_node) lastNode = s.last_node
            if (Array.isArray(s.completed)) completedNodes = s.completed
          } catch (e) { console.error('status.json 解析失败:', e.message) }
        }
        // 从 trace.jsonl 读取创建时间（比文件系统 birthtime 更准确）
        let createdAt = stat.birthtime.toISOString()
        const traceJsonlPath = path.join(instPath, 'trace', 'trace.jsonl')
        if (fs.existsSync(traceJsonlPath)) {
          const firstLine = fs.readFileSync(traceJsonlPath, 'utf-8').split('\n')[0]
          try {
            const firstEntry = JSON.parse(firstLine)
            if (firstEntry.ts) createdAt = firstEntry.ts
          } catch (e) {}
        }
        instances.push({
          instanceId: instId,
          workflowName: wfName,
          createdAt,
          updatedAt: stat.mtime.toISOString(),
          status,
          initialInput,
          currentName,
          step,
          loopCount,
          retryCount,
          lastNode,
          completedNodes,
          artifactCount,
        })
      }
    }
    instances.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    return { success: true, instances }
  } catch (error) {
    console.error('列出工作流实例失败:', error)
    return { success: false, error: String(error), instances: [] }
  }
})

// 读取实例文件内容
ipcMain.handle('read-instance-file', (_, workflowName, instanceId, fileName) => {
  try {
    // 防止路径穿越
    if (workflowName.includes('..') || instanceId.includes('..') || fileName.includes('..')) {
      return { success: false, error: 'Invalid path' }
    }
    const filePath = path.join(getWorkflowsDir(), workflowName, 'instance', instanceId, fileName)
    if (!fs.existsSync(filePath)) {
      return { success: false, error: 'File not found' }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    return { success: true, content }
  } catch (error) {
    console.error('读取实例文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// ===== 按文件的独立解析器（供 buildInstanceDetail 全量读和 watcher 按需增量读共用） =====
// filename → 字段映射，watcher 只读变化的文件，不需全量重读 + diffDetail 比较

function parseProcess(instDir) {
  let completedNodes = []
  let currentName = ''
  let wfStatus = 'unknown'
  let wfStep = 0, wfLoopCount = 0, wfRetryCount = 0
  const statusPath = path.join(instDir, 'status.json')
  if (fs.existsSync(statusPath)) {
    try {
      const s = JSON.parse(fs.readFileSync(statusPath, 'utf-8'))
      if (s.status) wfStatus = s.status
      if (s.step != null) wfStep = s.step
      if (s.loop_count != null) wfLoopCount = s.loop_count
      if (s.retry_count != null) wfRetryCount = s.retry_count
      if (s.current_name) currentName = s.current_name
      if (Array.isArray(s.completed)) completedNodes = s.completed
    } catch (e) { console.error('status.json 解析失败:', e.message) }
  }
  return { completedNodes, currentName, wfStatus, wfStep, wfLoopCount, wfRetryCount }
}

function parseTrace(instDir) {
  let traceLog = ''
  let trace = []
  const tracePath = path.join(instDir, 'trace', 'trace.jsonl')
  if (fs.existsSync(tracePath)) {
    traceLog = fs.readFileSync(tracePath, 'utf-8')
    for (const line of traceLog.split('\n')) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line)
        if (!entry.node || !entry.invoke || !entry.status) continue
        const existing = trace.find(e => e.node === entry.node && e.invoke === entry.invoke)
        if (existing) {
          existing.status = entry.status
          if (entry.branch) existing.branch = entry.branch
          if (entry.status === 'completed') existing.completedTime = entry.ts
        } else {
          trace.push({ status: entry.status, node: entry.node, invoke: entry.invoke, branch: entry.branch || null, time: entry.ts, completedTime: null })
        }
      } catch (e) {}
    }
  }
  return { traceLog, trace }
}

function parseArtifacts(instDir) {
  const artifacts = []
  const artDir = path.join(instDir, 'artifacts')
  if (fs.existsSync(artDir)) {
    const nodeDirs = fs.readdirSync(artDir, { withFileTypes: true }).filter(d => d.isDirectory())
    for (const nd of nodeDirs) {
      const invokeDir = path.join(artDir, nd.name)
      const invokeDirs = fs.readdirSync(invokeDir, { withFileTypes: true }).filter(d => d.isDirectory())
      for (const id of invokeDirs) {
        const invokePath = path.join(invokeDir, id.name)
        const versionDirs = fs.readdirSync(invokePath, { withFileTypes: true })
          .filter(d => d.isDirectory() && /^v\d+$/.test(d.name))
          .map(d => d.name)
          .sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)))
        
        if (versionDirs.length > 0) {
          for (const ver of versionDirs) {
            const detailPath = path.join(invokePath, ver, 'detail.md')
            if (fs.existsSync(detailPath)) {
              const content = fs.readFileSync(detailPath, 'utf-8')
              const stat = fs.statSync(detailPath)
              artifacts.push({ nodeName: nd.name, invokeId: id.name, version: ver, content, updatedAt: stat.mtime.toISOString() })
            }
          }
          // Backward compat: old-style detail.md at root when v1 not in versionDirs
          if (!versionDirs.includes('v1')) {
            const oldDetailPath = path.join(invokePath, 'detail.md')
            if (fs.existsSync(oldDetailPath)) {
              const content = fs.readFileSync(oldDetailPath, 'utf-8')
              const stat = fs.statSync(oldDetailPath)
              artifacts.push({ nodeName: nd.name, invokeId: id.name, version: 'v1', content, updatedAt: stat.mtime.toISOString() })
            }
          }
        } else {
          const detailPath = path.join(invokePath, 'detail.md')
          if (fs.existsSync(detailPath)) {
            const content = fs.readFileSync(detailPath, 'utf-8')
            const stat = fs.statSync(detailPath)
            artifacts.push({ nodeName: nd.name, invokeId: id.name, version: 'v1', content, updatedAt: stat.mtime.toISOString() })
          }
        }
      }
    }
  }
  artifacts.sort((a, b) => a.invokeId.localeCompare(b.invokeId))
  return { artifacts }
}

function parseContext(instDir) {
  let contextMd = ''
  const contextPath = path.join(instDir, 'context.md')
  if (fs.existsSync(contextPath)) contextMd = fs.readFileSync(contextPath, 'utf-8')
  return { contextMd }
}

function parseInstanceMd(instDir) {
  let instanceMd = ''
  const instMdPath = path.join(instDir, 'instance.md')
  if (fs.existsSync(instMdPath)) instanceMd = fs.readFileSync(instMdPath, 'utf-8')
  return { instanceMd }
}

// 实例详情一律以「实例化那一刻」的 flow.json 快照为准；无快照或快照不可用时回退到源工作流定义。
// 与执行侧保持一致（electron/core/executor.ts 的 loadFlow）。
function readFlowData(workflowName, instanceId) {
  const sourcePath = path.join(getWorkflowsDir(), workflowName, 'meta-data', 'flow.json')
  const snapshotPath = instanceId
    ? path.join(getWorkflowsDir(), workflowName, 'instance', instanceId, 'meta-data', 'flow.json')
    : null

  const tryRead = (p) => {
    try {
      return { ok: true, value: JSON.parse(fs.readFileSync(p, 'utf-8')) }
    } catch (e) {
      return { ok: false, error: e }
    }
  }

  if (snapshotPath && fs.existsSync(snapshotPath)) {
    const snap = tryRead(snapshotPath)
    if (snap.ok) return { flowData: snap.value }
    console.error('实例快照不可用，回退源工作流定义:', snapshotPath, snap.error)
  }

  if (fs.existsSync(sourcePath)) {
    const src = tryRead(sourcePath)
    if (src.ok) return { flowData: src.value }
    console.error('解析 flow.json 失败:', sourcePath, src.error)
  }

  return { flowData: null }
}

// 实例详情构建：被 read-instance-detail（一次性读）与 subscribe-instance-detail（fs.watch 推送初始快照）共用
function buildInstanceDetail(workflowName, instanceId) {
  try {
    if (workflowName.includes('..') || instanceId.includes('..')) return { success: false, error: 'Invalid path' }
    const instDir = path.join(getWorkflowsDir(), workflowName, 'instance', instanceId)
    const resolvedInstDir = path.resolve(instDir)
    if (!resolvedInstDir.startsWith(path.resolve(getWorkflowsDir()) + path.sep)) return { success: false, error: 'Invalid path' }
    if (!fs.existsSync(instDir)) return { success: false, error: 'Instance not found' }
    return {
      success: true,
      detail: {
        ...parseProcess(instDir),
        ...parseTrace(instDir),
        ...parseArtifacts(instDir),
        ...parseContext(instDir),
        ...parseInstanceMd(instDir),
        ...readFlowData(workflowName, instanceId),
      },
    }
  } catch (error) {
    console.error('读取实例详情失败:', error)
    return { success: false, error: String(error) }
  }
}

ipcMain.handle('read-instance-detail', (_, workflowName, instanceId) => buildInstanceDetail(workflowName, instanceId))

// ===== 实例详情实时推送（fs.watch → 按 filename 路由只读变化文件 → webContents.send） =====
// fs.watch 回调提供 filename，按文件路由只重读变化的文件并计算其字段，
// 不再全量重读所有文件 + diffDetail 比较。filename 为 null 或未识别时兜底全量重读。
let _instanceWatcher = null

function stopInstanceWatcher() {
  if (!_instanceWatcher) return
  if (_instanceWatcher.watcher) _instanceWatcher.watcher.close()
  if (_instanceWatcher.timer) clearTimeout(_instanceWatcher.timer)
  _instanceWatcher = null
}

// filename → 解析器映射；返回 null 表示需要全量兜底
function parseByFilename(instDir, workflowName, instanceId, filename) {
  if (!filename) return null
  const f = filename.replace(/\\\\/g, '/')
  if (f.includes('trace')) return parseTrace(instDir)
  if (f.includes('status.json')) return parseProcess(instDir)
  if (f.includes('artifacts')) return parseArtifacts(instDir)
  if (f.includes('context.md')) return parseContext(instDir)
  if (f.includes('instance.md')) return parseInstanceMd(instDir)
  if (f.includes('flow.json')) return readFlowData(workflowName, instanceId)
  return null
}

ipcMain.handle('subscribe-instance-detail', (_event, workflowName, instanceId) => {
  stopInstanceWatcher()
  const initial = buildInstanceDetail(workflowName, instanceId)
  if (!initial.success) return initial
  const instDir = path.join(getWorkflowsDir(), workflowName, 'instance', instanceId)
  _instanceWatcher = { workflowName, instanceId, watcher: null, timer: null, changedFiles: new Set() }
  try {
    // macOS fs.watch recursive 覆盖 trace/process.md/artifacts/context.md/instance.md
    _instanceWatcher.watcher = fs.watch(instDir, { recursive: true }, (_eventType, filename) => {
      const w = _instanceWatcher
      if (!w || w.workflowName !== workflowName || w.instanceId !== instanceId) return
      // 收集变化的 filename 到 Set，debounce 后统一处理
      w.changedFiles.add(filename)
      if (w.timer) clearTimeout(w.timer)
      w.timer = setTimeout(() => {
        const w2 = _instanceWatcher
        if (!w2 || w2.workflowName !== workflowName || w2.instanceId !== instanceId) return
        const files = w2.changedFiles
        w2.changedFiles = new Set()
        w2.timer = null
        if (!files.size) return
        // 遍历变化的文件，只读变化的文件并计算其字段
        let needFullRebuild = false
        const delta = {}
        for (const fn of files) {
          const partial = parseByFilename(instDir, workflowName, instanceId, fn)
          if (partial) {
            Object.assign(delta, partial)
          } else {
            // filename 为 null 或未识别 → 全量兜底
            needFullRebuild = true
            break
          }
        }
        if (needFullRebuild) {
          const fresh = buildInstanceDetail(workflowName, instanceId)
          if (fresh.success) mainWindow?.webContents?.send('instance-detail-delta', fresh.detail)
        } else if (Object.keys(delta).length > 0) {
          mainWindow?.webContents?.send('instance-detail-delta', delta)
        }
      }, 150)
    })
  } catch (e) {
    console.error('实例详情 fs.watch 失败:', e)
  }
  return initial
})
ipcMain.handle('unsubscribe-instance-detail', () => {
  stopInstanceWatcher()
  return { success: true }
})


// 保存节点文件（Markdown格式，以名称命名；走统一写入入口）
ipcMain.handle('save-node-file', (_, name, content) => {
  try {
    return saveAssetViaReview('nodes', name, [{ relPath: `${name}.md`, content }])
  } catch (error) {
    console.error('保存节点文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载单个节点文件内容
ipcMain.handle('load-node-file', (_, name) => {
  try {
    const nodesDir = getNodesDir()
    const filePath = path.join(nodesDir, `${name}.md`)
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null, mtime: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const stats = fs.statSync(filePath)
    return { success: true, content, mtime: stats.mtime.toISOString() }
  } catch (error) {
    console.error('加载节点文件失败:', error)
    return { success: false, error: String(error), content: null, mtime: null }
  }
})

// 删除单个节点文件
ipcMain.handle('delete-node-file', (_, name) => {
  try {
    const blocked = structuralBlock('delete')
    if (blocked) return { success: false, error: blocked }
    const nodesDir = getNodesDir()
    const filePath = path.join(nodesDir, `${name}.md`)
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
    return { success: true }
  } catch (error) {
    console.error('删除节点文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载所有节点文件列表（返回所有 .md 文件名）
ipcMain.handle('load-all-node-files', () => {
  try {
    const nodesDir = getNodesDir()
    if (!fs.existsSync(nodesDir)) {
      return { success: true, files: [] }
    }
    const files = fs.readdirSync(nodesDir)
      .filter(file => file.endsWith('.md'))
      .map(file => file)
    return { success: true, files }
  } catch (error) {
    console.error('加载节点文件列表失败:', error)
    return { success: false, error: String(error), files: [] }
  }
})

// ===== 局部节点文件相关 IPC（存储在工作流的nodes目录下）=====

// 获取工作流局部节点目录路径
const getWorkflowLocalNodesPath = (workflowName) => {
  return path.join(getWorkflowFolderPath(workflowName), 'nodes')
}

// 保存局部节点文件
// 审核托管中不直写线上（P1-B）：局部节点随「保存工作流」一起入队，一次保存 = 一条快照。
ipcMain.handle('save-local-node', (_, workflowName, nodeName, content) => {
  try {
    const { writeLocalNodeDirect } = require('./dist/source/desktop/workflowAssetSave.js')
    const nodesDir = getWorkflowLocalNodesPath(workflowName)
    return writeLocalNodeDirect(getProjectRoot(), path.join(nodesDir, `${nodeName}.md`), content)
  } catch (error) {
    console.error('保存局部节点文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载局部节点文件
ipcMain.handle('load-local-node', (_, workflowName, nodeName) => {
  try {
    const nodesDir = getWorkflowLocalNodesPath(workflowName)
    const filePath = path.join(nodesDir, `${nodeName}.md`)
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null, mtime: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const stats = fs.statSync(filePath)
    return { success: true, content, mtime: stats.mtime.toISOString() }
  } catch (error) {
    console.error('加载局部节点文件失败:', error)
    return { success: false, error: String(error), content: null, mtime: null }
  }
})

// 加载所有局部节点文件列表
ipcMain.handle('load-all-local-nodes', (_, workflowName) => {
  try {
    const nodesDir = getWorkflowLocalNodesPath(workflowName)
    if (!fs.existsSync(nodesDir)) {
      return { success: true, files: [] }
    }
    const files = fs.readdirSync(nodesDir)
      .filter(file => file.endsWith('.md'))
      .map(file => file)
    return { success: true, files }
  } catch (error) {
    console.error('加载局部节点文件列表失败:', error)
    return { success: false, error: String(error), files: [] }
  }
})

// 删除局部节点文件
// 审核托管中删除同样随工作流保存生效（删掉节点后保存 → 快照里没有它 → 通过时 prune 删除）
ipcMain.handle('delete-local-node', (_, workflowName, nodeName) => {
  try {
    const { localNodeDirectWriteBlock } = require('./dist/source/desktop/workflowAssetSave.js')
    const blocked = localNodeDirectWriteBlock(getProjectRoot(), '删除局部节点')
    if (blocked) return { success: false, error: blocked }
    const nodesDir = getWorkflowLocalNodesPath(workflowName)
    const filePath = path.join(nodesDir, `${nodeName}.md`)
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
    return { success: true }
  } catch (error) {
    console.error('删除局部节点文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// ===== 资源文件相关 IPC =====

// 保存资源文件（Markdown格式，以名称命名；走统一写入入口）
ipcMain.handle('save-resource-file', (_, name, content) => {
  try {
    return saveAssetViaReview('resources', name, [{ relPath: `${name}.md`, content }])
  } catch (error) {
    console.error('保存资源文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载单个资源文件内容
ipcMain.handle('load-resource-file', (_, name) => {
  try {
    const resourcesDir = getResourcesDir()
    const filePath = path.join(resourcesDir, `${name}.md`)
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null, mtime: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const stats = fs.statSync(filePath)
    return { success: true, content, mtime: stats.mtime.toISOString() }
  } catch (error) {
    console.error('加载资源文件失败:', error)
    return { success: false, error: String(error), content: null, mtime: null }
  }
})

// 删除单个资源文件
ipcMain.handle('delete-resource-file', (_, name) => {
  try {
    const blocked = structuralBlock('delete')
    if (blocked) return { success: false, error: blocked }
    const resourcesDir = getResourcesDir()
    const filePath = path.join(resourcesDir, `${name}.md`)
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
    return { success: true }
  } catch (error) {
    console.error('删除资源文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载所有资源文件列表（返回所有 .md 文件名）
ipcMain.handle('load-all-resource-files', () => {
  try {
    const resourcesDir = getResourcesDir()
    if (!fs.existsSync(resourcesDir)) {
      return { success: true, files: [] }
    }
    const files = fs.readdirSync(resourcesDir)
      .filter(file => file.endsWith('.md'))
      .map(file => file) // 返回完整文件名，如 "节点命名规范.md"
    return { success: true, files }
  } catch (error) {
    console.error('加载资源文件列表失败:', error)
    return { success: false, error: String(error), files: [] }
  }
})

// ===== 智能体文件相关 IPC =====

// 保存智能体文件（Markdown格式，以名称命名；走统一写入入口）
ipcMain.handle('save-agent-file', (_, name, content) => {
  try {
    return saveAssetViaReview('agents', name, [{ relPath: `${name}.md`, content }])
  } catch (error) {
    console.error('保存智能体文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载单个智能体文件内容
ipcMain.handle('load-agent-file', (_, name) => {
  try {
    const agentsDir = getAgentsDir()
    const filePath = path.join(agentsDir, `${name}.md`)
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null, mtime: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const stats = fs.statSync(filePath)
    return { success: true, content, mtime: stats.mtime.toISOString() }
  } catch (error) {
    console.error('加载智能体文件失败:', error)
    return { success: false, error: String(error), content: null, mtime: null }
  }
})

// 删除单个智能体文件
ipcMain.handle('delete-agent-file', (_, name) => {
  try {
    const blocked = structuralBlock('delete')
    if (blocked) return { success: false, error: blocked }
    const agentsDir = getAgentsDir()
    const filePath = path.join(agentsDir, `${name}.md`)
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
    return { success: true }
  } catch (error) {
    console.error('删除智能体文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载所有智能体文件列表（返回所有 .md 文件名）
ipcMain.handle('load-all-agent-files', () => {
  try {
    const agentsDir = getAgentsDir()
    if (!fs.existsSync(agentsDir)) {
      return { success: true, files: [] }
    }
    const files = fs.readdirSync(agentsDir)
      .filter(file => file.endsWith('.md'))
      .map(file => file)
    return { success: true, files }
  } catch (error) {
    console.error('加载智能体文件列表失败:', error)
    return { success: false, error: String(error), files: [] }
  }
})

// ===== 知识库文件相关 IPC =====

// 需要排除的目录名（隐藏目录和版本控制目录）
const EXCLUDED_DIRS = new Set(['.git', '.svn', '.hg', '.DS_Store', 'node_modules'])

// 递归扫描目录获取所有 .md 文件（返回相对于 baseDir 的路径）
const scanDirRecursive = (dir, baseDir = dir, result = []) => {
  if (!fs.existsSync(dir)) return result
  const items = fs.readdirSync(dir)
  for (const item of items) {
    if (EXCLUDED_DIRS.has(item) || item.startsWith('.')) continue
    const fullPath = path.join(dir, item)
    const stat = fs.statSync(fullPath)
    if (stat.isDirectory()) {
      scanDirRecursive(fullPath, baseDir, result)
    } else if (item.endsWith('.md')) {
      const relativePath = path.relative(baseDir, fullPath)
      result.push(relativePath)
    }
  }
  return result
}

// 保存知识库文件（Markdown格式，支持子目录路径，如 "backend/api"；走统一写入入口）
ipcMain.handle('save-knowledge-file', (_, name, content) => {
  try {
    return saveAssetViaReview('knowledges', name, [{ relPath: `${name}.md`, content }])
  } catch (error) {
    console.error('保存知识库文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载单个知识库文件内容（支持子目录路径，如 "backend/api"）
ipcMain.handle('load-knowledge-file', (_, name) => {
  try {
    const knowledgesDir = getKnowledgesDir()
    const filePath = path.join(knowledgesDir, `${name}.md`)
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null, mtime: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const stats = fs.statSync(filePath)
    return { success: true, content, mtime: stats.mtime.toISOString() }
  } catch (error) {
    console.error('加载知识库文件失败:', error)
    return { success: false, error: String(error), content: null, mtime: null }
  }
})

// 删除单个知识库文件（支持子目录路径）
ipcMain.handle('delete-knowledge-file', (_, name) => {
  try {
    const blocked = structuralBlock('delete')
    if (blocked) return { success: false, error: blocked }
    const knowledgesDir = getKnowledgesDir()
    const filePath = path.join(knowledgesDir, `${name}.md`)
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
    return { success: true }
  } catch (error) {
    console.error('删除知识库文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载所有知识库文件列表（递归扫描子目录，返回相对路径格式的文件名）
ipcMain.handle('load-all-knowledge-files', () => {
  try {
    const knowledgesDir = getKnowledgesDir()
    if (!fs.existsSync(knowledgesDir)) {
      return { success: true, files: [] }
    }
    const files = scanDirRecursive(knowledgesDir)
    return { success: true, files }
  } catch (error) {
    console.error('加载知识库文件列表失败:', error)
    return { success: false, error: String(error), files: [] }
  }
})

// 获取知识库目录下的所有子文件夹列表（树形结构）
ipcMain.handle('list-knowledge-folders', () => {
  try {
    const knowledgesDir = getKnowledgesDir()
    if (!fs.existsSync(knowledgesDir)) {
      return { success: true, folders: [] }
    }

    // 递归扫描子目录，返回树形结构
    const scanFolders = (dir, basePath = '') => {
      const folders = []
      if (!fs.existsSync(dir)) return folders
      const items = fs.readdirSync(dir)
      for (const item of items) {
        if (EXCLUDED_DIRS.has(item) || item.startsWith('.')) continue
        const fullPath = path.join(dir, item)
        const stat = fs.statSync(fullPath)
        if (stat.isDirectory()) {
          const folderPath = basePath ? `${basePath}/${item}` : item
          folders.push({
            name: item,
            path: folderPath,
            children: scanFolders(fullPath, folderPath),
          })
        }
      }
      return folders
    }

    const folders = scanFolders(knowledgesDir)
    return { success: true, folders }
  } catch (error) {
    console.error('获取知识库文件夹列表失败:', error)
    return { success: false, error: String(error), folders: [] }
  }
})

// ===== 项目相关 IPC =====

// 打开文件夹选择对话框
ipcMain.handle('open-folder-dialog', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, dialogOptions.buildOpenFolderDialogOptions(mainLanguage()))

    if (result.canceled || result.filePaths.length === 0) {
      return { success: true, path: null }
    }

    return { success: true, path: result.filePaths[0] }
  } catch (error) {
    console.error('打开文件夹对话框失败:', error)
    return { success: false, error: String(error), path: null }
  }
})

// 选择工作流导出包的保存路径（仅弹对话框，不写文件；打包由渲染进程直连 dist 模块完成）
ipcMain.handle('pick-workflow-package-export-path', async (_, defaultFileName) => {
  try {
    const result = await dialog.showSaveDialog(mainWindow, dialogOptions.buildExportWorkflowDialogOptions(mainLanguage(), {
      defaultFileName,
      downloadsDir: app.getPath('downloads'),
    }))
    if (result.canceled || !result.filePath) return { success: true, path: null }
    return { success: true, path: result.filePath }
  } catch (error) {
    console.error('选择导出路径失败:', error)
    return { success: false, error: String(error), path: null }
  }
})

// 选择要导入的工作流包文件
ipcMain.handle('pick-workflow-package-import-path', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, dialogOptions.buildImportWorkflowDialogOptions(mainLanguage()))
    if (result.canceled || result.filePaths.length === 0) return { success: true, path: null }
    return { success: true, path: result.filePaths[0] }
  } catch (error) {
    console.error('选择导入文件失败:', error)
    return { success: false, error: String(error), path: null }
  }
})

// 加载应用配置
ipcMain.handle('load-app-config', () => {
  try {
    const configPath = getAppConfigPath()
    if (!fs.existsSync(configPath)) {
      // 返回默认配置
      return {
        success: true,
        config: {
          recentProjects: [],
          lastProjectPath: null,
          maxRecentProjects: 10,
          sidebarNavOrder: ['agents', 'knowledges', 'workflows', 'nodes', 'resources'],
          assetRoot: 'claude',
        }
      }
    }
    const content = fs.readFileSync(configPath, 'utf-8')
    const config = JSON.parse(content)
    return { success: true, config }
  } catch (error) {
    console.error('加载应用配置失败:', error)
    return {
      success: false,
      error: String(error),
      config: {
        recentProjects: [],
        lastProjectPath: null,
        maxRecentProjects: 10,
        sidebarNavOrder: ['agents', 'knowledges', 'workflows', 'nodes', 'resources'],
        assetRoot: 'claude',
      }
    }
  }
})

// 保存应用配置
ipcMain.handle('save-app-config', (_, config) => {
  try {
    const configPath = getAppConfigPath()
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8')
    // AppConfig 也可能更新 lastLanguage（无项目冷启动回落）：写入后让语言缓存失效。
    invalidateMainLanguageCache()
    return { success: true }
  } catch (error) {
    console.error('保存应用配置失败:', error)
    return { success: false, error: String(error) }
  }
})

// ===== 通用设置（项目级，存储在 <项目>/.ocean/setting/general.json）=====

// 加载通用设置（文件不存在时返回空对象，不创建文件）
// 可选 projectPath 参数用于启动阶段：此时 currentProjectPath 还没被 set-project-path 设置，
// 但 main.tsx 已经知道 lastProjectPath，需要先读该项目语言再初始化 i18n。
ipcMain.handle('load-general-settings', (_, projectPath) => {
  try {
    const settingsRoot = typeof projectPath === 'string' && projectPath ? projectPath : currentProjectPath
    if (!settingsRoot) {
      return { success: false, error: i18n.tMain('prompts.noProjectPath', mainLanguage()), settings: null }
    }
    return { success: true, settings: generalSettings.readGeneralSettings(settingsRoot) }
  } catch (error) {
    console.error('加载通用设置失败:', error)
    return { success: false, error: String(error), settings: null }
  }
})

// 保存通用设置（目录/文件不存在则创建）
// 写入前先读现有文件并深合并，保证只改 language 时 webServerEnabled、reference 和未知键不丢。
ipcMain.handle('save-general-settings', (_, settings, projectPath) => {
  try {
    const settingsRoot = typeof projectPath === 'string' && projectPath ? projectPath : currentProjectPath
    if (!settingsRoot) {
      return { success: false, error: i18n.tMain('prompts.noProjectPath', mainLanguage()) }
    }
    generalSettings.updateGeneralSettings(settingsRoot, settings)
    // 语言变更：写盘后让语言缓存失效，立即按新的 general.json 生效
    invalidateMainLanguageCache()
    return { success: true }
  } catch (error) {
    console.error('保存通用设置失败:', error)
    return { success: false, error: String(error) }
  }
})

// 初始化项目目录
ipcMain.handle('init-project-dir', (_, projectPath) => {
  try {
    // 设置项目路径
    setProjectPath(projectPath)

    // 所有资产统一在 .ocean/ 下，目录名不带点前缀
    const subDirs = ['knowledges', 'nodes', 'tasks', 'workflows', 'resources', 'codebases', 'skills', 'agents']
    for (const subDir of subDirs) {
      const dirPath = path.join(projectPath, '.ocean', subDir)
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true })
      }
    }

    return {
      success: true,
      projectId: generateProjectId(projectPath),
      projectName: path.basename(projectPath)
    }
  } catch (error) {
    console.error('初始化项目目录失败:', error)
    return { success: false, error: String(error) }
  }
})

// 设置项目路径（用于切换项目）
ipcMain.handle('set-project-path', (_, projectPath) => {
  try {
    if (projectPath !== null && (typeof projectPath !== 'string' || !projectPath)) {
      return { success: false, error: i18n.tMain('prompts.noProjectPath', mainLanguage()) }
    }
    setProjectPath(projectPath)
    if (!projectPath) return { success: true }
    return {
      success: true,
      projectId: generateProjectId(projectPath),
      projectName: path.basename(projectPath)
    }
  } catch (error) {
    console.error('设置项目路径失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载知识图谱配置
ipcMain.handle('load-knowledge-graph-config', () => {
  try {
    if (!currentProjectPath) {
      return {
        success: false,
        error: i18n.tMain('prompts.noProjectPath', mainLanguage()),
        config: null
      }
    }

    const configPath = path.join(currentProjectPath, '.ocean', 'knowledge-graph-config.json')

    if (!fs.existsSync(configPath)) {
      // 返回 null 表示使用默认配置
      return { success: true, config: null }
    }

    const content = fs.readFileSync(configPath, 'utf-8')
    const config = JSON.parse(content)

    return { success: true, config }
  } catch (error) {
    console.error('加载知识图谱配置失败:', error)
    return { success: false, error: String(error), config: null }
  }
})

// 保存知识图谱配置
ipcMain.handle('save-knowledge-graph-config', (_, config) => {
  try {
    if (!currentProjectPath) {
      return { success: false, error: i18n.tMain('prompts.noProjectPath', mainLanguage()) }
    }

    // 确保 .ocean 目录存在
    const oceanDir = path.join(currentProjectPath, '.ocean')
    if (!fs.existsSync(oceanDir)) {
      fs.mkdirSync(oceanDir, { recursive: true })
    }

    const configPath = path.join(oceanDir, 'knowledge-graph-config.json')
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8')

    return { success: true }
  } catch (error) {
    console.error('保存知识图谱配置失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载资产图谱配置
ipcMain.handle('load-asset-graph-config', () => {
  try {
    if (!currentProjectPath) {
      return {
        success: false,
        error: '未设置项目路径',
        config: null
      }
    }

    const configPath = path.join(currentProjectPath, '.ocean', 'asset-graph-config.json')

    if (!fs.existsSync(configPath)) {
      // 返回 null 表示使用默认配置
      return { success: true, config: null }
    }

    const content = fs.readFileSync(configPath, 'utf-8')
    const config = JSON.parse(content)

    return { success: true, config }
  } catch (error) {
    console.error('加载资产图谱配置失败:', error)
    return { success: false, error: String(error), config: null }
  }
})

// 保存资产图谱配置
ipcMain.handle('save-asset-graph-config', (_, config) => {
  try {
    if (!currentProjectPath) {
      return { success: false, error: '未设置项目路径' }
    }

    // 确保 .ocean 目录存在
    const oceanDir = path.join(currentProjectPath, '.ocean')
    if (!fs.existsSync(oceanDir)) {
      fs.mkdirSync(oceanDir, { recursive: true })
    }

    const configPath = path.join(oceanDir, 'asset-graph-config.json')
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8')

    return { success: true }
  } catch (error) {
    console.error('保存资产图谱配置失败:', error)
    return { success: false, error: String(error) }
  }
})

const ASSET_ROOT_VALUES = new Set(['claude', 'pi', 'codex'])
const normalizeAssetRoot = (value) => (ASSET_ROOT_VALUES.has(value) ? value : 'claude')

// 加载资产加载来源（项目级）
ipcMain.handle('load-asset-root', () => {
  try {
    if (!currentProjectPath) {
      return { success: true, assetRoot: 'claude' }
    }
    const configPath = path.join(currentProjectPath, '.ocean', 'asset-root.json')
    if (!fs.existsSync(configPath)) {
      return { success: true, assetRoot: 'claude' }
    }
    const content = fs.readFileSync(configPath, 'utf-8')
    const config = JSON.parse(content)
    return { success: true, assetRoot: normalizeAssetRoot(config.assetRoot) }
  } catch (error) {
    console.error('加载资产加载来源失败:', error)
    return { success: true, assetRoot: 'claude' }
  }
})

// 保存资产加载来源（项目级）
ipcMain.handle('save-asset-root', (_, assetRoot) => {
  try {
    if (!currentProjectPath) {
      return { success: false, error: i18n.tMain('prompts.noProjectPath', mainLanguage()) }
    }
    if (!ASSET_ROOT_VALUES.has(assetRoot)) {
      return { success: false, error: i18n.tMain('prompts.invalidAssetSource', mainLanguage(), { value: assetRoot }) }
    }
    const oceanDir = path.join(currentProjectPath, '.ocean')
    if (!fs.existsSync(oceanDir)) {
      fs.mkdirSync(oceanDir, { recursive: true })
    }
    const configPath = path.join(oceanDir, 'asset-root.json')
    fs.writeFileSync(configPath, JSON.stringify({ assetRoot }, null, 2), 'utf-8')
    return { success: true }
  } catch (error) {
    console.error('保存资产加载来源失败:', error)
    return { success: false, error: String(error) }
  }
})

// ===== 设置模块 IPC =====

/**
 * 测试 LLM 连接
 */
ipcMain.handle('test-llm-connection', async (_, provider) => {
  console.log('\n=== Electron 主进程: LLM 连接测试 ===')
  console.log('提供商:', provider.name)
  console.log('类型:', provider.type)
  console.log('测试端点:', provider.baseUrl)

  const https = require('https')
  const http = require('http')

  try {
    // 构建测试 URL
    const testUrl = provider.baseUrl.endsWith('/')
      ? `${provider.baseUrl}models`
      : `${provider.baseUrl}/models`

    // 构建请求头
    const headers = {
      'Content-Type': 'application/json',
    }

    // 根据类型设置认证头
    if (provider.type === 'openai' || provider.type === 'custom') {
      headers['Authorization'] = `Bearer ${provider.apiKey}`
    } else if (provider.type === 'anthropic') {
      headers['x-api-key'] = provider.apiKey
      headers['anthropic-version'] = '2023-06-01'
    } else if (provider.type === 'azure') {
      headers['api-key'] = provider.apiKey
    }

    console.log('请求 URL:', testUrl)

    // 使用 fetch 或 http 模块发送请求
    const response = await fetch(testUrl, {
      method: 'GET',
      headers,
    })

    console.log('响应状态:', response.status, response.statusText)

    // 读取响应体
    const responseText = await response.text()
    console.log('响应体:', responseText.substring(0, 500))

    let responseJson = null
    try {
      responseJson = JSON.parse(responseText)
      console.log('响应 JSON:', responseJson)
    } catch {
      console.log('响应不是 JSON 格式')
    }

    console.log('✅ 测试完成\n')

    return {
      success: response.ok,
      status: response.status,
      statusText: response.statusText,
      body: responseText,
      json: responseJson,
    }
  } catch (error) {
    console.error('❌ 测试失败:', error)
    return {
      success: false,
      error: error.message || String(error),
    }
  }
})

/**
 * 测试可执行文件路径
 */
ipcMain.handle('test-executable-path', async (_, filePath) => {
  console.log('测试可执行文件路径:', filePath)

  try {
    // 检查文件是否存在
    const exists = fs.existsSync(filePath)

    if (!exists) {
      return {
        success: false,
        error: i18n.tMain('prompts.fileNotFound', mainLanguage()),
      }
    }

    // 检查是否可执行
    const stats = fs.statSync(filePath)
    const isExecutable = (stats.mode & 0o111) !== 0

    return {
      success: true,
      exists: true,
      isExecutable,
      path: filePath,
    }
  } catch (error) {
    return {
      success: false,
      error: error.message || String(error),
    }
  }
})

/**
 * E2E / CI 专用封闭开关（仅开发态生效，打包后永不可用）：
 * 把「app 内置 CLI」指向一个确定不存在的路径，并关闭登录 shell / PATH 探测，
 * 从而无论宿主是否装过 ocean CLI、是否已 build:cli，都能稳定复现
 * 「CLI 缺失 → 安装失败」这条错误文案路径，避免 E2E 依赖真实环境（测试不封闭）。
 */
const TEST_CLI_SANDBOX = !app.isPackaged && process.env.OCEAN_TEST_CLI_SANDBOX === '1'
// 用稳定、显眼的假路径（macOS/Linux 固定 /tmp；Windows 退回系统临时目录），
// 让错误文案/截图里的路径跨机器可复现，且一眼能看出是测试注入。
const TEST_CLI_MISSING_DIR = process.platform === 'win32'
  ? path.join(os.tmpdir(), 'ocean-e2e-no-cli')
  : '/tmp/ocean-e2e-no-cli'
const TEST_CLI_MISSING_BINARY = TEST_CLI_SANDBOX ? path.join(TEST_CLI_MISSING_DIR, 'ocean') : null
const cliSandboxOptions = () => (TEST_CLI_SANDBOX ? { usePathLookup: false, candidatePaths: [] } : {})

/**
 * Ocean CLI 二进制路径。
 * 打包后：Contents/Resources/cli/ocean（extraResources 只放这一枚二进制）；
 * 开发环境：build:cli 产出的 electron/dist/cli/ocean。
 */
const getAppCliBinaryPath = () => {
  if (TEST_CLI_MISSING_BINARY) return TEST_CLI_MISSING_BINARY
  return app.isPackaged
    ? path.join(process.resourcesPath, 'cli', 'ocean')
    : path.join(__dirname, 'dist', 'cli', 'ocean')
}

/**
 * 检查 ocean CLI 是否已安装且可用（--version --json 契约，2 秒超时）
 */
ipcMain.handle('check-cli-installed', async () => {
  return cliInstall.checkCliInstalled({
    homeDir: os.homedir(),
    appVersion: app.getVersion(),
    // 传入本 app 的 CLI 产物：用于把「与我们已知产物同源」的同名文件判成 Ocean 所有，
    // 同时让别人的同名可执行文件不再被当成我们的 CLI。
    binaryPath: getAppCliBinaryPath(),
    lang: mainLanguage(),
    ...cliSandboxOptions(),
  })
})

/**
 * 安装 ocean CLI：/usr/local/bin → /opt/homebrew/bin → ~/.ocean/bin
 * 软链优先（随 app 更新），软链失败再复制；可识别并替换旧 ocean.js wrapper。
 */
ipcMain.handle('install-cli', async () => {
  return cliInstall.installCli({
    homeDir: os.homedir(),
    binaryPath: getAppCliBinaryPath(),
    currentProjectPath,
    lang: mainLanguage(),
    ...cliSandboxOptions(),
  })
})

/**
 * 调用 LLM API (使用原生 fetch)
 */
ipcMain.handle('call-llm-api', async (_, { provider, prompt, model }) => {
  console.log('\n=== Electron 主进程: 使用原生 fetch 调用 LLM ===')
  console.log('提供商:', provider.name)
  console.log('类型:', provider.type)
  console.log('模型:', model || provider.defaultModel)

  try {
    const modelId = model || provider.defaultModel || 'gpt-4o-mini'

    // 构建 endpoint
    const endpoint = provider.baseUrl.endsWith('/')
      ? `${provider.baseUrl}chat/completions`
      : `${provider.baseUrl}/chat/completions`

    // 构建 headers
    const headers = {
      'Content-Type': 'application/json',
    }

    if (provider.type === 'anthropic') {
      headers['x-api-key'] = provider.apiKey
      headers['anthropic-version'] = '2023-06-01'
    } else {
      headers['Authorization'] = `Bearer ${provider.apiKey}`
    }

    // 构建请求体
    let requestBody

    console.log('\n========== LLM 请求参数 ==========')
    console.log('提供商:', provider.name)
    console.log('类型:', provider.type)
    console.log('模型:', modelId)
    console.log('模型参数配置:', JSON.stringify(provider.modelParams, null, 2))

    if (provider.type === 'anthropic') {
      // Anthropic 格式
      requestBody = {
        model: modelId,
        max_tokens: provider.modelParams?.maxTokens || 4096,
        messages: [{ role: 'user', content: prompt }],
      }
      console.log('Anthropic 请求体:', JSON.stringify(requestBody, null, 2))
    } else {
      // OpenAI 兼容格式
      requestBody = {
        model: modelId,
        messages: [{ role: 'user', content: prompt }],
        temperature: provider.modelParams?.temperature ?? 0.7,
        max_tokens: provider.modelParams?.maxTokens || 4096,
      }

      // 添加可选参数
      if (provider.modelParams?.topP !== undefined) {
        requestBody.top_p = provider.modelParams.topP
      }
      if (provider.modelParams?.frequencyPenalty !== undefined) {
        requestBody.frequency_penalty = provider.modelParams.frequencyPenalty
      }
      if (provider.modelParams?.presencePenalty !== undefined) {
        requestBody.presence_penalty = provider.modelParams.presencePenalty
      }
      console.log('OpenAI 请求体:', JSON.stringify(requestBody, null, 2))
    }
    console.log('===================================\n')

    console.log('请求 endpoint:', endpoint)
    console.log('请求模型:', modelId)

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody)
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`API 请求失败: ${response.status} ${response.statusText}\n${errorText}`)
    }

    const data = await response.json()

    // 解析响应
    let content = ''
    let usage = null

    if (provider.type === 'anthropic') {
      // Anthropic 格式
      const contentArray = data.content || []
      for (const item of contentArray) {
        if (item.type === 'text' && item.text) {
          content += item.text
        }
      }
      usage = data.usage
    } else {
      // OpenAI 兼容格式
      const message = data.choices?.[0]?.message || {}
      content = message.content || ''
      usage = data.usage
    }

    // 过滤思考标签（某些模型如 MiniMax 会输出思考内容）
    content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim()

    console.log('LLM 调用成功')
    console.log('Token 使用:', usage)

    return {
      success: true,
      content,
      usage
    }

  } catch (error) {
    console.error('LLM 调用失败:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
})
/**
 * 获取 LLM 配置文件路径
 */
const getLLMConfigPath = () => {
  const oceanDir = path.join(getProjectRoot(), '.ocean')
  if (!fs.existsSync(oceanDir)) {
    fs.mkdirSync(oceanDir, { recursive: true })
  }
  return path.join(oceanDir, 'llm-config.json')
}

/**
 * 保存 LLM 配置到文件
 */
ipcMain.handle('save-llm-config', async (_, config) => {
  try {
    const configPath = getLLMConfigPath()
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8')
    console.log('✅ LLM 配置已保存到:', configPath)
    return { success: true }
  } catch (error) {
    console.error('❌ 保存 LLM 配置失败:', error)
    return { success: false, error: error.message || String(error) }
  }
})

/**
 * 加载 LLM 配置文件
 */
ipcMain.handle('load-llm-config', async () => {
  try {
    const configPath = getLLMConfigPath()
    if (!fs.existsSync(configPath)) {
      console.log('LLM 配置文件不存在,返回空配置')
      return { success: true, config: null }
    }
    const content = fs.readFileSync(configPath, 'utf-8')
    const config = JSON.parse(content)
    console.log('✅ LLM 配置已加载')
    return { success: true, config }
  } catch (error) {
    console.error('❌ 加载 LLM 配置失败:', error)
    return { success: false, error: error.message || String(error), config: null }
  }
})

// ===== Agentic 配置文件 IPC =====

/**
 * 获取 Agentic 配置文件路径
 */
const getAgenticConfigPath = () => {
  try {
    const projectRoot = getProjectRoot()
    if (!projectRoot) {
      throw new Error(i18n.tMain('prompts.projectPathNotSet', mainLanguage()))
    }
    const oceanDir = path.join(projectRoot, '.ocean')
    if (!fs.existsSync(oceanDir)) {
      fs.mkdirSync(oceanDir, { recursive: true })
    }
    return path.join(oceanDir, 'agentic-config.json')
  } catch (error) {
    console.error('获取 Agentic 配置路径失败:', error)
    throw error
  }
}

/**
 * 保存 Agentic 配置到文件
 */
ipcMain.handle('save-agentic-config', async (_, config) => {
  try {
    const configPath = getAgenticConfigPath()
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8')
    console.log('✅ Agentic 配置已保存到:', configPath)
    return { success: true }
  } catch (error) {
    console.error('❌ 保存 Agentic 配置失败:', error)
    return { success: false, error: error.message || String(error) }
  }
})

/**
 * 加载 Agentic 配置文件
 */
ipcMain.handle('load-agentic-config', async () => {
  try {
    const configPath = getAgenticConfigPath()
    if (!fs.existsSync(configPath)) {
      console.log('Agentic 配置文件不存在,返回空配置')
      return { success: true, config: null }
    }
    const content = fs.readFileSync(configPath, 'utf-8')
    const config = JSON.parse(content)
    console.log('✅ Agentic 配置已加载')
    return { success: true, config }
  } catch (error) {
    console.error('❌ 加载 Agentic 配置失败:', error)
    return { success: false, error: error.message || String(error), config: null }
  }
})

// ===== LLM 智能审核产物配置文件 IPC =====

/**
 * 获取 LLM 智能审核配置文件路径
 */
const getLlmReviewConfigPath = () => {
  try {
    const projectRoot = getProjectRoot()
    if (!projectRoot) {
      throw new Error(i18n.tMain('prompts.projectPathNotSet', mainLanguage()))
    }
    const oceanDir = path.join(projectRoot, '.ocean')
    if (!fs.existsSync(oceanDir)) {
      fs.mkdirSync(oceanDir, { recursive: true })
    }
    return path.join(oceanDir, 'cli-workflow-llm-judge-artifacts.json')
  } catch (error) {
    console.error('获取 LLM 智能审核配置路径失败:', error)
    throw error
  }
}

/**
 * 保存 LLM 智能审核配置到文件
 */
ipcMain.handle('save-llm-review-config', async (_, config) => {
  try {
    const configPath = getLlmReviewConfigPath()
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8')
    console.log('✅ LLM 智能审核配置已保存到:', configPath)
    return { success: true }
  } catch (error) {
    console.error('❌ 保存 LLM 智能审核配置失败:', error)
    return { success: false, error: error.message || String(error) }
  }
})

/**
 * 加载 LLM 智能审核配置文件
 */
ipcMain.handle('load-llm-review-config', async () => {
  try {
    const configPath = getLlmReviewConfigPath()
    if (!fs.existsSync(configPath)) {
      console.log('LLM 智能审核配置文件不存在,返回空配置')
      return { success: true, config: null }
    }
    const content = fs.readFileSync(configPath, 'utf-8')
    const config = JSON.parse(content)
    console.log('✅ LLM 智能审核配置已加载')
    return { success: true, config }
  } catch (error) {
    console.error('❌ 加载 LLM 智能审核配置失败:', error)
    return { success: false, error: error.message || String(error), config: null }
  }
})

// ========== Agentic 工具执行 ==========

// 自研工具加载
let piCodingAgentTools = null

async function loadPiCodingAgentTools() {
  if (!piCodingAgentTools) {
    piCodingAgentTools = {
      createReadTool: require('./tools/readTool.cjs'),
      createWriteTool: require('./tools/writeTool.cjs'),
      createEditTool: require('./tools/editTool.cjs'),
      createBashTool: require('./tools/bashTool.cjs'),
    }
    console.log('✅ 自研工具加载成功')
  }
  return piCodingAgentTools
}

// 工具实例缓存
const toolInstanceCache = new Map()

/**
 * 执行 Agentic 工具
 * 使用自研工具实现
 */
ipcMain.handle('execute-agentic-tool', async (_, params) => {
  const { type, ...args } = params
  const cwd = args.cwd || getProjectRoot()

  if (!cwd) {
    return { success: false, error: i18n.tMain('prompts.projectPathNotSet', mainLanguage()) }
  }

  try {
    // 加载自研工具
    const tools = await loadPiCodingAgentTools()

    // 获取或创建工具实例
    const cacheKey = `${type}:${cwd}`
    let tool = toolInstanceCache.get(cacheKey)

    if (!tool) {
      switch (type) {
        case 'read':
          tool = tools.createReadTool(cwd)
          break
        case 'write':
          tool = tools.createWriteTool(cwd)
          break
        case 'edit':
          tool = tools.createEditTool(cwd)
          break
        case 'bash':
          tool = tools.createBashTool(cwd)
          break
        default:
          return { success: false, error: i18n.tMain('prompts.unknownToolType', mainLanguage(), { type }) }
      }

      if (tool) {
        toolInstanceCache.set(cacheKey, tool)
      }
    }

    if (!tool) {
      return { success: false, error: i18n.tMain('prompts.cannotCreateTool', mainLanguage(), { type }) }
    }

    // 构建工具参数
    let toolArgs = {}

    switch (type) {
      case 'read':
        toolArgs = {
          path: args.path,
          offset: args.offset,
          limit: args.limit
        }
        break
      case 'write':
        toolArgs = {
          path: args.path,
          content: args.content
        }
        break
      case 'edit':
        toolArgs = {
          path: args.path,
          oldText: args.oldText,
          newText: args.newText
        }
        break
      case 'bash':
        toolArgs = {
          command: args.command,
          timeout: args.timeout
        }
        break
    }

    console.log(`✅ [${type}] 执行工具`, toolArgs)

    // 执行工具
    const result = await tool.execute(
      `tool-call-${Date.now()}`, // toolCallId
      toolArgs,
      undefined // signal
    )

    // 解析结果 - 工具返回 { content: [...], details: ... }
    if (result.content && Array.isArray(result.content)) {
      const textParts = result.content
        .filter(part => part.type === 'text')
        .map(part => part.text)

      const output = textParts.join('\n')

      console.log(`✅ [${type}] 工具执行成功，输出长度: ${output.length}`)

      return {
        success: true,
        output
      }
    }

    // 其他格式的结果
    return {
      success: true,
      output: JSON.stringify(result, null, 2)
    }

  } catch (error) {
    console.error(`❌ [${type}] 工具执行失败:`, error)
    return { success: false, error: error.message || String(error) }
  }
})

// ========== Agent Loop 实现（真正的 LLM 驱动工具调用） ==========

// Agent Loop 中止控制器
let agentLoopAbortController = null

/**
 * 发送 Agent Loop 事件到渲染进程
 */
const sendAgentLoopEvent = (event) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    // 推送通道（webContents.send / 网页端 SSE）不经过 ipcMain.handle 包装，
    // 这里在发送端过一遍同一字典，避免 en 项目里 error/result 仍中文。
    let localized = event
    if (errorI18n && typeof errorI18n.localizePushEvent === 'function') {
      try {
        localized = errorI18n.localizePushEvent(event, mainLanguage())
      } catch {
        localized = event
      }
    }
    mainWindow.webContents.send('agent-loop-event', {
      ...localized,
      timestamp: new Date().toISOString()
    })
  }
}

/**
 * 工具名称映射
 */
const toolNameMap = {
  'file-read': 'read',
  'file-write': 'write',
  'file-edit': 'edit',
  'bash-execute': 'bash'
}

/**
 * 构建 LLM 可用的工具定义
 */
const buildToolsDefinition = (enabledTools) => {
  const tools = []

  for (const tool of enabledTools) {
    const toolName = toolNameMap[tool.type]
    if (!toolName) continue

    const toolDef = {
      type: 'function',
      function: {
        name: toolName,
        description: tool.description
      }
    }

    // 添加参数定义
    switch (tool.type) {
      case 'file-read':
        toolDef.function.parameters = {
          type: 'object',
          properties: {
            path: { type: 'string', description: '文件的相对路径或绝对路径' },
            offset: { type: 'number', description: '开始读取的行号（可选）' },
            limit: { type: 'number', description: '读取的行数限制（可选）' }
          },
          required: ['path']
        }
        break
      case 'file-write':
        toolDef.function.parameters = {
          type: 'object',
          properties: {
            path: { type: 'string', description: '文件的相对路径或绝对路径' },
            content: { type: 'string', description: '要写入的文件内容' }
          },
          required: ['path', 'content']
        }
        break
      case 'file-edit':
        toolDef.function.parameters = {
          type: 'object',
          properties: {
            path: { type: 'string', description: '文件的相对路径或绝对路径' },
            oldText: { type: 'string', description: '要查找的文本' },
            newText: { type: 'string', description: '替换后的文本' }
          },
          required: ['path', 'oldText', 'newText']
        }
        break
      case 'bash-execute':
        toolDef.function.parameters = {
          type: 'object',
          properties: {
            command: { type: 'string', description: '要执行的终端命令' },
            timeout: { type: 'number', description: '命令超时时间（毫秒）' }
          },
          required: ['command']
        }
        break
    }

    tools.push(toolDef)
  }

  return tools
}

/**
 * 执行工具调用
 */
const executeToolCall = async (toolName, toolArgs, cwd) => {
  try {
    const tools = await loadPiCodingAgentTools()

    // 获取或创建工具实例
    const cacheKey = `${toolName}:${cwd}`
    let tool = toolInstanceCache.get(cacheKey)

    if (!tool) {
      switch (toolName) {
        case 'read':
          tool = tools.createReadTool(cwd)
          break
        case 'write':
          tool = tools.createWriteTool(cwd)
          break
        case 'edit':
          tool = tools.createEditTool(cwd)
          break
        case 'bash':
          tool = tools.createBashTool(cwd)
          break
      }
      if (tool) {
        toolInstanceCache.set(cacheKey, tool)
      }
    }

    if (!tool) {
      return { success: false, output: `未知工具: ${toolName}` }
    }

    console.log(`  [Agent Loop] 执行工具 ${toolName}:`, toolArgs)

    // 执行工具
    const result = await tool.execute(
      `tool-call-${Date.now()}`,
      toolArgs,
      undefined
    )

    // 解析结果
    if (result.content && Array.isArray(result.content)) {
      const textParts = result.content
        .filter(part => part.type === 'text')
        .map(part => part.text)
      const output = textParts.join('\n')
      return { success: true, output }
    }

    return { success: true, output: JSON.stringify(result, null, 2) }

  } catch (error) {
    console.error(`  [Agent Loop] 工具执行失败:`, error)
    return { success: false, output: error.message || String(error) }
  }
}

/**
 * 调用 LLM API（支持工具调用）
 */
const callLLMWithTools = async (provider, messages, tools, model) => {
  const endpoint = provider.baseUrl.endsWith('/')
    ? `${provider.baseUrl}chat/completions`
    : `${provider.baseUrl}/chat/completions`

  const headers = {
    'Content-Type': 'application/json',
  }

  if (provider.type === 'anthropic') {
    headers['x-api-key'] = provider.apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else {
    headers['Authorization'] = `Bearer ${provider.apiKey}`
  }

  let requestBody

  if (provider.type === 'anthropic') {
    // Anthropic 格式：分离 system 和 messages
    const systemMessage = messages.find(m => m.role === 'system')
    const otherMessages = messages.filter(m => m.role !== 'system')

    requestBody = {
      model: model || provider.defaultModel || 'claude-3-haiku-20240307',
      max_tokens: 4096,
      system: systemMessage?.content || '',
      messages: otherMessages.map(m => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content
      })),
      tools: tools.length > 0 ? tools : undefined
    }
  } else {
    // OpenAI 格式
    requestBody = {
      model: model || provider.defaultModel || 'gpt-4o',
      messages,
      temperature: 0.2,
      max_tokens: 4096,
      tools: tools.length > 0 ? tools : undefined
    }
  }

  console.log('  [Agent Loop] 调用 LLM, 消息数:', messages.length, '工具数:', tools.length)

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(requestBody)
  })

  if (!response.ok) {
    const errorText = await response.text()
    throw new Error(`API 请求失败: ${response.status} ${response.statusText}\n${errorText}`)
  }

  const data = await response.json()

  // 解析响应
  if (provider.type === 'anthropic') {
    // Anthropic 格式
    const content = data.content || []
    const textContent = content.find(c => c.type === 'text')
    const toolUseContent = content.filter(c => c.type === 'tool_use')

    return {
      content: textContent?.text || '',
      toolCalls: toolUseContent.map(tc => ({
        id: tc.id,
        name: tc.name,
        arguments: tc.input
      })),
      stopReason: data.stop_reason
    }
  } else {
    // OpenAI 格式
    const message = data.choices?.[0]?.message || {}
    return {
      content: message.content || '',
      toolCalls: message.tool_calls?.map(tc => ({
        id: tc.id,
        name: tc.function?.name,
        arguments: JSON.parse(tc.function?.arguments || '{}')
      })) || [],
      stopReason: data.choices?.[0]?.finish_reason
    }
  }
}

/**
 * 运行 Agent Loop
 * 核心循环：LLM 思考 -> 工具调用 -> 结果反馈 -> 继续思考或结束
 */
ipcMain.handle('run-agent-loop', async (_, config) => {
  const { provider, model, tools, maxIterations, timeout, projectPath, task } = config

  console.log('\n' + '='.repeat(60))
  console.log('[Agent Loop] 开始执行')
  console.log('[Agent Loop] 提供商:', provider.name)
  console.log('[Agent Loop] 模型:', model)
  console.log('[Agent Loop] 任务:', task)
  console.log('[Agent Loop] 最大迭代:', maxIterations)
  console.log('[Agent Loop] 超时:', timeout, '秒')
  console.log('='.repeat(60))

  // 创建中止控制器
  agentLoopAbortController = new AbortController()
  const startTime = Date.now()
  const timeoutMs = timeout * 1000

  // 统计信息
  let totalTurns = 0
  let totalToolCalls = 0

  try {
    // 发送开始事件
    sendAgentLoopEvent({
      type: 'agent_start',
      data: { task }
    })

    // 过滤启用的工具
    const enabledTools = tools.filter(t => t.enabled)
    const toolDefinitions = buildToolsDefinition(enabledTools)

    // 构建系统提示词
    const systemPrompt = `你是一个 AI Agent，可以使用工具与本地文件系统交互来完成任务。

## 可用工具
${enabledTools.map(t => `- ${toolNameMap[t.type]}: ${t.description}`).join('\n')}

## 行为规则
1. 分析用户任务，制定执行计划
2. 使用工具逐步完成任务
3. 每次工具调用后，根据结果决定下一步行动
4. 任务完成后，总结执行结果
5. 如果遇到问题无法解决，明确说明原因

## 输出格式
- 在调用工具前，简要说明你的思考过程
- 不要编造任何信息，只基于工具返回的实际结果回答
- 完成任务后，提供简洁的总结`

    // 初始化消息历史
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `请完成以下任务：\n\n${task}` }
    ]

    // Agent 循环
    for (let iteration = 0; iteration < maxIterations; iteration++) {
      // 检查超时
      if (Date.now() - startTime > timeoutMs) {
        throw new Error('执行超时')
      }

      // 检查是否中止
      if (agentLoopAbortController.signal.aborted) {
        throw new Error('用户中止')
      }

      totalTurns++
      console.log(`\n[Agent Loop] ===== 第 ${totalTurns} 轮 =====`)

      // 发送轮次开始事件
      sendAgentLoopEvent({
        type: 'turn_start',
        data: { turnNumber: totalTurns }
      })

      // 调用 LLM
      const llmResponse = await callLLMWithTools(provider, messages, toolDefinitions, model)

      // 发送思考内容事件
      if (llmResponse.content) {
        console.log(`  [Agent Loop] LLM 思考: ${llmResponse.content.substring(0, 200)}...`)
        sendAgentLoopEvent({
          type: 'thinking',
          data: { content: llmResponse.content }
        })

        // 将助手回复添加到历史
        messages.push({
          role: 'assistant',
          content: llmResponse.content
        })
      }

      // 检查是否有工具调用
      if (llmResponse.toolCalls && llmResponse.toolCalls.length > 0) {
        // 构建工具调用消息
        const toolCallMessage = {
          role: 'assistant',
          content: llmResponse.content || null,
          tool_calls: llmResponse.toolCalls.map(tc => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments)
            }
          }))
        }

        // 替换最后一条消息（如果有 content，则追加工具调用信息）
        if (!llmResponse.content) {
          messages[messages.length - 1] = toolCallMessage
        } else {
          // 更新最后一条助手消息
          messages[messages.length - 1] = toolCallMessage
        }

        // 执行每个工具调用
        for (const toolCall of llmResponse.toolCalls) {
          totalToolCalls++

          console.log(`  [Agent Loop] 工具调用: ${toolCall.name}`)
          console.log(`  [Agent Loop] 参数:`, toolCall.arguments)

          // 发送工具调用事件
          sendAgentLoopEvent({
            type: 'tool_call',
            data: {
              toolName: toolCall.name,
              toolArgs: toolCall.arguments
            }
          })

          // 执行工具
          const toolResult = await executeToolCall(
            toolCall.name,
            toolCall.arguments,
            projectPath
          )

          console.log(`  [Agent Loop] 工具结果: ${toolResult.output?.substring(0, 200)}...`)

          // 发送工具结果事件
          sendAgentLoopEvent({
            type: 'tool_result',
            data: {
              toolOutput: toolResult.output,
              toolSuccess: toolResult.success
            }
          })

          // 将工具结果添加到消息历史
          messages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: toolResult.output
          })
        }
      } else {
        // 没有工具调用，检查是否完成任务
        if (llmResponse.stopReason === 'end_turn' ||
            llmResponse.stopReason === 'stop' ||
            llmResponse.content) {
          // Agent 认为任务完成
          console.log('[Agent Loop] 任务完成')
          break
        }
      }

      // 发送轮次结束事件
      sendAgentLoopEvent({
        type: 'turn_end',
        data: { turnNumber: totalTurns }
      })
    }

    // 获取最终结果
    const lastMessage = messages[messages.length - 1]
    let finalResult = lastMessage.role === 'assistant'
      ? (typeof lastMessage.content === 'string' ? lastMessage.content : lastMessage.content?.toString() || '')
      : '任务执行完成'

    // 过滤掉 <think>...</think> 标签（某些模型如 MiniMax 会输出思考内容）
    finalResult = finalResult.replace(/<think>[\s\S]*?<\/think>/g, '').trim()

    const duration = Date.now() - startTime

    // 发送结束事件
    sendAgentLoopEvent({
      type: 'agent_end',
      data: {
        success: true,
        result: finalResult,
        totalTurns,
        totalToolCalls,
        duration
      }
    })

    console.log('\n' + '='.repeat(60))
    console.log('[Agent Loop] 执行成功')
    console.log('[Agent Loop] 总轮次:', totalTurns)
    console.log('[Agent Loop] 总工具调用:', totalToolCalls)
    console.log('[Agent Loop] 耗时:', duration, 'ms')
    console.log('='.repeat(60) + '\n')

    return {
      success: true,
      result: finalResult,
      totalTurns,
      totalToolCalls,
      duration
    }

  } catch (error) {
    const duration = Date.now() - startTime
    const errorMessage = error.message || String(error)

    console.error('\n[Agent Loop] 执行失败:', errorMessage)

    // 发送错误事件
    sendAgentLoopEvent({
      type: 'error',
      data: { error: errorMessage }
    })

    // 发送结束事件
    sendAgentLoopEvent({
      type: 'agent_end',
      data: {
        success: false,
        result: errorMessage,
        totalTurns,
        totalToolCalls,
        duration
      }
    })

    return {
      success: false,
      error: errorMessage,
      totalTurns,
      totalToolCalls,
      duration
    }
  } finally {
    agentLoopAbortController = null
  }
})

/**
 * 中止 Agent Loop
 */
ipcMain.handle('abort-agent-loop', async () => {
  if (agentLoopAbortController) {
    agentLoopAbortController.abort()
    console.log('[Agent Loop] 用户中止执行')
    return { success: true, message: i18n.tMain('prompts.abortSignalSent', mainLanguage()) }
  }
  return { success: false, message: i18n.tMain('prompts.noActiveAgentLoop', mainLanguage()) }
})

// ===== 技能模板文件相关 IPC =====

/**
 * 保存技能模板文件
 * @param templateType 模板类型: 'llm-create' | 'agentic-create'
 */
ipcMain.handle('save-skill-template-file', async (_, templateType, content) => {
  try {
    const projectRoot = getProjectRoot()
    const templateDir = path.join(projectRoot, '.ocean', 'template', 'skill')

    // 确保目录存在
    if (!fs.existsSync(templateDir)) {
      fs.mkdirSync(templateDir, { recursive: true })
    }

    const fileName = `${templateType}.json`
    const filePath = path.join(templateDir, fileName)

    // 保存为 JSON 文件
    const templateData = {
      content,
      updatedAt: new Date().toISOString()
    }
    fs.writeFileSync(filePath, JSON.stringify(templateData, null, 2), 'utf-8')

    console.log('保存技能模板文件成功:', filePath)
    return { success: true }
  } catch (error) {
    console.error('保存技能模板文件失败:', error)
    return { success: false, error: error.message }
  }
})

/**
 * 加载技能模板文件
 * @param templateType 模板类型: 'llm-create' | 'agentic-create'
 */
ipcMain.handle('load-skill-template-file', async (_, templateType) => {
  try {
    const projectRoot = getProjectRoot()
    const fileName = `${templateType}.json`
    const filePath = path.join(projectRoot, '.ocean', 'template', 'skill', fileName)

    // 检查文件是否存在
    if (!fs.existsSync(filePath)) {
      console.log('技能模板文件不存在:', filePath)
      return { success: false, content: null }
    }

    // 读取文件内容
    const fileContent = fs.readFileSync(filePath, 'utf-8')
    const templateData = JSON.parse(fileContent)

    console.log('加载技能模板文件成功:', filePath)
    return { success: true, content: templateData.content }
  } catch (error) {
    console.error('加载技能模板文件失败:', error)
    return { success: false, error: error.message, content: null }
  }
})

// ===== 知识模板文件相关 IPC =====

/**
 * 保存知识模板文件
 * @param templateType 模板类型: 'agentic-create'
 */
ipcMain.handle('save-knowledge-template-file', async (_, templateType, content) => {
  try {
    const projectRoot = getProjectRoot()
    const templateDir = path.join(projectRoot, '.ocean', 'template', 'knowledge')

    // 确保目录存在
    if (!fs.existsSync(templateDir)) {
      fs.mkdirSync(templateDir, { recursive: true })
    }

    const fileName = `${templateType}.json`
    const filePath = path.join(templateDir, fileName)

    // 保存为 JSON 文件
    const templateData = {
      content,
      updatedAt: new Date().toISOString()
    }
    fs.writeFileSync(filePath, JSON.stringify(templateData, null, 2), 'utf-8')

    console.log('保存知识模板文件成功:', filePath)
    return { success: true }
  } catch (error) {
    console.error('保存知识模板文件失败:', error)
    return { success: false, error: error.message }
  }
})

/**
 * 加载知识模板文件
 * @param templateType 模板类型: 'agentic-create'
 */
ipcMain.handle('load-knowledge-template-file', async (_, templateType) => {
  try {
    const projectRoot = getProjectRoot()
    const fileName = `${templateType}.json`
    const filePath = path.join(projectRoot, '.ocean', 'template', 'knowledge', fileName)

    // 检查文件是否存在
    if (!fs.existsSync(filePath)) {
      console.log('知识模板文件不存在:', filePath)
      return { success: false, content: null }
    }

    // 读取文件内容
    const fileContent = fs.readFileSync(filePath, 'utf-8')
    const templateData = JSON.parse(fileContent)

    console.log('加载知识模板文件成功:', filePath)
    return { success: true, content: templateData.content }
  } catch (error) {
    console.error('加载知识模板文件失败:', error)
    return { success: false, error: error.message, content: null }
  }
})

// ===== 技能文件相关 IPC =====

// 创建技能目录结构（走统一写入入口：托管时整技能快照入队）
ipcMain.handle('create-skill-directory', (_, name, input) => {
  try {
    const skillsDir = getSkillsDir()
    const skillDir = path.join(skillsDir, name)

    if (fs.existsSync(skillDir)) {
      return { success: false, error: i18n.tMain('prompts.skillDirExists', mainLanguage()) }
    }

    const data = input || {}
    // SKILL.md 与 CLI create / 桌面端技能编辑器共用同一个序列化器（正文尾换行归一，
    // 否则「新建后原样再保存」会因多/少一个换行入队一条空快照）
    const { buildSkillMarkdown } = require('./dist/core/frontmatter-patch.js')
    const skillMdContent = buildSkillMarkdown(name, data.description || '', data.content || '')
    const files = [{ relPath: 'SKILL.md', content: skillMdContent }]
    for (const [subDir, key] of [['scripts', 'scripts'], ['references', 'references'], ['examples', 'examples']]) {
      for (const item of data[key] || []) {
        files.push({ relPath: `${subDir}/${item.name}`, content: item.content })
      }
    }

    const res = saveAssetViaReview('skills', name, files, 'create')
    if (!res.success) return res

    // 未托管时保持旧行为：补齐空的脚本/引用/示例目录
    if (!res.queued) {
      fs.mkdirSync(skillDir, { recursive: true })
      for (const subDir of ['scripts', 'references', 'examples']) {
        fs.mkdirSync(path.join(skillDir, subDir), { recursive: true })
      }
    }
    return res
  } catch (error) {
    console.error('创建技能目录失败:', error)
    return { success: false, error: String(error) }
  }
})

// 保存整个技能目录（编辑器草稿一次提交：SKILL.md + 全部脚本/参考/示例）
// 一次调用 = 托管态恰好 1 条待审快照 / 未托管态一次性落盘。
// replaceScopes 把 scripts/references/examples 的直接子文件交给草稿代表：
// 草稿里删掉的文件不进快照（托管），保存时直接删（未托管）；子目录内容不受影响
ipcMain.handle('save-skill-directory', (_, name, files) => {
  try {
    const skillDir = path.join(getSkillsDir(), name)
    const exists = fs.existsSync(skillDir)
    const res = saveAssetViaReview('skills', name, files, exists ? 'update' : 'create', {
      replaceScopes: ['scripts', 'references', 'examples'],
    })
    if (!res.success) return res

    // 未托管时保持旧行为：补齐空的脚本/引用/示例目录
    if (!res.queued) {
      fs.mkdirSync(skillDir, { recursive: true })
      for (const subDir of ['scripts', 'references', 'examples']) {
        fs.mkdirSync(path.join(skillDir, subDir), { recursive: true })
      }
    }
    return res
  } catch (error) {
    console.error('保存技能目录失败:', error)
    return { success: false, error: String(error) }
  }
})

// 保存技能 SKILL.md 文件（走统一写入入口）
ipcMain.handle('save-skill-file', (_, name, content) => {
  try {
    return saveAssetViaReview('skills', name, [{ relPath: 'SKILL.md', content }])
  } catch (error) {
    console.error('保存技能文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载技能 SKILL.md 文件
ipcMain.handle('load-skill-file', (_, name) => {
  try {
    const skillsDir = getSkillsDir()
    const filePath = path.join(skillsDir, name, 'SKILL.md')
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null, mtime: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    const stats = fs.statSync(filePath)
    return { success: true, content, mtime: stats.mtime.toISOString() }
  } catch (error) {
    console.error('加载技能文件失败:', error)
    return { success: false, error: String(error), content: null, mtime: null }
  }
})

// 删除技能目录
ipcMain.handle('delete-skill-directory', (_, name) => {
  try {
    const blocked = structuralBlock('delete')
    if (blocked) return { success: false, error: blocked }
    const skillsDir = getSkillsDir()
    const skillDir = path.join(skillsDir, name)
    if (fs.existsSync(skillDir)) {
      fs.rmSync(skillDir, { recursive: true, force: true })
    }
    return { success: true }
  } catch (error) {
    console.error('删除技能目录失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载所有技能目录列表
ipcMain.handle('load-all-skill-directories', () => {
  try {
    const skillsDir = getSkillsDir()
    if (!fs.existsSync(skillsDir)) {
      return { success: true, directories: [] }
    }
    const directories = fs.readdirSync(skillsDir)
      .filter(file => {
        const filePath = path.join(skillsDir, file)
        return fs.statSync(filePath).isDirectory()
      })
    return { success: true, directories }
  } catch (error) {
    console.error('加载技能目录列表失败:', error)
    return { success: false, error: String(error), directories: [] }
  }
})

// 保存技能资源文件（走统一写入入口，快照路径为 <resourceType>/<fileName>）
ipcMain.handle('save-skill-resource', (_, skillName, resourceType, fileName, content) => {
  try {
    return saveAssetViaReview('skills', skillName, [{ relPath: `${resourceType}/${fileName}`, content }])
  } catch (error) {
    console.error('保存技能资源文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 加载技能资源文件
ipcMain.handle('load-skill-resource', (_, skillName, resourceType, fileName) => {
  try {
    const skillsDir = getSkillsDir()
    const filePath = path.join(skillsDir, skillName, resourceType, fileName)
    if (!fs.existsSync(filePath)) {
      return { success: true, content: null }
    }
    const content = fs.readFileSync(filePath, 'utf-8')
    return { success: true, content }
  } catch (error) {
    console.error('加载技能资源文件失败:', error)
    return { success: false, error: String(error), content: null }
  }
})

// 删除技能资源文件
ipcMain.handle('delete-skill-resource', (_, skillName, resourceType, fileName) => {
  try {
    const blocked = structuralBlock('delete')
    if (blocked) return { success: false, error: blocked }
    const skillsDir = getSkillsDir()
    const filePath = path.join(skillsDir, skillName, resourceType, fileName)
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
    return { success: true }
  } catch (error) {
    console.error('删除技能资源文件失败:', error)
    return { success: false, error: String(error) }
  }
})

// 列出技能资源文件
// textFiles/nonTextFiles 由主进程用 isSnapshotTextFile 判定（与写入门禁/快照收集同一份规则），
// 渲染进程只消费结果、不自己判扩展名（否则就是第二套谓词，P1-A）。
ipcMain.handle('list-skill-resources', (_, skillName, resourceType) => {
  try {
    const { listSkillResourceFiles } = require('./dist/source/desktop/skillResources.js')
    const skillsDir = getSkillsDir()
    const listing = listSkillResourceFiles(path.join(skillsDir, skillName), resourceType)
    return { success: true, ...listing }
  } catch (error) {
    console.error('列出技能资源文件失败:', error)
    return { success: false, error: String(error), files: [], textFiles: [], nonTextFiles: [] }
  }
})

// ===== 审核托管 IPC（review-git / review 队列）=====
// P1 只提供内核能力，桌面端页面属 P2；渲染端封装见 src/utils/storage.ts 的 review* 函数

// 托管状态：是否托管、分支、待审数、未提交变更数
ipcMain.handle('review-git-status', () => {
  try {
    const root = getProjectRoot()
    const { git, queue } = reviewCore()
    const status = git.gitStatus(root)
    return {
      success: true,
      managed: status.managed,
      branch: status.branch,
      hasCommits: status.hasCommits,
      pendingCommits: status.uncommitted,
      pendingReviews: queue.listQueue(root, 'pending').length,
      legacyKnowledgeRepo: git.hasLegacyKnowledgeRepo(root),
      // 首次同步门禁：设置中选中的托管分支的 tip 是否等于初始化提交
      syncState: status.syncState,
      syncBranch: status.syncBranch,
      ...(status.syncError ? { syncError: status.syncError } : {}),
      // 有 .ocean/.git 但 git 不可用/仓库损坏：UI 必须显示错误，不能当作「未托管」
      ...(status.error ? { error: status.error } : {}),
    }
  } catch (error) {
    console.error('查询资产托管状态失败:', error)
    return { success: false, error: String(error), managed: false }
  }
})

// 开启托管：git init + 白名单 .gitignore + 现有资产基线提交
ipcMain.handle('review-git-init', () => {
  try {
    return reviewCore().git.initReviewGit(getProjectRoot())
  } catch (error) {
    console.error('开启资产托管失败:', error)
    return { success: false, error: String(error) }
  }
})

// 删除旧知识库仓库（仅删 .ocean/knowledges/.git，知识文件保留；删完即可初始化托管）
ipcMain.handle('review-git-legacy-remove', () => {
  try {
    return reviewCore().git.removeLegacyKnowledgeRepo(getProjectRoot())
  } catch (error) {
    console.error('删除旧知识仓库失败:', error)
    return { success: false, error: String(error) }
  }
})

// 切换托管分支（已有历史不重建，仅在不存在时新建分支）
ipcMain.handle('review-git-branch-set', (_, branch) => {
  try {
    return reviewCore().git.setBranch(getProjectRoot(), branch)
  } catch (error) {
    console.error('切换托管分支失败:', error)
    return { success: false, error: String(error) }
  }
})

// 审核列表：待审 / 已拒绝 / 已通过（已通过来自 git log）
ipcMain.handle('review-list', () => {
  try {
    const root = getProjectRoot()
    const { actions, queue } = reviewCore()
    return {
      success: true,
      pending: queue.listQueue(root, 'pending'),
      rejected: queue.listQueue(root, 'rejected'),
      approved: actions.listApproved(root),
    }
  } catch (error) {
    console.error('读取审核列表失败:', error)
    return { success: false, error: String(error), pending: [], rejected: [], approved: [] }
  }
})

// 审核详情：快照与线上内容逐文件配对（供 diff）
ipcMain.handle('review-detail', (_, kind, name, timestamp) => {
  try {
    const root = getProjectRoot()
    const { actions, queue } = reviewCore()
    // 桌面详情需要连续 diff 的完整文件集合：除快照文件外，还要带上快照外已跟踪的
    // 删除文件（含 HEAD 旧内容）与二进制文件。CLI show 不带该选项，行为保持不变。
    const detail = actions.getEntryDetail(root, kind, name, timestamp, { includeNonSnapshotFiles: true })
    if (!detail.success) return detail
    return {
      success: true,
      entry: queue.readEntry(root, kind, name, timestamp),
      files: detail.files,
      // 线上被排除在 diff 之外的二进制文件（审核页标注「不参与 diff」）
      binaryFiles: detail.binaryFiles || [],
      // 通过时会被删除的已跟踪文本文件（删除不可逆，审核页必须在点「通过」前列出）
      deletedFiles: detail.deletedFiles || [],
      // 快照之外不会被删的线上文件（未跟踪的手写文件 / 快照域之外的路径）
      skippedPruneFiles: detail.skippedPruneFiles || [],
    }
  } catch (error) {
    console.error('读取审核详情失败:', error)
    return { success: false, error: String(error), files: [] }
  }
})

// 通过：落盘 + 该资产一条提交 + 删除快照
ipcMain.handle('review-approve', (_, kind, name, timestamp, message) => {
  try {
    return reviewCore().actions.approveEntry(getProjectRoot(), kind, name, timestamp, { message })
  } catch (error) {
    console.error('审核通过失败:', error)
    return { success: false, error: String(error) }
  }
})

// 拒绝：原因必填，只改快照
ipcMain.handle('review-reject', (_, kind, name, timestamp, reason) => {
  try {
    return reviewCore().actions.rejectEntry(getProjectRoot(), kind, name, timestamp, reason)
  } catch (error) {
    console.error('审核拒绝失败:', error)
    return { success: false, error: String(error) }
  }
})

// 单个资产的变更历史（托管分支上触及该资产的提交）
ipcMain.handle('review-asset-history', (_, kind, name) => {
  try {
    const root = getProjectRoot()
    const { git } = reviewCore()
    const managed = git.isManaged(root)
    return { success: true, managed, commits: managed ? git.assetHistory(root, kind, name) : [] }
  } catch (error) {
    console.error('读取资产变更历史失败:', error)
    return { success: false, error: String(error), managed: false, commits: [] }
  }
})

// 某次提交对该资产的逐文件变更（供 diff 组件）
ipcMain.handle('review-asset-diff', (_, kind, name, hash) => {
  try {
    return reviewCore().git.assetCommitDiff(getProjectRoot(), kind, name, hash)
  } catch (error) {
    console.error('读取资产提交 diff 失败:', error)
    return { success: false, error: String(error), files: [] }
  }
})

// 审核提交信息可用的 LLM 来源：本机 pi 的模型配置（只读，不含 app 自带 provider）
ipcMain.handle('review-llm-options', () => {
  try {
    const { listPiProviders } = require('./dist/core/pi-models.js')
    return { success: true, piProviders: listPiProviders() }
  } catch (error) {
    console.error('读取本机 pi 模型配置失败:', error)
    return { success: false, piProviders: [], error: String(error) }
  }
})

// 托管配置（分支、LLM 提交信息开关与提示词）
ipcMain.handle('load-review-config', () => {
  try {
    return { success: true, config: reviewCore().git.readReviewConfig(getProjectRoot()) }
  } catch (error) {
    console.error('读取资产托管配置失败:', error)
    return { success: false, error: String(error), config: null }
  }
})

ipcMain.handle('save-review-config', (_, config) => {
  try {
    // 分支名校验在 writeReviewConfig 内部统一做（非法直接拒绝，不落盘）
    return reviewCore().git.writeReviewConfig(getProjectRoot(), config)
  } catch (error) {
    console.error('保存资产托管配置失败:', error)
    return { success: false, error: String(error) }
  }
})

// ---------- 一键同步资产（review-sync）----------
// 频道名与其它 review handler 一致用 kebab-case（preload 方法 reviewSyncPlan → review-sync-plan）。
// plan 只读（桌面端先预览再确认），apply 才写盘 + 一条总提交。逻辑全在 core/review-sync.ts，
// 与 CLI `ocean review sync` 同一份实现。
const emptySyncPlan = (error) => ({
  success: false,
  error,
  counts: {},
  total: 0,
  untrackedFiles: [],
  modifiedFiles: [],
  normalizeFiles: [],
  hasChanges: false,
  stalePending: 0,
  binaryFiles: [],
  skipped: [],
  skippedCounts: {},
  syncState: 'error',
  syncBranch: '',
})
const emptySyncResult = (error) => ({
  success: false,
  error,
  changed: false,
  normalizedFiles: [],
  addedFiles: [],
  modifiedFiles: [],
  counts: {},
  total: 0,
  stalePending: 0,
  binaryFiles: [],
  skipped: [],
  skippedCounts: {},
  syncState: 'error',
  syncBranch: '',
})

ipcMain.handle('review-sync-plan', () => {
  try {
    return reviewCore().sync.planAssetSync(getProjectRoot())
  } catch (error) {
    console.error('读取资产同步计划失败:', error)
    return emptySyncPlan(String(error))
  }
})

ipcMain.handle('review-sync-apply', () => {
  try {
    return reviewCore().sync.applyAssetSync(getProjectRoot())
  } catch (error) {
    console.error('同步资产失败:', error)
    return emptySyncResult(String(error))
  }
})

// ===== 资产引用图 IPC（引用/图谱/影响面读索引，索引不可用回落线上 .ocean）=====
// 轻量门禁：只读 index.json + index_meta，不调用 getStatus、不跑 git；索引来自某次 commit 快照，
// 未提交改动只有在回落 scan 时才会读到。返回值带 source: 'index' | 'scan' 供验证/埋点（UI 忽略）。

const emptyReferenceData = (error) => ({ success: false, error, data: [] })

const assetIndexReference = () => require('./dist/core/asset-index-reference.js')

const runReferenceQuery = (index, scan) =>
  assetIndexReference().runReferenceQuery({
    root: getProjectRoot(),
    userDataDir: app.getPath('userData'),
    index,
    scan,
  })

ipcMain.handle('reference-in', (_, kind, name) => {
  try {
    const selector = parseReferenceSelector(kind, name)
    if (selector.error) return emptyReferenceData(selector.error)
    const { source, data, indexMeta } = runReferenceQuery(
      (dbPath) => assetIndexReference().neighbors(dbPath, selector.kind, selector.name, 'in'),
      () => referenceCore().graph.referenceNeighbors(buildLiveReferenceGraph(getProjectRoot()), selector.kind, selector.name, 'in'),
    )
    return { success: true, source, data, ...(indexMeta ? { indexMeta } : {}) }
  } catch (error) {
    console.error('读取入向引用失败:', error)
    return emptyReferenceData(String(error))
  }
})

ipcMain.handle('reference-out', (_, kind, name) => {
  try {
    const selector = parseReferenceSelector(kind, name)
    if (selector.error) return emptyReferenceData(selector.error)
    const { source, data, indexMeta } = runReferenceQuery(
      (dbPath) => assetIndexReference().neighbors(dbPath, selector.kind, selector.name, 'out'),
      () => referenceCore().graph.referenceNeighbors(buildLiveReferenceGraph(getProjectRoot()), selector.kind, selector.name, 'out'),
    )
    return { success: true, source, data, ...(indexMeta ? { indexMeta } : {}) }
  } catch (error) {
    console.error('读取出向引用失败:', error)
    return emptyReferenceData(String(error))
  }
})

ipcMain.handle('reference-graph', (_, options) => {
  try {
    const root = getProjectRoot()
    const { graph: graphCore } = referenceCore()
    const request = options && typeof options === 'object' ? options : {}
    let centerSelector = null
    let depth
    if (request.center !== undefined) {
      const rawCenter = request.center
      if (!rawCenter || typeof rawCenter !== 'object') {
        return { success: false, error: i18n.tMain('prompts.centerMustBeObject', mainLanguage()) }
      }
      const selector = parseReferenceSelector(rawCenter.kind, rawCenter.name)
      if (selector.error) return { success: false, error: selector.error }
      if (request.depth !== undefined && (!Number.isInteger(request.depth) || request.depth <= 0)) {
        return { success: false, error: i18n.tMain('prompts.depthMustBePositiveInteger', mainLanguage()) }
      }
      centerSelector = { kind: selector.kind, name: selector.name }
      depth = request.depth === undefined ? graphCore.readReferenceGraphDepth(root) : request.depth
    }
    const { source, data, indexMeta } = runReferenceQuery(
      (dbPath) => assetIndexReference().graph(dbPath, centerSelector ? { center: centerSelector, depth } : undefined),
      () => {
        const fullGraph = buildLiveReferenceGraph(root)
        if (!centerSelector) return fullGraph
        return graphCore.subgraphAround(fullGraph, centerSelector.kind, centerSelector.name, depth)
      },
    )
    return { success: true, source, data, ...(indexMeta ? { indexMeta } : {}) }
  } catch (error) {
    console.error('读取引用图失败:', error)
    return { success: false, error: String(error), data: { nodes: [], edges: [] } }
  }
})

ipcMain.handle('reference-impact', (_, kind, name) => {
  try {
    const selector = parseReferenceSelector(kind, name)
    if (selector.error) {
      return { success: false, error: selector.error, data: { count: 0, references: [] } }
    }
    // 保留既有 desktop 影响面语义：直接入向（带 relation），与旧 referenceNeighbors 对拍一致。
    const { source, data: references, indexMeta } = runReferenceQuery(
      (dbPath) => assetIndexReference().neighbors(dbPath, selector.kind, selector.name, 'in'),
      () => referenceCore().graph.referenceNeighbors(buildLiveReferenceGraph(getProjectRoot()), selector.kind, selector.name, 'in'),
    )
    return {
      success: true,
      source,
      data: { count: references.length, references },
      ...(indexMeta ? { indexMeta } : {}),
    }
  } catch (error) {
    console.error('读取审核引用影响失败:', error)
    return { success: false, error: String(error), data: { count: 0, references: [] } }
  }
})

// ===== 引用索引初始化 IPC（referenceInit 核心，只入审核队列，不改已通过内容）=====
// 结果形状裁剪集中在 electron/core/reference-init-result.ts（可单测）；这里只做 require 与异常兜底。
// 状态持久化（general.json 的 reference.index）由页面的 load/save general-settings 做 read-merge-write。
const runReferenceInit = (root) => {
  try {
    const { referenceInit } = require('./dist/core/reference-init.js')
    const { toReferenceInitIpcResult } = require('./dist/core/reference-init-result.js')
    return toReferenceInitIpcResult(referenceInit(root))
  } catch (error) {
    // require 失败（dist 未构建）与执行异常走同一条失败路径：形状固定，页面不崩
    console.error('初始化引用失败:', error)
    return {
      success: false,
      data: { total: 0, counts: { upToDate: 0, queued: 0, pendingExists: 0, failed: 0 }, results: [] },
      error: `初始化引用失败: ${String(error)}`,
    }
  }
}

ipcMain.handle('reference-init', () => runReferenceInit(getProjectRoot()))

// ===== 资产索引 IPC（设置 → 索引）=====
// 逻辑名 index:get-status / index:set-enabled / index:rebuild，channel 名按仓库既有
// kebab-case 风格注册（与 review-git-status、reference-graph 一致）。
// 错误一律返回稳定错误码（no-project / disabled / unavailable / build-failed），
// 具体中文/英文文案由渲染层 i18n 决定，主进程不拼中文。
const getAssetIndexManager = () => {
  if (assetIndexManager) return assetIndexManager
  const { createAssetIndexManager, createWorkerBuildRunner } = require('./dist/source/desktop/assetIndex.js')
  const indexConfig = require('./dist/core/asset-index-config.js')
  assetIndexManager = createAssetIndexManager({
    getProjectRoot: () => (currentProjectPath || getProjectRoot()),
    getUserDataDir: () => app.getPath('userData'),
    readConfig: (root) => indexConfig.readAssetIndexConfig(root),
    updateConfig: (root, patch) => indexConfig.updateAssetIndexConfig(root, patch),
    // 构建在 worker_threads 里跑，主进程只收进度消息
    runBuild: createWorkerBuildRunner(path.join(__dirname, 'dist', 'core', 'asset-index-worker.js')),
  })
  return assetIndexManager
}

const assetIndexErrorCode = (error) => {
  const message = String(error && error.message ? error.message : error)
  if (message === 'no-project') return 'no-project'
  if (message === 'disabled') return 'disabled'
  if (message.includes('index.json')) return 'invalid-config'
  if (message.includes("Cannot find module")) return 'unavailable'
  return 'build-failed'
}

const withAssetIndex = (fn) => {
  try {
    return { success: true, status: fn(getAssetIndexManager()) }
  } catch (error) {
    console.error('资产索引操作失败:', error)
    return { success: false, error: assetIndexErrorCode(error), status: null }
  }
}

ipcMain.handle('index-get-status', () => {
  if (!currentProjectPath) return { success: false, error: 'no-project', status: null }
  return withAssetIndex((manager) => manager.getStatus())
})

ipcMain.handle('index-set-enabled', (_event, enabled) => {
  if (!currentProjectPath) return { success: false, error: 'no-project', status: null }
  return withAssetIndex((manager) => manager.setEnabled(enabled === true))
})

ipcMain.handle('index-rebuild', () => {
  if (!currentProjectPath) return { success: false, error: 'no-project', status: null }
  return withAssetIndex((manager) => manager.rebuild())
})

ipcMain.handle('index-set-auto-sync', (_event, enabled, intervalMinutes) => {
  if (!currentProjectPath) return { success: false, error: 'no-project', status: null }
  return withAssetIndex((manager) => manager.setAutoSync(enabled === true, Number(intervalMinutes)))
})

// ===== 六类列表/搜索的索引取数 IPC =====
// 成功且索引可用：source='index'；关闭/构建中/schema 不符：source='unavailable'，
// 渲染层收到 unavailable 时回落到既有 loader（页面视觉不变）。
const ASSET_INDEX_LIST_KINDS = new Set(['agents', 'nodes', 'resources', 'skills', 'knowledges', 'workflows'])

const readAgentSide = (root) => {
  try {
    const configPath = path.join(root, '.ocean', 'asset-root.json')
    if (!fs.existsSync(configPath)) return 'claude'
    const value = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
    const assetRoot = value && value.assetRoot
    return assetRoot === 'pi' || assetRoot === 'codex' ? assetRoot : 'claude'
  } catch {
    return 'claude'
  }
}

const withIndexQuery = (kind, run) => {
  if (!currentProjectPath) {
    return { success: false, source: 'unavailable', reason: 'no-project', items: [], nextCursor: null, total: 0, error: 'no-project' }
  }
  if (!ASSET_INDEX_LIST_KINDS.has(kind)) {
    return { success: false, source: 'unavailable', reason: 'invalid-kind', items: [], nextCursor: null, total: 0, error: 'invalid-kind' }
  }
  // 查询热路径只读配置事实源 index.json + index_meta，不触发 legacy 迁移、锁、getStatus 或任何 git 命令。
  const target = assetIndexReference().resolveIndexQueryTarget(currentProjectPath, app.getPath('userData'))
  if (!target.available) {
    if (target.reason === 'idle' || target.reason === 'schema-mismatch') {
      // 缺库/schema 不符时先让页面回落 loader，再调度后台构建；本次 IPC 不等待 worker。
      try {
        getAssetIndexManager().startBackgroundRebuild()
      } catch {}
    }
    const failed = target.reason === 'error' || target.reason === 'no-root'
    const out = {
      success: !failed,
      source: 'unavailable',
      reason: target.reason === 'no-root' ? 'no-project' : target.reason,
      items: [],
      nextCursor: null,
      total: 0,
    }
    if (target.meta) out.indexMeta = target.meta
    if (failed) out.error = target.reason === 'error' ? 'index-error' : 'no-project'
    return out
  }
  try {
    const { listAssetsPage, searchAssetsPage } = require('./dist/core/asset-index-query.js')
    const page = run({ listAssetsPage, searchAssetsPage, dbPath: target.dbPath, agentSide: readAgentSide(currentProjectPath) })
    return { success: true, source: 'index', indexMeta: target.meta, ...page }
  } catch (error) {
    console.error('索引取数失败:', error)
    return { success: false, source: 'unavailable', reason: 'error', items: [], nextCursor: null, total: 0, error: String(error) }
  }
}

ipcMain.handle('assets-list-by-kind', (_event, kind, options) =>
  withIndexQuery(kind, ({ listAssetsPage, dbPath, agentSide }) =>
    listAssetsPage(dbPath, kind, {
      agentSide,
      cursor: options && options.cursor ? String(options.cursor) : null,
      limit: options && options.limit !== undefined ? Number(options.limit) : undefined,
    }),
  ),
)

ipcMain.handle('assets-search', (_event, kind, query, options) =>
  withIndexQuery(kind, ({ searchAssetsPage, dbPath, agentSide }) =>
    searchAssetsPage(dbPath, kind, String(query ?? ''), {
      agentSide,
      cursor: options && options.cursor ? String(options.cursor) : null,
      limit: options && options.limit !== undefined ? Number(options.limit) : undefined,
    }),
  ),
)
