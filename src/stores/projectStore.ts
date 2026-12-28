import { create } from 'zustand'
import type { Project, AppConfig } from '../types'
import {
  loadAppConfig,
  loadProjectLanguage,
  saveAppConfig,
  openFolderDialog,
  initProjectDir,
  setProjectPath,
  isElectron,
} from '../utils/storage'
import { changeAppLanguage } from '../i18n'
import { useAppStore } from './appStore'
import i18n from '../i18n'
import { registerAppConfigMemoryHandler } from '../utils/languageIntent'
interface ProjectState {
  // 状态
  isProjectLoaded: boolean
  currentProject: Project | null
  recentProjects: Project[]
  isLoading: boolean
  loadingMessage: string
  appConfig: AppConfig | null // 保存完整的AppConfig

  // 方法
  loadAppConfigOnStart: () => Promise<boolean>
  selectProject: (project: Project) => Promise<void>
  openProjectFromFolder: () => Promise<Project | null>
  removeRecentProject: (projectId: string) => Promise<void>
  setCurrentProject: (project: Project | null) => void
  getAppConfig: () => AppConfig | null
  updateAppConfig: (patch: Partial<AppConfig>) => Promise<boolean>
}

// 生成项目 ID（路径 hash）
const generateProjectId = (path: string): string => {
  // 简单的 hash 函数
  let hash = 0
  for (let i = 0; i < path.length; i++) {
    const char = path.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash // Convert to 32bit integer
  }
  return Math.abs(hash).toString(16).padStart(8, '0').slice(0, 16)
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  // 初始状态
  isProjectLoaded: false,
  currentProject: null,
  recentProjects: [],
  isLoading: false,
  loadingMessage: '',
  appConfig: null,

  // 获取当前AppConfig
  getAppConfig: () => get().appConfig,

  // 合并更新 AppConfig 并持久化：展开旧对象，保留 assetRoot / knowledgeGraphConfig 等所有字段
  updateAppConfig: async (patch: Partial<AppConfig>) => {
    const base: AppConfig = get().appConfig ?? {
      recentProjects: get().recentProjects,
      lastProjectPath: get().currentProject?.path ?? null,
      maxRecentProjects: 10,
    }
    const config: AppConfig = { ...base, ...patch }
    const saved = await saveAppConfig(config)
    set({ appConfig: config })
    return saved
  },

  // 启动时加载应用配置
  loadAppConfigOnStart: async () => {
    set({ isLoading: true, loadingMessage: i18n.t('app:store.loading.config') })

    try {
      const config = await loadAppConfig()

      set({
        recentProjects: config.recentProjects,
        appConfig: config,
      })

      // 初始化侧边栏导航顺序
      // 注：原先写法 await import('./appStore').then(m => m.useAppStore.getState()) 在生产包里
      // 会被 Rollup 裁剪 namespace 导致 m.useAppStore 为 undefined，自动恢复项目静默失败（既有 bug）
      const { initSidebarNavOrder, initSidebarCollapsed } = useAppStore.getState()
      initSidebarNavOrder(config.sidebarNavOrder as any)
      initSidebarCollapsed(config.sidebarCollapsed)

      // 如果有上次打开的项目，自动打开
      if (config.lastProjectPath) {
        const lastProject = config.recentProjects.find(
          p => p.path === config.lastProjectPath
        )

        if (lastProject) {
          set({ loadingMessage: i18n.t('app:store.loading.openProject') })
          await get().selectProject(lastProject)
          return true
        }
      }

      set({ isLoading: false, loadingMessage: '' })
      return false
    } catch (error) {
      console.error('加载应用配置失败:', error)
      set({ isLoading: false, loadingMessage: '' })
      return false
    }
  },

  // 选择项目
  selectProject: async (project: Project) => {
    set({ isLoading: true, loadingMessage: i18n.t('app:store.loading.openProject') })

    try {
      // 设置项目路径
      const result = await setProjectPath(project.path)
      if (!result.success) {
        throw new Error(i18n.t('app:store.errors.setProjectPath'))
      }

      // 语言跟随项目：读该项目 .ocean/setting/general.json；缺失/非法值回落 zh-CN。
      const language = await loadProjectLanguage(project.path)
      await changeAppLanguage(language)

      // 更新项目信息
      const updatedProject: Project = {
        ...project,
        id: result.projectId || project.id,
        name: result.projectName || project.name,
        lastOpenedAt: new Date().toISOString(),
      }

      // 更新最近项目列表
      const { recentProjects, appConfig } = get()
      let updatedRecentProjects = recentProjects.filter(p => p.path !== project.path)
      updatedRecentProjects = [updatedProject, ...updatedRecentProjects].slice(0, 10)

      // 保存应用配置：展开旧对象（不能手工重建，否则 assetRoot / knowledgeGraphConfig 会被静默丢掉）
      const config: AppConfig = {
        ...(appConfig ?? {
          recentProjects: updatedRecentProjects,
          lastProjectPath: project.path,
          maxRecentProjects: 10,
        }),
        recentProjects: updatedRecentProjects,
        lastProjectPath: project.path,
        // 项目语言同步记到 AppConfig：无项目冷启动时按上次语言渲染项目管理页。
        lastLanguage: language,
        maxRecentProjects: 10,
      }
      await saveAppConfig(config)

      set({
        isProjectLoaded: true,
        currentProject: updatedProject,
        recentProjects: updatedRecentProjects,
        appConfig: config,
        isLoading: false,
        loadingMessage: '',
      })
    } catch (error) {
      console.error('选择项目失败:', error)
      set({ isLoading: false, loadingMessage: '' })
      throw error
    }
  },

  // 从文件夹打开项目
  openProjectFromFolder: async () => {
    if (!isElectron()) {
      console.warn('浏览器环境不支持打开文件夹')
      return null
    }

    try {
      // 打开文件夹选择对话框（不显示加载状态，让用户正常选择）
      const projectPath = await openFolderDialog()
      if (!projectPath) {
        // 用户取消了选择
        return null
      }

      // 用户选择了文件夹，开始初始化，显示加载状态
      set({ isLoading: true, loadingMessage: i18n.t('app:store.loading.initProject') })

      // 初始化项目目录
      const result = await initProjectDir(projectPath)
      if (!result.success) {
        throw new Error(i18n.t('app:store.errors.initProjectDir'))
      }

      // 创建项目对象
      const project: Project = {
        id: result.projectId || generateProjectId(projectPath),
        name: result.projectName || '',
        path: projectPath,
        lastOpenedAt: new Date().toISOString(),
      }

      // 选择该项目
      await get().selectProject(project)

      return project
    } catch (error) {
      console.error('打开项目失败:', error)
      set({ isLoading: false, loadingMessage: '' })
      throw error
    }
  },

  // 从最近列表移除项目
  removeRecentProject: async (projectId: string) => {
    const { recentProjects, appConfig } = get()
    const updatedRecentProjects = recentProjects.filter(p => p.id !== projectId)

    // 保存应用配置：展开旧对象（不能手工重建，否则 assetRoot / knowledgeGraphConfig 会被静默丢掉）
    const config: AppConfig = {
      ...(appConfig ?? {
        recentProjects: updatedRecentProjects,
        lastProjectPath: get().currentProject?.path || null,
        maxRecentProjects: 10,
      }),
      recentProjects: updatedRecentProjects,
      lastProjectPath: get().currentProject?.path || null,
      maxRecentProjects: 10,
    }
    await saveAppConfig(config)

    set({ recentProjects: updatedRecentProjects, appConfig: config })
  },

  // 设置当前项目（用于切换项目）。
  // 进入项目选择页（project=null）时保持当前界面语言，不再重置为 zh-CN：
  // 具体语言由之后选中的项目在 selectProject 中按其 general.json 决定；
  // 冷启动无任何项目时由 bootstrap() 以默认 zh-CN 初始化。
  // 这里也不再清空主进程的当前项目，使主进程原生对话框（如“打开文件夹”）沿用与页面
  // 一致的当前语言，避免页面已是英文而对话框却被回退成中文。
  setCurrentProject: (project: Project | null) => {
    set({
      currentProject: project,
      isProjectLoaded: !!project,
    })
  },
}))

// lastLanguage 成功落盘后由 storage 通过此钩子回写内存 appConfig，
// 避免随后的侧边栏折叠/导航重排用旧快照把 lastLanguage 覆盖掉。
registerAppConfigMemoryHandler((patch) => {
  const state = useProjectStore.getState()
  if (!state.appConfig || state.appConfig.lastLanguage === patch.lastLanguage) return
  useProjectStore.setState({ appConfig: { ...state.appConfig, lastLanguage: patch.lastLanguage } })
})
