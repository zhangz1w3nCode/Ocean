import { create } from 'zustand'
import { createSingleFlight, type LoadOptions } from '../utils/singleFlight'
import type { CodebaseInfo, CreateCodebasePayload } from '../types'
import { useProjectStore } from './projectStore'
import i18n from '../i18n'
import { localizeMainErrorResult } from '../i18n/mainErrorMessages'

// 代码库 store：渲染进程经 Node 直连（nodeIntegration）调用桌面端适配模块
// （electron/source/desktop/codebases.ts 编译产物，core 内联为单文件）。
// 链路：store → (window).require(dist/source/desktop/codebases.js) → core 统一契约。
// 不经过 preload IPC，也不走 HTTP。

type DesktopModule = {
  listCodebases: (root: string) => Promise<CodebaseResultLike<{ codebases: CodebaseInfo[] }>>
  readCodebase: (root: string, name: string) => Promise<CodebaseResultLike<{ name: string; content: string }>>
  createCodebase: (root: string, name: string, opts: CreateCodebasePayload) => Promise<CodebaseResultLike<{ name: string }>>
  updateCodebase: (root: string, name: string, content: string) => Promise<CodebaseResultLike<{ name: string }>>
  deleteCodebase: (root: string, name: string) => Promise<CodebaseResultLike<{ name: string }>>
  searchCodebases: (root: string, keyword: string, opts?: { top?: number; context?: number }) => Promise<CodebaseResultLike<{ results: Array<{ name: string; matches: Array<{ line: number; text: string; before: string[]; after: string[] }> }> }>>
}

type CodebaseResultLike<T> = ({ success: true } & T) | { success: false; error: string }

const MODULE_RELATIVE = ['electron', 'dist', 'source', 'desktop', 'codebases.js'].join('/')

let moduleCache: DesktopModule | null = null

// 产物路径探测：dev 为启动 cwd（项目根），生产为 asar 内 resourcesPath
function resolveCandidates(): string[] {
  const candidates: string[] = []
  try {
    const w = window as unknown as { process?: { cwd?: () => string; resourcesPath?: string } }
    const proc = w.process
    if (proc?.cwd) candidates.push(`${proc.cwd()}/${MODULE_RELATIVE}`)
    if (proc?.resourcesPath) {
      candidates.push(`${proc.resourcesPath}/app.asar/${MODULE_RELATIVE}`)
      candidates.push(`${proc.resourcesPath}/${MODULE_RELATIVE}`)
    }
  } catch {
    // 非 Node 环境由 unavailable 兜底
  }
  return candidates
}

function loadDesktopModule(): DesktopModule | null {
  if (moduleCache) return moduleCache
  try {
    const w = window as unknown as { require?: NodeRequire }
    const req = w.require
    if (typeof req !== 'function') return null
    for (const candidate of resolveCandidates()) {
      let exists = false
      try {
        exists = req('fs').existsSync(candidate)
      } catch {
        exists = false
      }
      if (exists) {
        moduleCache = req(candidate) as DesktopModule
        return moduleCache
      }
    }
  } catch {
    return null
  }
  return null
}

function unavailable(action: string): { success: false; error: string } {
  return { success: false, error: i18n.t('app:store.errors.codebaseUnavailable', { action }) }
}

// 项目根从 projectStore 读取；未选择项目时返回空串交由适配层拦截
function projectRoot(): string {
  return useProjectStore.getState().currentProject?.path || ''
}

interface CodebaseState {
  codebases: CodebaseInfo[]
  isLoaded: boolean
  /** 最近一次成功加载完成时间（用于启动计划跳过刚加载过的当前页，避免重复读盘） */
  loadedAt: number
  isBusy: boolean
  loadCodebases: (options?: LoadOptions) => Promise<boolean>
  /** 项目/资产来源切换：作废进行中的加载，旧结果不写回 */
  invalidate: () => void
  createCodebase: (name: string, payload: CreateCodebasePayload) => Promise<{ success: boolean; error?: string }>
  updateCodebaseReadme: (name: string, content: string) => Promise<{ success: boolean; error?: string }>
  deleteCodebase: (name: string) => Promise<{ success: boolean; error?: string }>
  readCodebase: (name: string) => Promise<{ name: string; content: string } | null>
  searchCodebases: (keyword: string) => Promise<Array<{ name: string; matches: Array<{ line: number; text: string; before: string[]; after: string[] }> }> | null>
}

const loadCodebasesSingleFlight = createSingleFlight<boolean>()

export const useCodebaseStore = create<CodebaseState>((set, get) => ({
  codebases: [],
  isLoaded: false,
  loadedAt: 0,
  isBusy: false,

  loadCodebases: (options) => loadCodebasesSingleFlight(async ({ isCurrent }) => {
    const m = loadDesktopModule()
    if (!m) {
      set({ codebases: [], isLoaded: true, loadedAt: Date.now() })
      return false
    }
    const r = await m.listCodebases(projectRoot())
    if (!isCurrent()) return false
    if (!r.success) {
      // 失败不是“已加载”：不能写 loadedAt，否则启动计划会把它当作
      // 1.5s 内成功加载而跳过重试。
      set({ codebases: [], isLoaded: false, loadedAt: 0 })
      return false
    }
    set({ codebases: r.codebases, isLoaded: true, loadedAt: Date.now() })
    return true
  }, options),

  invalidate: () => {
    loadCodebasesSingleFlight.invalidate()
    set({ codebases: [], isLoaded: false, loadedAt: 0 })
  },

  createCodebase: async (name, payload) => {
    const m = loadDesktopModule()
    if (!m) return unavailable(i18n.t('codebases:actions.create'))
    set({ isBusy: true })
    try {
      const r = await m.createCodebase(projectRoot(), name, payload)
      if (!r.success) return localizeMainErrorResult({ success: false, error: r.error }, i18n.language)
      await get().loadCodebases()
      return { success: true }
    } catch (e: any) {
      // 兕底：core 已收敛契约，此处防未知异常冒泡为 unhandled rejection
      console.error('createCodebase 异常:', e)
      return localizeMainErrorResult({ success: false, error: e?.message || String(e) }, i18n.language)
    } finally {
      set({ isBusy: false })
    }
  },

  updateCodebaseReadme: async (name, content) => {
    const m = loadDesktopModule()
    if (!m) return unavailable(i18n.t('codebases:actions.update'))
    try {
      const r = await m.updateCodebase(projectRoot(), name, content)
      if (!r.success) return localizeMainErrorResult({ success: false, error: r.error }, i18n.language)
      await get().loadCodebases()
      return { success: true }
    } catch (e: any) {
      console.error('updateCodebaseReadme 异常:', e)
      return localizeMainErrorResult({ success: false, error: e?.message || String(e) }, i18n.language)
    }
  },

  deleteCodebase: async (name) => {
    const m = loadDesktopModule()
    if (!m) return unavailable(i18n.t('codebases:actions.delete'))
    try {
      const r = await m.deleteCodebase(projectRoot(), name)
      if (!r.success) return localizeMainErrorResult({ success: false, error: r.error }, i18n.language)
      set({ codebases: get().codebases.filter(c => c.name !== name) })
      return { success: true }
    } catch (e: any) {
      console.error('deleteCodebase 异常:', e)
      return localizeMainErrorResult({ success: false, error: e?.message || String(e) }, i18n.language)
    }
  },

  readCodebase: async (name) => {
    const m = loadDesktopModule()
    if (!m) return null
    const r = await m.readCodebase(projectRoot(), name)
    if (!r.success) return null
    return { name: r.name, content: r.content }
  },

  searchCodebases: async (keyword) => {
    const m = loadDesktopModule()
    if (!m) return null
    const r = await m.searchCodebases(projectRoot(), keyword)
    if (!r.success) return null
    return r.results
  },
}))
