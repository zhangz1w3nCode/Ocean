import { lazy, type LazyExoticComponent, type FC } from 'react'
import type { PageType } from '../stores/appStore'

// 路由级代码拆包：每个页面只在首次访问时加载对应 chunk。
// 这里保持「按导出名映射」而不是 default export，避免改动每个页面的导出方式。
export type PageComponent = LazyExoticComponent<FC>

type PageImporter = () => Promise<unknown>

// 默认首屏页面（agents）不在这里：它必须静态进入启动闭包，
// 否则小项目上「chunk 加载 + 数据加载」串联会把 content-ready 拖后 200ms 以上。
const pageImporters: Record<Exclude<PageType, 'project' | 'agents'>, PageImporter> = {
  nodes: () => import('./NodesPage'),
  resources: () => import('./ResourcesPage'),
  skills: () => import('./SkillsPage'),
  settings: () => import('./SettingsPage'),
  knowledges: () => import('../components/knowledge'),
  'reference-graph': () => import('./ReferenceGraphPage'),
  workflows: () => import('../components/workflow'),
  review: () => import('../components/review'),
  tasks: () => import('../components/tasks'),
  codebases: () => import('../components/codebases'),
}

export const pageComponents: Record<Exclude<PageType, 'project' | 'agents'>, PageComponent> = {
  nodes: lazy(() => import('./NodesPage').then((m) => ({ default: m.NodesPage }))),
  resources: lazy(() => import('./ResourcesPage').then((m) => ({ default: m.ResourcesPage }))),
  skills: lazy(() => import('./SkillsPage').then((m) => ({ default: m.SkillsPage }))),
  settings: lazy(() => import('./SettingsPage').then((m) => ({ default: m.SettingsPage }))),
  knowledges: lazy(() => import('../components/knowledge').then((m) => ({ default: m.KnowledgeLayout }))),
  'reference-graph': lazy(() => import('./ReferenceGraphPage').then((m) => ({ default: m.ReferenceGraphPage }))),
  workflows: lazy(() => import('../components/workflow').then((m) => ({ default: m.WorkflowLayout }))),
  review: lazy(() => import('../components/review').then((m) => ({ default: m.ReviewLayout }))),
  tasks: lazy(() => import('../components/tasks').then((m) => ({ default: m.TaskLayout }))),
  codebases: lazy(() => import('../components/codebases').then((m) => ({ default: m.CodebasesLayout }))),
}

// 预热：侧栏 hover / 空闲时预取模块，避免切页时出现 Suspense 空白。
// 已经加载过（浏览器模块缓存）时 import() 会立刻 resolve，不发第二次请求。
const prefetched = new Set<PageType>()

export const prefetchPage = (page: PageType): void => {
  if (page === 'project' || page === 'agents' || prefetched.has(page)) return
  prefetched.add(page)
  const importer = pageImporters[page]
  if (!importer) return
  void importer().catch(() => {
    // 预取失败不改变行为：真正切页时由 lazy 再请求一次并走错误边界/重试
    prefetched.delete(page)
  })
}
