// 浏览器端 window.electronAPI 适配层。
// 桌面端由 electron/preload.dev.cjs 注入 electronAPI；网页端由本模块注入同形实现：
// INVOKE_METHODS 全集走 HTTP，2 个事件订阅（instance-detail-delta / agent-loop-event）共用一条 SSE。
// 集合需与 preload 方法保持同步（同步性由 webApiShim.test 从源码推导校验）。

type PushCallback = (payload: unknown) => void

function apiBase(): string {
  const fromEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_OCEAN_API
  if (fromEnv) return fromEnv
  // 必须延迟求值：模块加载时（如测试环境）window 可能还不存在
  return typeof window !== 'undefined' ? window.location.origin : ''
}

// 方法名 → IPC channel 名。preload 方法中绝大多数满足 camelCase→kebab-case，
// 以下 5 个是例外（与 electron/launch.cjs 的 ipcMain.handle 注册名逐一核对）
const CHANNEL_OVERRIDES: Record<string, string> = {
  callLLMApi: 'call-llm-api',
  saveLLMConfig: 'save-llm-config',
  loadLLMConfig: 'load-llm-config',
  testLLMConnection: 'test-llm-connection',
}

export const methodToChannel = (method: string): string =>
  CHANNEL_OVERRIDES[method] ?? method.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()

// 服务端注入到首页的 token（桌面端没有该全局变量）
function webToken(): string {
  const g = globalThis as unknown as { __OCEAN_WEB_TOKEN__?: string }
  return typeof g.__OCEAN_WEB_TOKEN__ === 'string' ? g.__OCEAN_WEB_TOKEN__ : ''
}

// preload.dev.cjs 的 invoke 方法全集（顺序与 preload 保持一致，便于比对）
// 导出供 electron/server/http 的 channel 白名单做交叉校验（两侧不能漂移）
export const INVOKE_METHODS = [
  'getAppVersion',
  'createWorkflowFolder', 'loadWorkflowMd', 'saveWorkflowMd', 'loadWorkflowFlowJson',
  'saveWorkflowFlowJson', 'saveWorkflowAsset', 'loadAllWorkflowFolders', 'loadLegacyWorkflows', 'deleteWorkflowFolder', 'renameWorkflowFolder',
  'pickWorkflowPackageExportPath', 'pickWorkflowPackageImportPath',
  'listWorkflowInstances', 'readInstanceFile', 'readInstanceDetail',
  'subscribeInstanceDetail', 'unsubscribeInstanceDetail',
  'listTasks', 'readTaskDetail', 'createTask', 'updateTask', 'saveTaskContext',
  'saveNodeFile', 'loadNodeFile', 'deleteNodeFile', 'loadAllNodeFiles',
  'saveLocalNode', 'loadLocalNode', 'loadAllLocalNodes', 'deleteLocalNode',
  'saveResourceFile', 'loadResourceFile', 'deleteResourceFile', 'loadAllResourceFiles',
  'saveAgentFile', 'loadAgentFile', 'deleteAgentFile', 'loadAllAgentFiles',
  'saveKnowledgeFile', 'loadKnowledgeFile', 'deleteKnowledgeFile', 'loadAllKnowledgeFiles',
  'listKnowledgeFolders',
  'createSkillDirectory', 'saveSkillDirectory', 'saveSkillFile', 'loadSkillFile', 'deleteSkillDirectory',
  'loadAllSkillDirectories', 'saveSkillResource', 'loadSkillResource', 'deleteSkillResource',
  'listSkillResources',
  'openFolderDialog', 'loadAppConfig', 'saveAppConfig', 'initProjectDir', 'setProjectPath',
  'loadGeneralSettings', 'saveGeneralSettings',
  'loadKnowledgeGraphConfig', 'saveKnowledgeGraphConfig', 'loadAssetRoot', 'saveAssetRoot',
  'testLLMConnection', 'testExecutablePath', 'checkCliInstalled', 'installCli',
  'callLLMApi', 'saveLLMConfig', 'loadLLMConfig',
  'saveAgenticConfig', 'loadAgenticConfig', 'executeAgenticTool',
  'runAgentLoop', 'abortAgentLoop',
  'saveSkillTemplateFile', 'loadSkillTemplateFile',
  'saveKnowledgeTemplateFile', 'loadKnowledgeTemplateFile',
]

const EVENT_METHODS: Record<string, string> = {
  onInstanceDetailDelta: 'instance-detail-delta',
  onAgentLoopEvent: 'agent-loop-event',
}

async function invoke(method: string, ...args: unknown[]): Promise<unknown> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  // 服务端启动时随机生成 token 并注入首页 HTML；没有 token 的跨站请求一律 401
  const token = webToken()
  if (token) headers['x-ocean-token'] = token
  const res = await fetch(`${apiBase()}/api/ipc/${methodToChannel(method)}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ args }),
  })
  return res.json()
}

let evtSource: EventSource | null = null
const listeners = new Map<string, Set<PushCallback>>()

// 网页端空实现：审核托管属 P2 桌面端能力，网页端只保证调用不抛错（storage.ts 据此降级）
const WEB_STUB_METHODS: Record<string, () => unknown> = {
  reviewGitStatus: () => ({ success: false, error: '审核托管暂仅支持桌面端', managed: false, pendingCommits: 0, pendingReviews: 0 }),
  reviewGitInit: () => ({ success: false, error: '审核托管暂仅支持桌面端' }),
  reviewGitBranchSet: () => ({ success: false, error: '审核托管暂仅支持桌面端' }),
  reviewGitLegacyRemove: () => ({ success: false, error: '审核托管暂仅支持桌面端' }),
  reviewList: () => ({ success: false, error: '审核托管暂仅支持桌面端', pending: [], rejected: [], approved: [] }),
  reviewDetail: () => ({ success: false, error: '审核托管暂仅支持桌面端', files: [], binaryFiles: [], deletedFiles: [], skippedPruneFiles: [] }),
  reviewApprove: () => ({ success: false, error: '审核托管暂仅支持桌面端' }),
  reviewReject: () => ({ success: false, error: '审核托管暂仅支持桌面端' }),
  reviewLlmOptions: () => ({ success: false, error: '审核托管暂仅支持桌面端', piProviders: [] }),
  reviewAssetHistory: () => ({ success: false, error: '审核托管暂仅支持桌面端', managed: false, commits: [] }),
  reviewAssetDiff: () => ({ success: false, error: '审核托管暂仅支持桌面端', files: [] }),
  loadReviewConfig: () => ({ success: false, error: '审核托管暂仅支持桌面端', config: null }),
  saveReviewConfig: () => ({ success: false, error: '审核托管暂仅支持桌面端' }),
}

function ensureEventSource(): void {
  if (evtSource) return
  // EventSource 不能自定义 header：token 走查询参数
  const token = webToken()
  const url = `${apiBase()}/api/events${token ? `?token=${encodeURIComponent(token)}` : ''}`
  evtSource = new EventSource(url)
  evtSource.onmessage = (ev: MessageEvent<string>) => {
    let channel: string | undefined
    let payload: unknown
    try {
      const parsed = JSON.parse(ev.data) as { channel: string; payload: unknown }
      channel = parsed.channel
      payload = parsed.payload
    } catch {
      return
    }
    if (!channel) return
    const set = listeners.get(channel)
    if (set) for (const cb of set) cb(payload)
  }
}

function subscribe(channel: string, cb: PushCallback): () => void {
  ensureEventSource()
  let set = listeners.get(channel)
  if (!set) {
    set = new Set()
    listeners.set(channel, set)
  }
  set.add(cb)
  return () => { set.delete(cb) }
}

export function installWebApi(): void {
  if (typeof window === 'undefined') return
  // 桌面端 preload 已注入则不覆盖
  if (window.electronAPI) return
  const api: Record<string, unknown> = {}
  for (const method of INVOKE_METHODS) {
    api[method] = (...args: unknown[]) => invoke(method, ...args)
  }
  for (const [method, channel] of Object.entries(EVENT_METHODS)) {
    api[method] = (cb: PushCallback) => subscribe(channel, cb)
  }
  for (const [method, stub] of Object.entries(WEB_STUB_METHODS)) {
    api[method] = stub
  }
  ;(window as unknown as { electronAPI: unknown }).electronAPI = api
  // 供前端区分桌面/网页环境（如设置页只在桌面端显示网页端开关）
  ;(window as unknown as { __OCEAN_WEB__?: boolean }).__OCEAN_WEB__ = true
}
