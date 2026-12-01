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
description: Ocean App的CLI工具 通过ocean cli可以操作被Ocean托管的各类资产(资源文件/知识/任务/技能/节点/工作流等) 触发词：执行工作流、跑工作流、ocean 命令、操作技能、创建节点、任务管理
---

# ocean-cli

## 命令

### 工作流相关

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

### 工作流设计/绘制相关命令（草稿 → save 两段式，编辑期不入队）

图编辑命令只改草稿（\`.ocean/reviewDraft/workflows/<name>.json\`，不入 git），只有 \`save\` 才提交：托管态恰好 1 条待审，未托管直接落盘。

| 命令 | 作用 |
|------|------|
| \`ocean workflow create <name> [--description <text>]\` | 新建草稿（start + end + 一条边），不落盘 |
| \`ocean workflow add-node <name> --type/--label/--node-ref/--content/--condition\` | 往草稿加节点，返回 node ID（无草稿时先从线上已通过版本派生） |
| \`ocean workflow connect <name> --from <id> --to <id> [--branch <name>]\` | 连边（改草稿） |
| \`ocean workflow add-branch <name> --node <id> --name <name>\` | 添加分支（自动追加"其他"兜底，改草稿） |
| \`ocean workflow remove-node <name> --node <id>\` | 删节点 + 关联边（改草稿） |
| \`ocean workflow disconnect <name> --from <id> --to <id> [--branch <name>]\` | 删边（改草稿） |
| \`ocean workflow generate <name>\` | dagre 自动布局（只作用于草稿） |
| \`ocean workflow draft <name>\` | 查看草稿状态（节点/边数量、baseCommit） |
| \`ocean workflow discard <name>\` | 丢弃草稿（不影响线上） |
| \`ocean workflow save <name>\` | **唯一提交入口**：校验 → 生成 WORKFLOW.md + meta-data/flow.json → 一次提交 → 删草稿 |
| \`ocean workflow import <name> --graph-file <path> [--description <text>]\` | 一次性导入整张图并直接提交（不产生草稿，自动化用） |
| \`ocean workflow list-nodes <name>\` / \`list-edges <name>\` / \`read-flow <name>\` / \`doctor <name>\` | 草稿存在时读草稿，否则读线上已通过版本 |
| \`ocean workflow read <name>\` | 读线上 WORKFLOW.md |
| \`ocean workflow delete <name>\` / \`rename <old> <new>\` | 删除/重命名工作流（草稿跟着删/改名） |
| \`ocean workflow local-node list/read/create/delete <wf> [name]\` | 局部节点 CRUD |

**破坏性变更**：旧的 create → add-node → generate 流程必须在末尾补 \`ocean workflow save <name>\`，否则不会落盘/入队。


### 节点管理

节点存于 \`.ocean/nodes/<name>.md\`（frontmatter 记 \`name\`/\`type\`/\`description\`，正文即节点内容）。

| 命令 | 作用 |
|------|------|
| \`ocean node list\` | 列出所有节点 |
| \`ocean node read <name>\` | 读取节点正文 |
| \`ocean node create <name>\` | 创建节点；\`--type\` 缺省 \`business\`，\`--description\` 可选 |
| \`ocean node update <name>\` | 更新节点；正文必传（\`--content\`/\`--content-file\`/管道三选一，缺省报错 exit 2），只改 \`--type\`/\`--description\` 时加 \`--no-content\` 表示不动正文 |
| \`ocean node delete <name>\` | 删除节点文件 |

### 资源管理

资源存于 \`.ocean/resources/<name>.md\`（frontmatter 记 \`id\`/\`type\`/\`description\`，正文即资源内容）。

| 命令 | 作用 |
|------|------|
| \`ocean resource list\` | 列出所有资源 |
| \`ocean resource read <name>\` | 读取资源正文 |
| \`ocean resource create <name>\` | 创建资源；\`--type\` 缺省 \`rule\`，\`--description\` 可选 |
| \`ocean resource update <name>\` | 更新资源；正文规则同节点（缺省报错，\`--no-content\` 保留正文） |
| \`ocean resource delete <name>\` | 删除资源文件 |

### 知识管理

知识存于 \`.ocean/knowledges/<path>.md\`（子目录即 domain，自动写入 YAML 头；新建状态为 \`pending\`）。隐藏目录（如 \`.raw/\`）下的卡片不由 \`list\` 列出，但 \`read\` 可按路径读到。

| 命令 | 作用 |
|------|------|
| \`ocean knowledge list\` | 列出所有知识 |
| \`ocean knowledge read <path>\` | 读取知识正文（\`<path>\` 相对 \`.ocean/knowledges/\`，如 \`project/xxx.md\`） |
| \`ocean knowledge create <path>\` | 创建知识；\`--summary\` 与 \`--tags\` 必填不可为空 |
| \`ocean knowledge update <path>\` | 更新知识；三项均可选、缺省保留原值；无正文则保留原正文；update 后 \`status\` 回退 \`pending\` |
| \`ocean knowledge delete <path>\` | 删除知识 |
| \`ocean knowledge search <keyword>\` | 只检索 \`status=validated\` 的知识，不返回原文；\`--top\`（默认 5）/\`--context\`（默认 2） |
| \`ocean knowledge domain list [name]\` / \`create <name>\` / \`search <keyword>\` / \`update <old> <new>\` | domain 文件夹的列表/创建/检索/重命名（重命名同步刷新下属知识的 domain 字段） |

### 智能体管理

智能体存于 \`.ocean/agents/<name>.md\`（同一份 md 承载两侧配置，读到哪些字段取决于 \`ocean config asset-root\`：pi 侧只看 pi 块，claude 侧只看 claude 块）。

| 命令 | 作用 |
|------|------|
| \`ocean agent list\` | 列出所有智能体 |
| \`ocean agent read <name>\` | 读取智能体（公共 \`name\`/\`description\`/正文 + 当前来源侧专有字段） |
| \`ocean agent create <name>\` | 创建智能体；\`--model\` 缺省 \`haiku\`、\`--system-prompt-mode\` 缺省 \`inherit\`，另有 \`--color\`/\`--tools\`/\`--inherit-project-context\`/\`--inherit-skills\` |
| \`ocean agent update <name>\` | 更新智能体；正文规则同节点（缺省报错，\`--no-content\` 保留正文）；\`--description\` 传空值不覆盖原描述 |
| \`ocean agent delete <name>\` | 删除智能体文件 |

### 技能管理

技能存于 \`.ocean/skills/<name>/\`（\`SKILL.md\` + \`scripts/\`、\`references/\`、\`examples/\` 三个子目录，create 时一并建好）。

| 命令 | 作用 |
|------|------|
| \`ocean skill list\` | 列出所有技能 |
| \`ocean skill read <name>\` | 读取技能正文（不含 frontmatter） |
| \`ocean skill create <name>\` | 创建技能；\`--description\` 必填 |
| \`ocean skill update <name>\` | 更新技能；正文规则同节点（缺省报错，\`--no-content\` 保留正文）；\`--description\` 可选，传空值不覆盖原描述 |
| \`ocean skill delete <name>\` | 删除技能目录（含全部子目录） |

### 代码库管理

代码库存于 \`.ocean/codebases/<name>/README.md\`（\`--related-codebases\` 的合法取值只能来自这里）。

| 命令 | 作用 |
|------|------|
| \`ocean codebases list\` | 列出所有代码库 |
| \`ocean codebases search <keyword>\` | 检索代码库 README 内容 |
| \`ocean codebases create <name>\` | 创建代码库，三选一：\`--url\` 克隆 / \`--from-local\` 复制本地目录 / 缺省空项目；可加 \`--description\` |
| \`ocean codebases update <name>\` | 更新代码库 README 内容 |
| \`ocean codebases delete <name>\` | 删除代码库 |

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

### 配置

| 命令 | 作用 |
|------|------|
| \`ocean config asset-root\` | 查询当前资产来源（pi 或 claude） |

## Agent 自循环

1. 创建资产: \`ocean skill/agent/resource/knowledge/node create\`
2. 编排工作流: \`ocean workflow create\` -> \`add-node\` -> \`connect\` -> \`add-branch\` -> \`doctor\` -> \`generate\` -> **\`save\`**（不 save 不落盘）
3. 实例化执行: \`ocean workflow instance <name>\` -> \`next\` -> \`complete\`/\`choose\`/\`fail\` 循环
4. 查看详情: \`ocean workflow status\` + \`artifact list/view/diff/timeline\`
5. 优化迭代: \`ocean node/knowledge update\` + \`workflow remove-node/disconnect/add-node/connect\`（改草稿） -> \`doctor\` -> \`generate\` -> **\`save\`** -> 重新实例化

## 关键约定

- 全局 flag: \`--root <path>\` 覆盖项目根
- 内容输入三选一: \`--content "短内容"\` / \`--content-file <path>\` / stdin（例外：ocean knowledge 与 ocean task 不适用）
- node/resource/agent/skill 的 update 必须提供正文（缺省报错 exit 2）；只改元信息时显式加 \`--no-content\` 表示不动正文（优先于 \`--content\`）；\`--description\` 不传或传空值均保留原描述
- ocean knowledge create: \`--summary\` 与 \`--tags\` 必填不可为空；正文仅能用 \`--content "$(cat 文件)"\` 传入；正文开头不得包含 YAML frontmatter
- ocean knowledge update: \`--content\`/\`--summary\`/\`--tags\` 三项均可选（缺省保留原值），至少一项有效；正文仅 \`--content "$(cat 文件)"\` 且开头不得含 YAML frontmatter；update 后 status 回退 pending
- ocean knowledge domain: domain 即知识所在文件夹（相对 .ocean/knowledges），create/update 知识时自动写入 YAML 头 domain 字段；\`domain list\` 树形表格展示全部 domain 层级（名称列含树形前缀，不含知识卡片，JSON 为完整路径数组）、\`domain list <name>\` 仅列其直接子 domain（表格显示名称本身，JSON 为完整路径数组，不递归）、\`domain create <name>\` 建文件夹、\`domain search <keyword>\` 匹配名称、\`domain update <old> <new>\` 重命名并同步下属知识 domain 字段
- ocean task create/update/context save: 任务内容与上下文内容仅能用 \`--content "$(cat 文件)"\` 传入（禁用 --content-file / stdin，正文开头不得包含 YAML frontmatter）
- ocean task update: \`--content\`/\`--handler\`/\`--related-codebases\`/\`--tags\`/\`--related\` 未提供则保留原值；显式清空用 \`--no-handler\`/\`--no-related-codebases\`/\`--no-tags\`/\`--no-related\`/\`--no-workflow\`/\`--no-workflow-instance\`（数组 flag 逗号分隔，如 \`--related-codebases Ocean,pi-agent\`；代码库名必须是当前项目 \`.ocean/codebases/\` 下真实存在的，否则报错 exit 2）
- ocean task 状态机（仅前进，终态锁定）: 等待处理 → 处理中 → 已完成|已取消；等待处理也可直接进终态；等待处理 → 处理中 必须已有处理人（本次 \`--handler\` 指定即自动流转，无需再加 \`--status\`）
- ocean task 检索分工: \`list --keyword\` 只搜摘要字段（同桌面端），正文/上下文正文检索用 \`search\`
- \`ocean workflow doctor\` 检查 11 项完整性（非空/起始/结束/出边/入边/孤立/分支/可达/边引用/文件引用/decision 判断内容完整性）
- agents/skills 固定存于 \`.ocean/agents\`、\`.ocean/skills\`，不随资产来源设置变化。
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
                    .ocean/skills/{SKILL_NAME}/SKILL.md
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
              {!installingSkill && (
                <Button variant="outline" size="sm" onClick={installSkill}
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400">
                  {skillInstalled ? '重新安装 Skill' : '安装 Skill'}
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
