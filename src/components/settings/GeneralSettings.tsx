import { useState, useEffect, useCallback } from 'react'
import type { FC } from 'react'
import { Settings, CheckCircle2, AlertCircle, Loader2, Terminal, RefreshCw, FileText, Globe, Copy } from 'lucide-react'
import { Button } from '../ui/Button'
import { Switch } from '../ui/Switch'
import { useToastStore } from '../../stores/toastStore'
import { useProjectStore } from '../../stores/projectStore'

interface CliCheckResult {
  installed: boolean
  working: boolean
  version: string | null
  commandPath: string | null
  wrapperPath: string | null
}

const SKILL_NAME = 'ocean-cli'

const SKILL_CONTENT = `---
name: ocean-cli
description: Ocean CLI 工具。通过 ocean 命令完成完整的自循环：创建资产、编排工作流、实例化执行、查看详情、优化迭代，以及任务库管理。触发词：执行工作流、跑工作流、ocean 命令、资产管理、创建节点、任务库、任务管理
---

# ocean-cli

## 命令一览

### 工作流执行

| 命令 | 作用 | 是否带 --instance |
|------|------|:---:|
| \`ocean workflow list\` | 列出可用工作流 | 否 |
| \`ocean workflow instance <name>\` | 创建工作流实例，返回 instance-id | 产出 id |
| \`ocean workflow instance list\` | 列出实例 | 否 |
| \`ocean workflow next\` | 拉取下一个节点内容 | 是 |
| \`ocean workflow complete\` | 交产物并推进 | 是 |
| \`ocean workflow fail\` | 标记失败 | 是 |
| \`ocean workflow choose\` | 决策分支选择 | 是 |
| \`ocean workflow status\` | 查看进度 | 是 |
| \`ocean workflow artifact list/view/search/timeline/diff\` | 产物操作 | 是 |
| \`ocean workflow context set/get\` | 上下文操作 | 是 |

### 资产管理

| 命令 | 子命令 | 作用 |
|------|--------|------|
| \`ocean node\` | list/read/create/update/delete | 节点 CRUD |
| \`ocean knowledge\` | list/read/create/update/delete/search、domain list/create/search/update | 知识 CRUD 与检索（支持子目录；create 有强制约束，见关键约定） |
| \`ocean resource\` | list/read/create/update/delete | 资源 CRUD |
| \`ocean agent\` | list/read/create/update/delete | 智能体 CRUD |
| \`ocean skill\` | list/read/create/update/delete | 技能 CRUD |

### 任务管理

任务存于 \`.ocean/tasks/\`（与桌面端任务库同一份存储与状态机；\`.ocean/tasks/{YYYY-MM-DD}/\` 日期目录不视为任务）。

| 命令 | 作用 |
|------|------|
| \`ocean task list\` | 列出任务（按更新时间倒序；\`--status\` 精确过滤，\`--keyword\` 对名称/处理人/仓库/标签/状态子串匹配，与桌面端同语义） |
| \`ocean task search <keyword>\` | 全文检索任务正文与上下文正文（\`--top N\`/\`--context N\`/\`--status\`；命中带位置与行号） |
| \`ocean task read <name>\` | 读取任务（元信息 + 正文 + 上下文主题 + 事件数） |
| \`ocean task create <name>\` | 创建任务（初始状态「等待处理」） |
| \`ocean task update <name>\` | 更新任务（含状态推进；未提供的字段保留原值） |
| \`ocean task context list/read/save <name>\` | 任务上下文（save 同名覆盖） |
| \`ocean task trace <name>\` | 处理时间线事件流（同一轮更新内字段变更事件在状态变更事件之前） |

### 工作流图编辑

| 命令 | 作用 |
|------|------|
| \`ocean workflow create <name>\` | 创建工作流（初始化 start + end） |
| \`ocean workflow add-node <name> --type/--label/--node-ref/--content/--condition\` | 添加节点，返回 node ID |
| \`ocean workflow connect <name> --from <id> --to <id> [--branch <name>]\` | 连接节点 |
| \`ocean workflow add-branch <name> --node <id> --name <name>\` | 添加分支（自动追加"其他"兜底） |
| \`ocean workflow remove-node <name> --node <id>\` | 删除节点 + 关联边 |
| \`ocean workflow disconnect <name> --from <id> --to <id> [--branch <name>]\` | 删除边 |
| \`ocean workflow list-nodes <name>\` | 列出节点表格 |
| \`ocean workflow list-edges <name>\` | 列出边表格 |
| \`ocean workflow read <name>\` | 读 WORKFLOW.md |
| \`ocean workflow read-flow <name>\` | 读 flow.json |
| \`ocean workflow generate <name>\` | dagre 自动布局 + 生成 WORKFLOW.md |
| \`ocean workflow doctor <name> [--json]\` | 检查工作流完整性（10 项检查） |
| \`ocean workflow delete <name>\` | 删除工作流 |
| \`ocean workflow rename <old> <new>\` | 重命名工作流 |
| \`ocean workflow local-node list/read/create/delete <wf> [name]\` | 局部节点 CRUD |

### 配置

| 命令 | 作用 |
|------|------|
| \`ocean config asset-root\` | 查询当前资产来源（pi 或 claude） |

## Agent 自循环

1. 创建资产: \`ocean skill/agent/resource/knowledge/node create\`
2. 编排工作流: \`ocean workflow create\` -> \`add-node\` -> \`connect\` -> \`add-branch\` -> \`doctor\` -> \`generate\`
3. 实例化执行: \`ocean workflow instance <name>\` -> \`next\` -> \`complete\`/\`choose\`/\`fail\` 循环
4. 查看详情: \`ocean workflow status\` + \`artifact list/view/diff/timeline\`
5. 优化迭代: \`ocean node/knowledge update\` + \`workflow remove-node/disconnect/add-node/connect\` -> \`doctor\` -> \`generate\` -> 重新实例化

## 关键约定

- 全局 flag: \`--root <path>\` 覆盖项目根
- 内容输入三选一: \`--content "短内容"\` / \`--content-file <path>\` / stdin（例外：ocean knowledge 与 ocean task 不适用）
- ocean knowledge create: \`--summary\` 与 \`--tags\` 必填不可为空；正文仅能用 \`--content "$(cat 文件)"\` 传入；正文开头不得包含 YAML frontmatter
- ocean knowledge update: \`--content\`/\`--summary\`/\`--tags\` 三项均可选（缺省保留原值），至少一项有效；正文仅 \`--content "$(cat 文件)"\` 且开头不得含 YAML frontmatter；update 后 status 回退 pending
- ocean knowledge domain: domain 即知识所在文件夹（相对 .ocean/knowledges），create/update 知识时自动写入 YAML 头 domain 字段；\`domain list\` 树形表格展示全部 domain 层级（名称列含树形前缀，不含知识卡片，JSON 为完整路径数组）、\`domain list <name>\` 仅列其直接子 domain（表格显示名称本身，JSON 为完整路径数组，不递归）、\`domain create <name>\` 建文件夹、\`domain search <keyword>\` 匹配名称、\`domain update <old> <new>\` 重命名并同步下属知识 domain 字段
- ocean task create/update/context save: 任务内容与上下文内容仅能用 \`--content "$(cat 文件)"\` 传入（禁用 --content-file / stdin，正文开头不得包含 YAML frontmatter）
- ocean task update: \`--content\`/\`--handler\`/\`--repo\`/\`--tags\`/\`--related\` 未提供则保留原值；显式清空用 \`--no-handler\`/\`--no-repo\`/\`--no-tags\`/\`--no-related\`（数组 flag 逗号分隔，如 \`--repo Ocean,pi-agent\`）
- ocean task 状态机（仅前进，终态锁定）: 等待处理 → 处理中 → 已完成|已取消；等待处理也可直接进终态；等待处理 → 处理中 必须已有处理人（本次 \`--handler\` 指定即自动流转，无需再加 \`--status\`）
- ocean task 检索分工: \`list --keyword\` 只搜摘要字段（同桌面端），正文/上下文正文检索用 \`search\`
- \`ocean workflow doctor\` 检查 10 项完整性（非空/起始/结束/出边/入边/孤立/分支/可达/边引用/文件引用）
- agents/skills 固定存于 \`.ocean/agents\`、\`.ocean/skills\`，不随资产来源设置变化；资产来源（pi 或 claude）只决定 agent frontmatter 的写入分侧
`

export const GeneralSettings: FC = () => {
  const { addToast } = useToastStore()
  const { currentProject } = useProjectStore()
  // 网页端子进程内没有桌面主进程可托管，浏览器里不显示该开关
  const isWebMode = !!(window as unknown as { __OCEAN_WEB__?: boolean }).__OCEAN_WEB__
  const [webEnabled, setWebEnabled] = useState(false)
  const [webRunning, setWebRunning] = useState(false)
  const [webBusy, setWebBusy] = useState(false)

  const refreshWebStatus = useCallback(async () => {
    const st = await window.electronAPI?.webServerStatus?.()
    setWebRunning(!!st?.running)
  }, [])

  useEffect(() => {
    if (isWebMode) return
    void refreshWebStatus()
    void window.electronAPI?.loadGeneralSettings?.().then((r) => {
      if (r?.success) setWebEnabled(!!r.settings?.webServerEnabled)
    })
  }, [isWebMode, refreshWebStatus])

  const toggleWebServer = useCallback(async (on: boolean) => {
    if (webBusy) return
    setWebBusy(true)
    try {
      if (on) {
        const r = await window.electronAPI?.webServerStart?.(currentProject?.path || '')
        if (!r?.success) {
          addToast(r?.error || '网页端启动失败', 'error')
          return
        }
      } else {
        await window.electronAPI?.webServerStop?.()
      }
      // 持久化到项目级 <项目>/.ocean/setting/general.json（保存 handler 自动创建目录与文件）
      const cur = await window.electronAPI?.loadGeneralSettings?.()
      const settings = { ...(cur?.settings ?? {}), webServerEnabled: on }
      const saved = await window.electronAPI?.saveGeneralSettings?.(settings)
      if (!saved?.success) {
        addToast('设置保存失败：' + (saved?.error || ''), 'error')
        return
      }
      setWebEnabled(on)
      await refreshWebStatus()
      addToast(on ? '网页端已启动' : '网页端已停止', 'success')
    } finally {
      setWebBusy(false)
    }
  }, [webBusy, currentProject, refreshWebStatus, addToast])

  const webUrl = 'http://127.0.0.1:8787'
  const [cliStatus, setCliStatus] = useState<CliCheckResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [skillInstalled, setSkillInstalled] = useState<boolean | null>(null)
  const [checkingSkill, setCheckingSkill] = useState(false)
  const [installingSkill, setInstallingSkill] = useState(false)
  const [assetDir, setAssetDir] = useState('.pi')

  const checkCli = useCallback(async (showToast = false) => {
    setChecking(true)
    try {
      const result = await window.electronAPI?.checkCliInstalled()
      setCliStatus(result ?? null)
      if (showToast) {
        if (result?.installed && result?.working) {
          addToast('CLI 已安装且可用', 'success')
        } else if (result?.installed && !result?.working) {
          addToast('CLI 已安装但无法正常运行', 'warning')
        } else {
          addToast('CLI 未安装', 'info')
        }
      }
    } catch {
      setCliStatus(null)
      if (showToast) addToast('检测失败', 'error')
    } finally {
      setChecking(false)
    }
  }, [addToast])

  const installCli = useCallback(async () => {
    setInstalling(true)
    try {
      const result = await window.electronAPI?.installCli()
      if (result?.success) {
        addToast('CLI 安装成功，可直接使用 ocean 命令', 'success')
        await checkCli()
      } else {
        addToast(`安装失败: ${result?.error || '未知错误'}`, 'error')
      }
    } catch (e: any) {
      addToast(`安装失败: ${e.message || String(e)}`, 'error')
    } finally {
      setInstalling(false)
    }
  }, [checkCli, addToast])

  const checkSkill = useCallback(async (showToast = false) => {
    setCheckingSkill(true)
    try {
      const result = await window.electronAPI?.loadSkillFile(SKILL_NAME)
      const installed = !!result?.content
      setSkillInstalled(installed)
      if (showToast) {
        addToast(installed ? 'Skill 已安装' : 'Skill 未安装', installed ? 'success' : 'info')
      }
    } catch {
      setSkillInstalled(null)
      if (showToast) addToast('检测失败', 'error')
    } finally {
      setCheckingSkill(false)
    }
  }, [addToast])

  const installSkill = useCallback(async () => {
    setInstallingSkill(true)
    try {
      const result = await window.electronAPI?.saveSkillFile(SKILL_NAME, SKILL_CONTENT)
      if (result?.success) {
        addToast('Skill 安装成功', 'success')
        await checkSkill()
      } else {
        addToast(`安装失败: ${result?.error || '未知错误'}`, 'error')
      }
    } catch (e: any) {
      addToast(`安装失败: ${e.message || String(e)}`, 'error')
    } finally {
      setInstallingSkill(false)
    }
  }, [checkSkill, addToast])

  useEffect(() => {
    checkCli()
  }, [checkCli])

  useEffect(() => {
    checkSkill()
  }, [checkSkill])

  useEffect(() => {
    window.electronAPI?.loadAssetRoot?.().then((result) => {
      if (result?.assetRoot) setAssetDir(result.assetRoot === 'pi' ? '.pi' : '.claude')
    })
  }, [])

  return (
    <div className="flex-1 p-6 overflow-y-auto">
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center gap-2 mb-6">
          <Settings size={20} className="text-macos-text-secondary" strokeWidth={1.5} />
          <h2 className="text-base font-medium text-macos-text">通用</h2>
        </div>

        <div className="flex flex-col gap-4">
          {/* ocean-cli 安装 */}
          <div className="p-4 rounded-lg border border-gray-100">
            <div className="flex items-center gap-2 mb-1">
              <Terminal size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
              <div className="text-sm font-medium text-macos-text">ocean-cli 安装</div>
            </div>
            <div className="text-xs text-macos-text-tertiary mb-3">
              安装 CLI 命令后，Agent 可通过 ocean 命令完成资产管理、工作流编排、实例化执行等完整自循环
            </div>

            {/* 状态显示 */}
            <div className="flex items-center gap-2 text-xs">
              {checking ? (
                <>
                  <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">检测中...</span>
                </>
              ) : cliStatus?.installed && cliStatus?.working ? (
                <>
                  <CheckCircle2 size={14} className="text-green-500" />
                  <span className="text-macos-text">已安装且可用</span>
                  {cliStatus.version && (
                    <span className="px-2 py-0.5 bg-green-50 rounded font-mono text-green-600 text-xs">
                      v{cliStatus.version}
                    </span>
                  )}
                  {cliStatus.commandPath && (
                    <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary">
                      {cliStatus.commandPath}
                    </span>
                  )}
                </>
              ) : cliStatus?.installed && !cliStatus?.working ? (
                <>
                  <AlertCircle size={14} className="text-amber-500" />
                  <span className="text-macos-text-secondary">已安装但无法正常运行，请重新安装</span>
                </>
              ) : (
                <>
                  <AlertCircle size={14} className="text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">未安装</span>
                </>
              )}
            </div>

            {/* 操作按钮 */}
            <div className="mt-3 flex items-center gap-2">
              {!cliStatus?.installed && !installing && (
                <Button variant="outline" size="sm" onClick={installCli}
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400">
                  安装 CLI
                </Button>
              )}
              {installing && (
                <Button variant="outline" size="sm" disabled
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700">
                  <Loader2 size={14} className="animate-spin mr-1" />
                  安装中...
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => checkCli(true)}
                disabled={checking || installing}
                className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg px-3 py-1.5 text-sm"
              >
                <RefreshCw size={14} className={`flex-shrink-0 ${checking ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          {/* ocean-cli skill */}
          <div className="p-4 rounded-lg border border-gray-100">
            <div className="flex items-center gap-2 mb-1">
              <FileText size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
              <div className="text-sm font-medium text-macos-text">ocean-cli skill</div>
            </div>
            <div className="text-xs text-macos-text-tertiary mb-3">
              在当前项目中安装 ocean-cli 使用指南 skill，Agent 可据此通过 ocean 命令完成完整自循环
            </div>

            {/* 状态显示 */}
            <div className="flex items-center gap-2 text-xs">
              {checkingSkill ? (
                <>
                  <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">检测中...</span>
                </>
              ) : skillInstalled ? (
                <>
                  <CheckCircle2 size={14} className="text-green-500" />
                  <span className="text-macos-text">已安装</span>
                  <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary">
                    {assetDir}/skills/{SKILL_NAME}/SKILL.md
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle size={14} className="text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">未安装</span>
                </>
              )}
            </div>

            {/* 操作按钮 */}
            <div className="mt-3 flex items-center gap-2">
              {!skillInstalled && !installingSkill && (
                <Button variant="outline" size="sm" onClick={installSkill}
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400">
                  安装 Skill
                </Button>
              )}
              {installingSkill && (
                <Button variant="outline" size="sm" disabled
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700">
                  <Loader2 size={14} className="animate-spin mr-1" />
                  安装中...
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => checkSkill(true)}
                disabled={checkingSkill || installingSkill}
                className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg px-3 py-1.5 text-sm"
              >
                <RefreshCw size={14} className={`flex-shrink-0 ${checkingSkill ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          {/* 网页端访问 */}
          {!isWebMode && (
            <div className="p-4 rounded-lg border border-gray-100">
              <div className="flex items-center gap-2 mb-1">
                <Globe size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
                <div className="text-sm font-medium text-macos-text">网页端访问</div>
                <div className="ml-auto">
                  <Switch checked={webEnabled} onChange={(v) => void toggleWebServer(v)} disabled={webBusy} size="sm" />
                </div>
              </div>
              <div className="text-xs text-macos-text-tertiary mb-3">
                在本机浏览器中使用 Ocean，与桌面端共享项目数据；开启后桌面端启动时将自动拉起
              </div>
              <div className="flex items-center gap-2 text-xs">
                {webBusy ? (
                  <>
                    <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                    <span className="text-macos-text-tertiary">处理中...</span>
                  </>
                ) : webRunning ? (
                  <>
                    <CheckCircle2 size={14} className="text-green-500" />
                    <span className="text-macos-text">运行中</span>
                    <button
                      className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-secondary hover:bg-gray-100 flex items-center gap-1"
                      onClick={() => {
                        void navigator.clipboard?.writeText(webUrl)
                        addToast('已复制地址', 'success')
                      }}
                    >
                      {webUrl}
                      <Copy size={11} />
                    </button>
                  </>
                ) : (
                  <>
                    <AlertCircle size={14} className="text-macos-text-tertiary" />
                    <span className="text-macos-text-tertiary">已停止</span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
