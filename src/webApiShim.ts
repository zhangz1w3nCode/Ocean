// 浏览器端 window.electronAPI 适配层。
import i18n from './i18n'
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

// 网页端 API token。两种来源，优先级从高到低：
// 1. 生产/预览：electron/server 托管 dist 时在首页 HTML 注入 window.__OCEAN_WEB_TOKEN__
//    （桌面端没有该全局变量，取到空串 → invoke 不带 header）
// 2. dev：页面由 vite(5273) 提供，拿不到服务端注入，改由 `pnpm web:dev`（scripts/dev-web.mjs）
//    每次启动生成一个随机 token 给两侧，vite 侧以 VITE_OCEAN_WEB_TOKEN 进入 import.meta.env。
//    vite.config 在 build 时强制把它 define 成空串并清掉同名环境变量，所以不会被烘焙进 dist。
function windowToken(): string {
  const g = globalThis as unknown as { __OCEAN_WEB_TOKEN__?: string }
  return typeof g.__OCEAN_WEB_TOKEN__ === 'string' ? g.__OCEAN_WEB_TOKEN__ : ''
}

function importMetaEnv(): Record<string, string | undefined> {
  return (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}
}

// env 参数仅供单测注入；运行时恒为 import.meta.env（vite 把 VITE_* 变量放进去）
function envToken(env: Record<string, string | undefined> = importMetaEnv()): string {
  const fromEnv = env.VITE_OCEAN_WEB_TOKEN
  return typeof fromEnv === 'string' ? fromEnv : ''
}

// window 注入优先，env 兜底（dev），都无则空串（桌面端）
export function resolveWebToken(env: Record<string, string | undefined> = importMetaEnv()): string {
  return windowToken() || envToken(env)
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
  'loadKnowledgeGraphConfig', 'saveKnowledgeGraphConfig',
  'loadAssetGraphConfig', 'saveAssetGraphConfig',
  'loadAssetRoot', 'saveAssetRoot',
  'testLLMConnection', 'testExecutablePath', 'checkCliInstalled', 'installCli',
  'callLLMApi', 'saveLLMConfig', 'loadLLMConfig',
  'saveAgenticConfig', 'loadAgenticConfig', 'executeAgenticTool',
  'runAgentLoop', 'abortAgentLoop',
  'saveSkillTemplateFile', 'loadSkillTemplateFile',
  'saveKnowledgeTemplateFile', 'loadKnowledgeTemplateFile',
  'referenceIn', 'referenceOut', 'referenceGraph', 'referenceImpact', 'referenceInit',
  'indexGetStatus', 'indexSetEnabled', 'indexRebuild', 'indexSetAutoSync',
  'assetsListByKind', 'assetsSearch',
]

const EVENT_METHODS: Record<string, string> = {
  onInstanceDetailDelta: 'instance-detail-delta',
  onAgentLoopEvent: 'agent-loop-event',
}

async function invoke(method: string, ...args: unknown[]): Promise<unknown> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  // 没有 token 的跨站请求一律 401：token 来自服务端首页注入（生产）或 dev 注入（见 resolveWebToken）
  const token = resolveWebToken()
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
  reviewGitStatus: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), managed: false, pendingCommits: 0, pendingReviews: 0, syncState: 'unmanaged', syncBranch: '' }),
  reviewGitInit: () => ({ success: false, error: i18n.t('review:webDesktopOnly') }),
  reviewGitBranchSet: () => ({ success: false, error: i18n.t('review:webDesktopOnly') }),
  reviewGitLegacyRemove: () => ({ success: false, error: i18n.t('review:webDesktopOnly') }),
  reviewList: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), pending: [], rejected: [], approved: [] }),
  reviewDetail: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), files: [], binaryFiles: [], deletedFiles: [], skippedPruneFiles: [] }),
  reviewApprove: () => ({ success: false, error: i18n.t('review:webDesktopOnly') }),
  reviewReject: () => ({ success: false, error: i18n.t('review:webDesktopOnly') }),
  reviewLlmOptions: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), piProviders: [] }),
  reviewAssetHistory: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), managed: false, commits: [] }),
  reviewAssetDiff: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), files: [] }),
  loadReviewConfig: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), config: null }),
  saveReviewConfig: () => ({ success: false, error: i18n.t('review:webDesktopOnly') }),
  reviewSyncPlan: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), counts: {}, total: 0, untrackedFiles: [], modifiedFiles: [], normalizeFiles: [], hasChanges: false, stalePending: 0, binaryFiles: [], skipped: [], skippedCounts: {}, syncState: 'error', syncBranch: '' }),
  reviewSyncApply: () => ({ success: false, error: i18n.t('review:webDesktopOnly'), changed: false, normalizedFiles: [], addedFiles: [], modifiedFiles: [], counts: {}, total: 0, stalePending: 0, binaryFiles: [], skipped: [], skippedCounts: {}, syncState: 'error', syncBranch: '' }),
  // 资产索引属桌面端能力：网页端返回不可用，页面只渲染禁用态，不报错
  indexGetStatus: () => ({ success: false, error: i18n.t('settings:index.webDesktopOnly'), status: null }),
  indexSetEnabled: () => ({ success: false, error: i18n.t('settings:index.webDesktopOnly'), status: null }),
  indexRebuild: () => ({ success: false, error: i18n.t('settings:index.webDesktopOnly'), status: null }),
  indexSetAutoSync: () => ({ success: false, error: i18n.t('settings:index.webDesktopOnly'), status: null }),
  // 网页端没有本地索引：明确返回 unavailable，页面回落既有 loader
  assetsListByKind: () => ({ success: true, source: 'unavailable', reason: 'web', items: [], nextCursor: null, total: 0 }),
  assetsSearch: () => ({ success: true, source: 'unavailable', reason: 'web', items: [], nextCursor: null, total: 0 }),
}

function ensureEventSource(): void {
  if (evtSource) return
  // EventSource 不能自定义 header：token 走查询参数
  const token = resolveWebToken()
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
