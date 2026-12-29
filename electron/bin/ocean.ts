#!/usr/bin/env -S node
// ocean CLI — Ocean 命令行工具（workflow CLI 改造为 ocean 命名空间）
// Usage: ocean [--root <path>] <namespace> [subcommand] [positional...] [--flags...]

import { resolveRoot, instanceWorkflow, readOutput, logTraceCommand, listWorkflows, listInstances, next, complete, fail, choose, status } from '../core/executor'
import { create } from '../core/instance'
import { list, view, search, timeline, diff, update, contextSet, contextGet } from '../core/artifact_query'
import { genId } from '../core/state'
import type { Limits } from '../core/state'

import * as nodeCrud from '../core/node'
import * as knowledgeCrud from '../core/knowledge'
import type { DomainNode } from '../core/knowledge'
import * as resourceCrud from '../core/resource'
import * as agentCrud from '../core/agent'
import * as skillCrud from '../core/skill'
import { handleTask } from '../source/cli/task'
import * as wfGraph from '../core/workflow'
import { listDraftNames } from '../core/workflow-draft'
import { handleCodebases } from '../source/cli/codebases'
import { handleReview } from '../source/cli/review'
import { handleAssetDiff } from '../source/cli/diff'
import { evalStrengthHelp, handleEval } from '../source/cli/eval'
import { handleSetting, settingHelp } from '../source/cli/setting'
import { handleReference, referenceHelp, validateReferenceArgs } from '../source/cli/reference'
import { structuralWriteBlock } from '../core/asset-write'
import { out, rawOut, printDataTable, printList, printJson, printAction, UsageError, readContent, readUpdateContent, setHelpJsonCapture, getHelpJsonCapture } from '../source/cli/common'
import { box, treeBox, wrapBlock } from '../source/cli/ui'

// ---------------------------------------------------------------------------
// Argument parser
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]): {
  root?: string
  namespace: string
  subcommand: string
  positional: string[]
  flags: Record<string, string | boolean>
  flagsMulti: Record<string, string[]>
  help: boolean
  version: boolean
} {
  const args = argv.slice(2)
  let root: string | undefined
  const positional: string[] = []
  const flags: Record<string, string | boolean> = {}
  const flagsMulti: Record<string, string[]> = {}
  let help = false
  let version = false

  let namespace = ''
  let subcommand = ''

  for (let j = 0; j < args.length; j++) {
    const arg = args[j]
    if (arg === '--root') {
      root = args[++j]
    } else if (arg.startsWith('--root=')) {
      root = arg.substring(7)
    } else if (arg === '--help' || arg === '-h') {
      help = true
    } else if (arg === '--version' || arg === '-v') {
      version = true
    } else if (arg.startsWith('--')) {
      const key = arg.substring(2)
      const next = args[j + 1]
      // 空串折叠为裸 flag（与 --json "" 等历史行为一致）；取值型 flag 的显式空值不在此层表达
      if (next !== undefined && !next.startsWith('--')) {
        const value = next === '' ? true : next
        flags[key] = value
        // 可重复 flag 留档全部出现；裸 flag/空串记为空串，供 --reference 缺值诊断。
        ;(flagsMulti[key] ||= []).push(typeof value === 'string' ? value : '')
        j++
      } else {
        flags[key] = true
        ;(flagsMulti[key] ||= []).push('')
      }
    } else {
      if (!namespace) {
        namespace = arg
      } else if (!subcommand) {
        subcommand = arg
      } else {
        positional.push(arg)
      }
    }
  }

  // help/version 子命令形式: ocean help [namespace], ocean version
  if (namespace === 'help' || namespace === '-h') {
    help = true
    namespace = subcommand
    subcommand = ''
  } else if (namespace === 'version' || namespace === '-v') {
    version = true
    namespace = ''
  }

  return { root, namespace, subcommand, positional, flags, flagsMulti, help, version }
}

function getLimit(flags: Record<string, string | boolean>, key: string, fallback: number): number {
  const val = flags[key]
  if (typeof val === 'string') return parseInt(val, 10)
  return fallback
}

function stripFrontmatter(text: string): string {
  if (text.startsWith('---')) {
    const end = text.indexOf('\n---', 3)
    if (end !== -1) {
      const after = text.indexOf('\n', end + 4)
      if (after !== -1) {
        return text.substring(after + 1).trim()
      }
    }
  }
  return text
}

// （readContent/rawOut/out/printDataTable/printList/printJson/printAction/UsageError
//  已提取至 ../source/cli/common.ts；显宽/换行/框/表/树在 ../source/cli/ui.ts）

// 写入结果输出：托管开启时内容只进队列 → 输出 queued <kind>/<name>/<ts>；未托管沿用 created/updated
// 托管态但内容与线上无差异（剥离审核字段后逐文件相同）→ 「与线上无差异，未入队」，没有快照时间戳。
function printWriteResult(
  json: boolean,
  kind: string,
  name: string,
  res: { queued?: boolean; timestamp?: string; unchanged?: boolean; skippedBinaryFiles?: string[] },
  action: 'created' | 'updated' | 'generated' | 'saved' | 'imported',
  label?: string,
): void {
  // 目录型资产里被丢掉的非文本文件必须说出来：否则用户以为编辑已保存（P1-A/P2-R2）
  const skipped = Array.isArray(res.skippedBinaryFiles) ? res.skippedBinaryFiles : []
  const skippedNote = skipped.length > 0
    ? `${skipped.length} 个非文本文件未纳入审核快照（原文件保持不变）: ${skipped.join(', ')}`
    : ''
  if (res.unchanged) {
    if (json) {
      if (skippedNote) process.stderr.write(`提示: ${skippedNote}\n`)
      printJson({ action: 'unchanged', kind, name })
    } else {
      rawOut('与线上无差异，未入队')
      if (skippedNote) rawOut(`提示: ${skippedNote}`)
    }
    return
  }
  if (res.queued) {
    if (json) {
      if (skippedNote) process.stderr.write(`提示: ${skippedNote}\n`)
      printJson({ action: 'queued', kind, name, timestamp: res.timestamp })
    } else {
      rawOut(`queued ${kind}/${name}/${res.timestamp}`)
      if (skippedNote) rawOut(`提示: ${skippedNote}`)
    }
    return
  }
  const fields: Record<string, string> = label === 'path' ? { path: name } : { name }
  if (json) {
    if (skippedNote) process.stderr.write(`提示: ${skippedNote}\n`)
    printJson({ action, ...fields })
  } else {
    printAction(action, fields)
    if (skippedNote) rawOut(`提示: ${skippedNote}`)
  }
}

// 托管开启时拒绝直接改线上目录的结构性操作（入队模型下没有直写逃生口，D6）
// 仓库存在但 git 不可用（error）时同样拒绝，并带上 git stderr（P1-2）
function assertStructuralWritable(root: string, action: string): void {
  const blocked = structuralWriteBlock(root, action)
  if (blocked) throw new Error(blocked)
}

const assertDeletable = (root: string): void => assertStructuralWritable(root, '删除')
const assertRenamable = (root: string): void => assertStructuralWritable(root, '重命名')
const assertDomainWritable = (root: string): void => assertStructuralWritable(root, '调整知识 domain')

// 无表头单列细线框，用于包裹树形展示（左对齐保留缩进，行间无分隔线）
function printDomainBox(lines: string[]): void {
  rawOut(treeBox(lines))
}

function printMarkdownTable(text: string): void {
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    rawOut(text)
    return
  }
  const lines = text.split('\n').filter(Boolean)
  // 只有表头 + 分隔行的空表格也要走表格路径（printDataTable 会输出「无数据」），
  // 否则会把 ``| # | 节点 | ...|`` 这堆竖线原样塞进方框里
  if (lines.length < 2 || !/^\|[\s-|]+\|$/.test(lines[1])) {
    out(text || '（无数据）')
    return
  }
  const parseRow = (line: string) => line.split('|').map(s => s.trim()).filter(Boolean)
  printDataTable(parseRow(lines[0]), lines.slice(2).map(parseRow))
}

function markdownTableToJson(text: string): any[] {
  const lines = text.split('\n').filter(Boolean)
  if (lines.length < 3) return []
  if (!/^\|[\s-|]+\|$/.test(lines[1])) return []
  const parseRow = (line: string) => line.split('|').map(s => s.trim()).filter(Boolean)
  const headers = parseRow(lines[0])
  return lines.slice(2).map(line => {
    const cells = parseRow(line)
    const obj: Record<string, string> = {}
    headers.forEach((h, i) => { obj[h] = cells[i] || '' })
    return obj
  })
}

// （printJson / printAction / UsageError 已提取至 ../source/cli/common.ts，此处经 import 复用）

// ---------------------------------------------------------------------------
// Usage Error (exit 2 for usage errors, exit 1 for runtime errors)
// ---------------------------------------------------------------------------

function err(e: any): void {
  const code = e instanceof UsageError ? 2 : 1
  // 错误框与正常输出共用同一套宽度与换行逻辑，避免长错误文本把边框撞破
  process.stderr.write(box(e.message) + '\n')
  process.exit(code)
}

// ---------------------------------------------------------------------------
// Help / Version
// ---------------------------------------------------------------------------

// 版本由 build:cli 在构建期通过 bun --define 注入（__OCEAN_CLI_VERSION__），
// 编译后的单文件二进制运行期不能再读取 cli/package.json。
// 该声明在 tsc/node 直接运行源码时不存在，靠 typeof 守卫安全回退到 package.json。
declare const __OCEAN_CLI_VERSION__: string

function getVersion(): string {
  if (typeof __OCEAN_CLI_VERSION__ === 'string' && __OCEAN_CLI_VERSION__) {
    return __OCEAN_CLI_VERSION__
  }
  const path = require('path')
  const candidates = [
    path.join(__dirname, '..', 'package.json'),
    path.join(__dirname, '..', '..', '..', 'package.json'),
  ]
  for (const p of candidates) {
    try {
      const pkg = require(p)
      if (pkg.version) return pkg.version
    } catch {}
  }
  return 'unknown'
}

function printVersion(): void {
  out(`ocean ${getVersion()}`)
}

function printHelp(namespace?: string, subcommand?: string, json: boolean = false): void {
  if (json) {
    setHelpJsonCapture([])
  }
  if (!namespace) {
    out(`ocean — Ocean 命令行工具

用法: ocean [--root <path>] <namespace> [subcommand] [positional...] [--flags...]

全局选项:
  --root <path>      覆盖项目根目录
  --help, -h         显示帮助信息
  --version, -v      显示版本号

命名空间:
  workflow    工作流执行与图编辑
  node        节点 CRUD
  knowledge   知识 CRUD
  resource    资源 CRUD
  agent       智能体 CRUD
  skill       技能 CRUD
  review      资产审核队列与本地托管（list | show [--diff] | diff | approve | reject | sync）
  diff        同一已通过资产在两个 git 版本（ref）之间的差异
  task        任务库 CRUD
  reference   资产引用图查询与自检
  eval        评估数据：trace 采集 / 打锚 / 抽取 / 候选 / 批次 / 强度账本（trace | candidate | batches | strength）
  setting     项目级设置：LLM 模型查看 / 资产来源（llm | source）

运行 'ocean <namespace> --help' 查看命名空间的详细用法。`)
    return
  }

  switch (namespace) {
    case 'workflow':
      if (subcommand) {
        switch (subcommand) {
          case 'instance':
            out(`ocean workflow instance — 创建工作流实例 / 列出实例

用法:
  ocean workflow instance <name> [--input <string>]   创建实例
  ocean workflow instance list [--workflow <name>] [--keyword <kw>]   列出/搜索实例

列出实例:
  ocean workflow instance list [--workflow <name>] [--keyword <kw...>]

列出实例 flag:
  --workflow <name>           仅列出指定工作流的实例
  --keyword <kw...>           关键词搜索实例，支持两种写法（多词为 AND 全部命中才显示）：
                                空格分隔多个词: --keyword "词1" "词2"
                                逗号分隔（中英文逗号均可）: --keyword "词1,词2"
                              匹配实例 ID、工作流名、状态、初始输入，大小写不敏感
  --json                       JSON 格式输出

创建实例参数:
  <name>                      工作流名称（必填）

创建实例 flag:
  --input <string>            初始输入内容（必填）
  --max-steps <n>             最大步数上限（默认 100）
  --max-loop <n>              最大循环次数上限（默认 10）
  --max-retry <n>             最大重试次数上限（默认 2）
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录
`)
            break
          case 'next':
            out(`ocean workflow next — 拉取下一个节点内容

用法: ocean workflow next --instance <id> [--flags...]

flag:
  --instance <id>             实例 ID（必填）
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          case 'complete':
            out(`ocean workflow complete — 交产物并推进

用法: ocean workflow complete --instance <id> [--flags...]

flag:
  --instance <id>             实例 ID（必填）
  --output <string>           产物内容
  --output-file <path>        产物文件路径
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          case 'fail':
            out(`ocean workflow fail — 标记失败

用法: ocean workflow fail --instance <id> --reason <string>

flag:
  --instance <id>             实例 ID（必填）
  --reason <string>           失败原因
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          case 'choose':
            out(`ocean workflow choose — 决策分支选择

用法: ocean workflow choose --instance <id> --branch <name> --reason <string>

flag:
  --instance <id>             实例 ID（必填）
  --branch <name>             分支名称（必填）
  --reason <string>           选择原因（必填）
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          case 'status':
            out(`ocean workflow status — 查看进度

用法: ocean workflow status --instance <id> [--flags...]

flag:
  --instance <id>             实例 ID（必填）
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          case 'artifact':
            out(`ocean workflow artifact — 产物操作

用法: ocean workflow artifact <sub> --instance <id> [--flags...]

子命令:
  list                         列出所有产物
  view                         查看产物详情
  search                       按关键词搜索产物
  timeline                     产物时间线
  diff                         产物 diff
  update                       更新产物（自动创建新版本）

flag（所有子命令通用）:
  --instance <id>             实例 ID（必填）
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录

flag（view 专用）:
  --node <id>                 节点 ID
  --invoke <id>               invoke ID
  --artifact-version <v>       版本号（如 v1、v2）

flag（search 专用）:
  --keyword <string>          搜索关键词

flag（diff 专用）:
  --node <id>                 节点 ID
  --invoke <id>               invoke ID（指定后对比同 invoke 的版本差异）
  --version-from <v>          起始版本号（如 v1）
  --version-to <v>            目标版本号（如 v2）
  --context <n>               上下文行数（默认 3）
  --full                       输出完整 diff

flag（update 专用）:
  --node <id>                 节点 ID（必填）
  --invoke <id>               invoke ID（必填）
  --output <string>           产物内容
  --output-file <path>        从文件读取产物内容`)
            break
          case 'context':
            out(`ocean workflow context — 上下文操作

用法: ocean workflow context <set|get> --instance <id> [--flags...]

子命令:
  set                          设置上下文
  get                          获取上下文

flag:
  --instance <id>             实例 ID（必填）
  --topic <string>            上下文主题（set 必填）
  --content <string>          上下文内容（set 必填）
  --json                       JSON 格式输出（get 专用）
  --root <path>               覆盖项目根目录`)
            break
          case 'save':
            out(`ocean workflow save — 提交草稿（唯一提交入口）

用法: ocean workflow save <name>

先校验草稿图（空图 / 缺 start / 缺 end / start 未连出 / end 未连入 / 孤立节点 /
decision 分支未连全 / 不可达），通过后由草稿生成 WORKFLOW.md 与 meta-data/flow.json，
一次写入（托管态 = 恰好 1 条待审快照），成功后删除草稿。
校验失败会报错并保留草稿。

flag:
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          case 'import':
            out(`ocean workflow import — 一次性导入整张图并提交（不产生草稿）

用法: ocean workflow import <name> --graph-file <path> [--description <text>]

--graph-file 是整张图的 JSON：{ nodes, edges }（也接受 { flow: { nodes, edges } } 的草稿文件）。
校验通过后一次写入（托管态 = 恰好 1 条待审快照）。若该工作流已存在未提交草稿，
会拒绝导入（先 save 或 discard），避免与草稿分叉。

flag:
  --graph-file <path>         图 JSON 文件（必填）
  --description <text>        覆盖图里的 description
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          case 'draft':
            out(`ocean workflow draft — 查看草稿状态

用法: ocean workflow draft <name>

输出：是否有草稿、节点/边数量、baseCommit（派生时的托管分支 HEAD）、是否已前移、草稿文件路径。

flag:
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          case 'discard':
            out(`ocean workflow discard — 丢弃草稿（不影响线上）

用法: ocean workflow discard <name>

flag:
  --json                       JSON 格式输出
  --root <path>               覆盖项目根目录`)
            break
          default:
            out(`未知的 workflow 子命令: ${subcommand}
运行 'ocean workflow --help' 查看可用子命令。`)
        }
        break
      }
      out(`ocean workflow — 工作流执行与图编辑

用法: ocean workflow <subcommand> [positional...] [--flags...]

执行子命令:
  list                          列出可用工作流（有草稿的名字后加 *；--json 为 { name, draft, id }，id 取自 WORKFLOW.md）
  instance <name>              创建工作流实例，返回 instance-id
  instance list                 列出实例（--workflow 按工作流名过滤，--keyword 支持逗号分隔多关键词 AND 搜索）
  next                          拉取下一个节点内容
  complete                      交产物并推进
  fail                          标记失败
  choose                        决策分支选择
  status                        查看进度
  artifact list/view/search/timeline/diff    产物操作
  context set/get               上下文操作

图编辑（草稿 → 保存 两段式，与桌面端一致）：
  草稿期（只改 .ocean/reviewDraft/workflows/<name>.json，不写盘、不入队）：
    create <name> [--description <text>]   新建草稿（start + end + 一条边）
    add-node <name> --type/--label/--node-ref/--content/--condition
                                 加节点；无草稿时先从线上已通过版本派生
    connect <name> --from <id> --to <id> [--branch <name>]      连线
    add-branch <name> --node <id> --name <name>                  加分支（自动追加"其他"兜底）
    remove-node <name> --node <id>                               删节点 + 关联边
    disconnect <name> --from <id> --to <id> [--branch <name>]    删边
    generate <name>              dagre 自动布局（只作用于草稿）
    draft <name>                 查看草稿状态（节点/边数量、baseCommit）
    discard <name>               丢弃草稿（不影响线上）
  提交：
    save <name>                  校验草稿 → 生成 WORKFLOW.md + meta-data/flow.json → 一次提交并删草稿
    import <name> --graph-file <path> [--description <text>]
                                 一次性导入整张图并直接提交（不产生草稿，自动化用）
  读取（草稿存在时读草稿，否则读线上已通过版本）：
    list-nodes <name> / list-edges <name> / read-flow <name> / doctor <name>
    read <name>                  读线上 WORKFLOW.md

  这是破坏性变更：旧的 create → add-node → generate 流程必须在末尾补
  『ocean workflow save <name>』，否则不会落盘/入队。
  （旧流程在托管态下每一步立即入队，后续命令仍读未变动的线上图：
    add-node 后 connect 找不到新节点、generate 会覆盖并丢掉先前节点。编辑期只改草稿后该问题不再存在。）

其它子命令:
  delete <name>                删除工作流（连带删除草稿）
  rename <old> <new>           重命名工作流（草稿跟着改名）
  migrate-legacy               把旧的单文件工作流（.ocean/workflows/<name>.md）迁移成文件夹结构
                               （md 原样保留 + 由 frontmatter 的 flowData 生成 meta-data/flow.json）
  local-node list/read/create/update/delete <wf> [name]   局部节点 CRUD
                               （托管中只改草稿：create/update/delete 随 workflow save 一次入队）

常用 flag:
  --instance <id>              实例 ID
  --json                       JSON 格式输出
  --root <path>                覆盖项目根目录`)
      break
    case 'node':
      out(`ocean node — 节点 CRUD

用法: ocean node <subcommand> <name> [--flags...]

子命令:
  list                          列出所有节点
  read <name>                  读取节点内容
  create <name>                创建节点
  update <name>                更新节点
  delete <name>                删除节点

常用 flag:
  --type <type>                节点类型
  --description <text>         节点描述
  --content "文本"             短内容直接传
  --content-file <path>         长内容指向文件
  stdin                        管道输入（三选一）

update 必须提供正文（三选一，缺省报错）；只修改元信息请显式传 --no-content（表示不更新正文）`)
      break
    case 'knowledge':
      out(`ocean knowledge — 知识 CRUD

用法: ocean knowledge <subcommand> <path> [--flags...]

子命令:
  list                          列出所有知识
  read <path>                  读取知识内容
  create <path>                创建知识
  update <path>                更新知识
  delete <path>                删除知识
  search <keyword>             检索线上全部知识（不返回原文）
  domain list [name]            列出 domain 结构
  domain create <name>          创建 domain
  domain search <keyword>       按 keyword 匹配 domain 名称
  domain update <old> <new>     重命名 domain（同步刷新知识字段）

常用 flag:
  --summary <text>              知识摘要（create 必填）
  --tags <tag1,tag2>           标签（逗号分隔，create 必填）

create 内容传入（仅此一种，禁用 --content-file / stdin）:
  --content "文本"             正文；长内容 "$(cat 文件)"
                                正文开头不得包含 YAML frontmatter

update: 三项均可选（缺省保留原值），至少一项有效:
  --content "文本"             同 create 约束，缺省保留原正文
  --summary / --tags           缺省保留原值
  禁用 --content-file / stdin

search flag:
  --top N                       返回条数（默认 5）
  --context N                   命中上下文行数（默认 2）

domain 说明:
  domain = 知识所在文件夹（相对 .ocean/knowledges）；create/update 知识时
  自动写入 YAML 头的 domain 字段，顶层知识无 domain
  domain list 全景树形展示全部 domain（不含知识卡片）
  domain list <name> 仅列出其直接子 domain 名称`)
      break
    case 'resource':
      out(`ocean resource — 资源 CRUD

用法: ocean resource <subcommand> <name> [--flags...]

子命令:
  list                          列出所有资源
  read <name>                  读取资源内容
  create <name>                创建资源
  update <name>                更新资源
  delete <name>                删除资源

常用 flag:
  --type <type>                资源类型
  --description <text>         资源描述
  --content "文本"             短内容直接传
  --content-file <path>         长内容指向文件
  stdin                        管道输入（三选一）

update 必须提供正文（三选一，缺省报错）；只修改元信息请显式传 --no-content（表示不更新正文）`)
      break
    case 'agent':
      out(`ocean agent — 智能体 CRUD

用法: ocean agent <subcommand> <name> [--flags...]

子命令:
  list                          列出所有智能体
  read <name>                  读取智能体（按当前资产来源展示：公共的 name/description/正文 + 该侧专有字段）
  create <name>                创建智能体
  update <name>                更新智能体
  delete <name>                删除智能体

说明：同一份 md 文件同时承载 pi / claude / codex 三侧配置，展示哪些字段取决于当前资产来源
      （ocean setting source）。pi 侧只看 pi 块，claude 侧只看 claude 块，codex 侧只看 codex 块；
      扁平存量文件在 pi/codex 侧展示专有字段，claude 侧不展示——写入与读取保持对称。
      codex 侧支持 --description、--model 与正文；--color/--tools/--system-prompt-mode 等仅适用于 pi/claude。

常用 flag:
  --description <text>         智能体描述
  --model <model>              模型名称（pi 为 provider/model，codex 为直接模型名，claude 为 haiku/sonnet/opus）
  --color <color>              颜色标识（仅 pi/claude）
  --tools <tools>              工具列表（仅 pi/claude）
  --system-prompt-mode <mode>  系统提示模式（仅 pi/claude）
  --inherit-project-context    继承项目上下文（仅 pi/claude）
  --inherit-skills             继承技能（仅 pi/claude）
  --content "文本"             短内容直接传
  --content-file <path>         长内容指向文件
  stdin                        管道输入（三选一）

update 必须提供正文（三选一，缺省报错）；只修改元信息请显式传 --no-content（表示不更新正文）`)
      break
    case 'skill':
      out(`ocean skill — 技能 CRUD

用法: ocean skill <subcommand> <name> [--flags...]

子命令:
  list                          列出所有技能
  read <name>                  读取技能内容
  create <name>                创建技能
  update <name>                更新技能
  delete <name>                删除技能

常用 flag:
  --description <text>         技能描述
  --content "文本"             短内容直接传
  --content-file <path>         长内容指向文件
  stdin                        管道输入（三选一）

update 必须提供正文（三选一，缺省报错）；只修改元信息请显式传 --no-content（表示不更新正文）
（--description 不传或传空值则保留原描述）`)
      break
    case 'task':
      if (subcommand) {
        const common = `
通用 flag:
  --json                       JSON 格式输出
  --root <path>                覆盖项目根目录`
        switch (subcommand) {
          case 'list':
            out(`ocean task list — 列出任务

用法: ocean task list [--flags...]

flag:
  --status <状态>             按状态精确过滤（等待处理|处理中|已完成|已取消）
  --keyword <kw>              对 名称/处理人/关联仓库/标签/状态 做子串匹配（不区分大小写）${common}`)
            break
          case 'read':
            out(`ocean task read — 读取任务

用法: ocean task read <name> [--flags...]

参数:
  <name>                      任务名称（必填）

输出：元信息 + 任务内容 + 上下文主题（完整 detail 请用 --json）${common}`)
            break
          case 'create':
            out(`ocean task create — 创建任务

用法: ocean task create <name> [--flags...]

参数:
  <name>                      任务名称（必填，作目录名，不能含 / \\ .. 且 ≤100 字符）

flag:
  --content <text>            任务内容（必填，仅此一种；禁用 --content-file / stdin）
                                正文开头不得包含 YAML frontmatter
  --handler <name>             处理人（选填）
  --related-codebases <r1,r2>  关联仓库（逗号分隔 可使用ocean codebases list查看可用仓库）
  --tags <t1,t2>               标签（逗号分隔）
  --related <n1,n2>            关联任务（逗号分隔，仅收录已存在的任务）
  --context <text>             初始上下文内容（写入 context/{--context-folder}/初始上下文.md）
  --context-folder <name>      初始上下文所在文件夹（传 --context 时必填）
  --workflow <name>            绑定 Ocean 工作流（可选，必须是 .ocean/workflows/ 下已存在的工作流）
  --workflow-instance <id>     绑定工作流实例（可选，必须属于所绑定工作流；不可脱离工作流单独指定）

初始状态固定为「等待处理」（与桌面端一致）${common}`)
            break
          case 'update':
            out(`ocean task update — 更新任务

用法: ocean task update <name> [--flags...]

参数:
  <name>                      任务名称（必填）

flag（未提供的字段保留原值）:
  --content <text>            任务内容（仅此一种，禁用 --content-file / stdin；
                                不传则保留原正文，正文开头不得包含 YAML frontmatter）
  --handler <name>             处理人
  --related-codebases <r1,r2>  关联仓库（逗号分隔 可使用ocean codebases list查看可用仓库）
  --tags <t1,t2>               标签（逗号分隔）
  --related <n1,n2>            关联任务（逗号分隔）
  --workflow <name>            绑定 Ocean 工作流（必须是 .ocean/workflows/ 下已存在的工作流）
  --workflow-instance <id>     绑定工作流实例（必须属于所绑定工作流）
  --status <状态>             推进状态（等待处理|处理中|已完成|已取消）

清空某字段用显式开关：--no-handler / --no-related-codebases / --no-tags / --no-related / --no-workflow / --no-workflow-instance
（不能传空字符串：解析器会把 --flag 后紧跟的 -- 开头内容视为另一个 flag；--no-workflow 会连带清空实例）

状态机（仅前进，终态锁定）:
  等待处理 → 处理中 → 已完成 | 已取消
  等待处理 → 已完成 | 已取消（允许直接进终态）
  「等待处理 → 处理中」必须已有处理人：本次同时 --handler 指定即自动流转，无需再加 --status${common}`)
            break
          case 'context':
            out(`ocean task context — 任务上下文

用法: ocean task context <list|read|save> <name> [--flags...]

子命令:
  list <name>                  列出全部上下文（含文件夹列）
  read <name> --topic <t> [--folder <f>]     读取指定上下文内容
  save <name> --topic <t> --folder <f>      新增/更新上下文（同一路径同名覆盖）

上下文文件夹（保存必填）：写入一律落 context/{folder}/{topic}.md，同一文件夹下可存多个上下文文件。
read 不传 --folder 时只命中存量平铺上下文（context/{topic}.md，历史数据兼容读取）。

save 的内容传入（仅此一种，禁用 --content-file / stdin）:
  --content <text>             上下文正文（长内容可 --content "$(cat 文件)"，开头不得含 YAML frontmatter）${common}`)
            break
          case 'trace':
            out(`ocean task trace — 处理时间线

用法: ocean task trace <name> [--flags...]

参数:
  <name>                      任务名称（必填）

输出：trace.jsonl 事件流（同一次变更内字段变更事件在前、状态变更事件在后）${common}`)
            break
          case 'search':
            out(`ocean task search — 全文检索

用法: ocean task search <keyword> [--flags...]

参数:
  <keyword>                   检索关键词（必填，不区分大小写）

检索范围：任务正文 + 每个任务上下文正文
（与 list --keyword 的分工：list 只过摘要字段——名称/处理人/仓库/标签/状态，
与桌面端任务库一致；search 负表正文维度）

输出：命中的任务 + 位置（任务内容 / 上下文主题）+ 行号 + 前后上下文行，不返回全文

flag:
  --top N                      返回条数（默认 5，按命中数倒序）
  --context N                  命中上下文行数（默认 2）
  --status <状态>             仅检索该状态的任务${common}`)
            break
          default:
            out(`未知的 task 子命令: ${subcommand}
运行 'ocean task --help' 查看可用子命令。`)
        }
        break
      }
      out(`ocean task — 任务库 CRUD

用法: ocean task <subcommand> [positional...] [--flags...]

数据与语义：任务存在 .ocean/tasks/ 下，与桌面端同一份存储、同一个状态机
（.ocean/tasks/{name}/TASK.md + context/*.md + trace/trace.jsonl；.ocean/tasks/{YYYY-MM-DD}/ 日期目录不视为任务）

子命令:
  list                          列出任务（按更新时间倒序）
  read <name>                  读取任务
  create <name>                创建任务
  update <name>                更新任务（含状态推进）
  search <keyword>             全文检索（任务正文 + 上下文正文）
  context list/read/save        任务上下文
  trace <name>                  处理时间线事件流

状态机：等待处理 → 处理中 → 已完成 | 已取消（等待处理可直接进终态；终态锁定；
等待处理→处理中需先有处理人）

常用 flag:
  --status <状态>              过滤 / 推进状态
  --keyword <kw>               列表关键词
  --content <text>             内容（仅此一种，禁用 --content-file / stdin）
  --json                        JSON 格式输出
  --root <path>                覆盖项目根目录

运行 'ocean task <subcommand> --help' 查看子命令详情。`)
      break
    case 'codebases':
      out(`ocean codebases — 代码库管理

用法: ocean codebases <subcommand> <name> [keyword] [--flags...]

子命令:
  list                          列出所有代码库
  search <keyword>             检索代码库 README 内容
  create <name>                创建代码库（三种方式见下）
  update <name>                更新代码库 README 内容
  delete <name>                删除代码库

创建方式（三选一）:
  --url <repo>                 从 URL 克隆（git clone）
  --from-local <path>          从本地目录复制
  （默认）空项目               新建目录与 README.md

常用 flag:
  --description <text>         项目描述（空项目/URL/本地创建时可选）
  --content "文本"             空项目创建时直接作为 README 初始内容；update 更新内容
  --top N                      search 返回条数（默认 5）
  --context N                  search 命中上下文行数（默认 2）
  --content-file <path>        update 长内容指向文件
  stdin                        update 管道输入（三选一）

存储: .ocean/codebases/{name}/（README.md）`)
      break
    case 'review':
      out(`ocean review — 资产审核队列与本地托管（.ocean/.git，仅本地分支）

用法: ocean review <subcommand>

子命令:
  list    列出待审/已拒绝/已通过（已通过来自 git log）
  show    查看某条待审的文件与主文件内容（--diff 追加逐文件对比）
  diff    待审快照 vs 线上已通过版本（托管分支 HEAD）的逐文件 unified diff
  approve 通过：先回退该资产范围手动改动到 HEAD → 落盘 + 该资产一条提交 + 删除队列快照（--by 必填）
  reject  拒绝：原因必填，只改队列快照，不动线上与 git
  sync    一键同步资产：把 .ocean/ 下已有资产规范化为「已通过」并一次性提交（首次同步门禁：已同步后不重复提交；默认 dry-run，--apply 执行）
  status  托管状态（是否托管、分支、待审数、未提交变更数、首次同步状态）
  init    开启托管：git init + 白名单 .gitignore + 现有资产基线提交（分支与基线 hash 写入 review-git.json）
  branch  切换托管分支（不存在则新建，保留历史）

用法:
  ocean review diff <type> <name> <timestamp> [--context N] [--json]
  ocean review show <type> <name> <timestamp> [--diff]
  ocean review approve <type> <name> <timestamp> --by <human[:name]|agent:<id>> [--message <text>] [--force] [--allow-self-approve]
  ocean review sync [--apply] [--json]

flag:
  --status pending|approved|rejected   list 的状态筛选（默认 pending）
  --type <kind>                        按资产类型筛选（nodes|resources|agents|knowledges|skills|workflows）
  --by <human[:name]|agent:<id>>       approve 必填：审批人身份（缺失/格式非法 exit 2），写进提交 trailer「Reviewed-by: <by>」
  --message <text>                     approve 的自定义提交信息
  --force                              approve 时允许放过两类拦截：用旧快照覆盖更新的待审快照、快照基线已落后于线上（默认均拒绝），并于输出里列出放过的项
  --allow-self-approve                 approve 的自批逃生口：来源 actor == --by 时默认拒绝（exit 1），加此开关才放行，并在提交里写「Self-approved: true」、输出告警
  --reason <text>                      reject 的拒绝原因（必填）
  --apply                              sync 时真正写入审核标记并提交（默认只打印计划，不写盘不提交）
  --diff                               show 时追加逐文件 diff（与 review diff 同一份输出）
  --context N                          diff / show --diff 的上下文行数（默认 3）
  --json                               JSON 格式输出（show --json --diff 时 diff 作为 JSON 字段；show --json 带 stale / deletedFiles / skippedPruneFiles）
  --root <path>                        覆盖项目根目录

审批溯源：
  --by 必填（human[:name] 或 agent:<id>，缺失/格式非法 exit 2）；提交追加 trailer「Reviewed-by: <by>」，
  资产主 Markdown frontmatter 追加「approver」。快照 metadata 带 provenance（trace|instance|manual）时写
  「Source: <kind>:<ref> (actor: <actor>)」；没有来源的历史快照视为 legacy，允许通过但告警并写「Source: legacy:unknown」
  （不要求所有历史快照补 source，避免卡死现有队列）。来源 actor 与 --by 相同视为自批：默认拒绝（exit 1），
  加 --allow-self-approve 才放行，并写「Self-approved: true」并在输出告警。

diff 只比正文：reviewStatus / reviewedAt / reviewReason / approver 这类审核字段不参与对比
（stdout 不出现它们，被剔过时在 stderr 提示一行）。二进制文件只标记、不产 diff；
新建资产（线上没有该文件）按空内容对比；无可见差异时输出「无内容变化」。

线上 / 已通过 = 托管分支 HEAD：入队不检查工作区是否干净（已跟踪文件的手动改动 / 未跟踪文件都不拦入队）；
审核 diff / 详情 / 无差异判定一律读 HEAD 树、不读工作区；update 类命令的现有内容底稿优先读 HEAD
（HEAD 没有时回退磁盘）；approve 先回退该资产范围的手动改动到 HEAD 再落盘快照并提交，
该资产内未跟踪的手工文件保留原样、不入提交。

通过时会从线上（HEAD）删除的文件（快照域内、文本、不在快照内 = 作者在草稿里删掉的）会单独列一行，
review diff / show --diff / approve 输出与 JSON（deletedFiles）都给；快照域之外的 HEAD 路径
（如 skills/<n>/**/instance/**）一律保留并列为 skippedPruneFiles；工作区未跟踪的手工文件不在 HEAD、
不删也不列入（当作没看到）。删除清单是按当前线上（HEAD）算的：条目已过时（stale = 基线已落后于线上）时
通过会被拒绝，删除只会在 --force 强过时发生，因此那一行写「该条目已过时，通过会被拒绝；
若用 --force 强制通过，将删除 N 个文件」，不是「本次通过会删除 N 个文件」。

资产写入一律入队，没有直写逃生口（内容与线上无差异时不入队：剥掉审核字段后逐文件相同即可）；
托管开启时 delete 子命令不可用。

sync（一键同步资产）：把 .ocean/ 下已有资产（未跟踪的 + 有未提交改动的）采纳为「已通过」并一次性提交，
跳过逐条审核；默认 dry-run 打印当前同步状态（第一次同步（可同步） / 已同步（不会重复提交））与计划，
加 --apply 才写盘并提交。规范化（补 reviewStatus/reviewedAt）只对六类目录内快照域内的文本主文件做；
二进制/非 UTF-8 文件不补审核标记但**原样入库**（内容一字不改，单独列在 binaryFiles）；
instance 段 / .git 目录 / .DS_Store / .review.json / 快照域外的文件一律不写、不 stage、不删除（计入 skipped）；
不动审核队列（只统计受影响的过期待审条数并提示，不删除不改写）、不动 .gitignore 与 review-git.json。

首次同步门禁：.ocean/review-git.json 记录设置中选中的托管分支 branch 与初始化提交 initialCommit
（review init 的基线提交 hash）；判定取 refs/heads/<branch> 的 tip 是否等于 initialCommit：
相等（或分支还没提交过）→ first（可同步）；不等 → synced（已同步，--apply 不写盘、不提交，输出「已同步」，退出码 0）。
initialCommit 缺失时用该分支根提交兜底；未托管 → unmanaged；仓库不可用 / git 失败 → error。
切分支按新配置分支的 tip 判定：从初始提交切出的新分支仍是 first，从已同步提交切出的新分支是 synced。
--json 输出计划/结果对象带 syncState / syncBranch / syncInitialCommit / syncTip（apply 已同步时带 alreadySynced: true）。`)
      break
    case 'diff':
      out(`ocean diff — 同一已通过资产在两个 git 版本（ref）之间的差异

用法:
  ocean diff <kind> <name> --from <ref> [--to <ref>] [--context N] [--json]

参数:
  <kind>               nodes | resources | agents | knowledges | skills | workflows
  <name>               资产名（与 list / review 里一致，不带 .md）
  --from <ref>         必填。起始版本：短 SHA / HEAD / HEAD~2 / tag
  --to <ref>           目标版本（缺省 HEAD）
  --context N          diff 上下文行数（默认 3，同时作用于文本与 --json 的 diff 字段）
  --json               JSON 输出（{ success, from, to, files: [{ relPath, status, binary, adds, dels, diff }] }）
  --root <path>        覆盖项目根目录

与 ocean review diff 的区别（别混用）:
  ocean review diff <type> <name> <timestamp>   审核队列里的**待审快照** vs 线上（还没通过的内容）
  ocean diff <kind> <name> --from <ref>         **两个已通过版本之间**的差异（只读 git 历史，不看队列）

语义:
  - 只读 git 历史，不读工作区：未提交的改动不会出现在结果里
  - 目录型资产（skills / workflows）逐文件比较，运行期目录 instance/ 不参与
  - 一侧不存在的文件标 A（新增）/ D（删除）；二进制文件只标记 binary，不产 diff
  - 文本先剥审核字段（reviewStatus / reviewedAt / reviewReason）再比：两条版本只差审核字段
    不算内容差异（stderr 提示一行）；完全没有差异时输出「两个版本之间没有内容差异」
  - 未开启托管 / ref 非法 / 资产在两个版本里都不存在 → 退出码非 0；
    --json 下错误也是合法 JSON（{ success: false, error }）`)
      break
    case 'setting':
      out(settingHelp())
      break
    case 'reference':
      out(referenceHelp())
      break
    case 'eval':
      if (subcommand === 'trace') {
        out(`ocean eval trace — 会话 trace 采集、打锚与事实抽取

用法:
  ocean eval trace ingest <file|-> [--harness codex|pi|auto] [--json]
  ocean eval trace scan --dir <path> [--harness codex|pi|auto] [--since YYYY-MM-DD] [--json]
  ocean eval trace list [--json]
  ocean eval trace show <trace_id> [--limit N] [--json]
  ocean eval trace anchor <trace_id> [--force] [--json]
  ocean eval trace anchor --all [--since YYYY-MM-DD] [--force] [--json]
  ocean eval trace anchors [trace_id] [--json]
  ocean eval trace extract <trace_id> [--anchor <id>] [--limit N] [--model <provider>/<model>|--model <model>] [--dry-run] [--json]

子命令:
  ingest                       把单个 Codex/Pi 会话 JSONL 归一后写入 .ocean/traces/<trace_id>/
  scan                         递归扫描目录下的 .jsonl（不跟随符号链接）并逐个 ingest
  list                         列出已有 trace（--json 为数组）
  show                         查看单个 trace 的元信息与事件（--limit 取最近 N 条）
  anchor                       对一个 trace 打锚并覆盖写 anchors.jsonl；已有结果默认跳过
  anchors                      读取已计算的锚点；不带 trace_id 时汇总全部 trace（--json 为数组）
  extract                      对锚点窗口调用 LLM 抽事实并写 .ocean/candidates/<id>.json

flag:
  --harness codex|pi|auto      会话格式；缺省 auto（首行 session_meta → codex，session → pi）
  --dir <path>                 scan 的根目录（必填）
  --since YYYY-MM-DD           scan 按文件 mtime 过滤；anchor --all 按 trace 的 last_ts 过滤
  --limit N                    show 只显示最近 N 条事件；extract 限制本次处理的锚点数
  --model <provider>/<model>    extract 指定本次模型；也接受裸 <model>（在当前 provider 唯一命中时）
                                优先级：--model > 评测定义 model（PR9 预留）> setting/extract.json > llm-config defaultModel
                                未知模型或裸名歧义 → exit 2（提示 ocean setting llm 查看可用模型）
  --force                      anchor 已有 anchors.jsonl 也重算覆盖
  --all                        anchor 处理所有 trace
  --anchor <id>                extract 只处理指定锚点
  --dry-run                    extract 只打印 payload 摘要，不调用模型、不写候选
  --json                       JSON 格式输出
  --root <path>                覆盖项目根目录

幂等:
  同一 trace_id + seq 已存在则跳过；重复 ingest 不新增事件行。
  anchor 的 anchor_id 只由 trace_id + kind + startSeq + endSeq 决定，重算结果稳定；
  默认跳过已有 anchors.jsonl，--force 才覆盖。`)
        break
      }
      if (subcommand === 'candidate') {
        out(`ocean eval candidate — 候选查看与物化入审核队列

用法:
  ocean eval candidate list [--trace <id>] [--include-discarded] [--include-ephemeral] [--json]
  ocean eval candidate show <candidate_id> [--json]
  ocean eval candidate promote <candidate_id> [--name <n>] [--actor human[:name]|agent:<id>] [--dry-run] [--json]

子命令:
  list                         列出候选（默认只列 status=proposed；可 --trace 过滤；--json 为数组）
  show                         查看单个候选（含 model / evidence / discardReason）
  promote                      读取 .ocean/candidates/<id>.json（必须 status=proposed），
                               生成资产内容并入 review 队列；不直接 approve

类型映射:
  knowledge → knowledges       resource → resources
  skill → skills               node → nodes
  rule / memory / undetermined → 拒绝（no_matching_asset_type；
                                rule 与 memory 需要等资产类型扩展落地）

S1 结构门禁（全部先于写入）:
  目标名合法（非空、不含 / \\ ..、不以 . 开头、≤100 字符）
  目标资产已存在 → asset_exists（绝不覆盖）
  frontmatter name/description 非空；正文非空
  正文 [[path]] / [[path|label]] 引用必须能解析到已存在资产，否则 broken_reference
  evidence.quote 必须仍能在对应 trace 的事件里找到，否则 evidence_gone

flag:
  --trace <trace_id>            list 按 trace 过滤
  --include-discarded           list 同时列出 status=discarded 的候选
  --include-ephemeral           list 同时列出 ephemeral=true 的瞬时观测（默认隐藏）
  --name <name>                 promote 目标资产名；缺省按 claim 生成稳定 slug
  --actor human[:name]|agent:<id>  promote provenance actor（缺省 human）
  --dry-run                    promote 打印将写入的路径、frontmatter 与门禁结果；不写任何文件
  --json                       JSON 格式输出
  --root <path>                覆盖项目根目录

退出码（promote）:
  0 成功（含 dry-run）；1 门禁拒绝（reason 见输出）；2 用法错误 / 候选状态不是 proposed。`)
        break
      }
      if (subcommand === 'compare') {
        out(`ocean eval compare — 比较两个抽取批次的成本与产出量（只读）

用法:
  ocean eval compare <batch_a> <batch_b> [--json]

输出:
  1) 可比性判定：同 trace / 同模型同提示词 / 同配置同规模（是/否 + 说明）
     同 trace 不同 → 标「跨 trace，仅供参考」
     模型或提示词不同 → 标「换了模型/提示词，不可归因」
     同配置同规模同时核对 configHash 与 anchors.attempted；--limit 不进 configHash
  2) 指标对比：calls / tokens / 每候选成本 / 单次输入 / 产出率 /
     丢弃数（按 reason 分组）/ durationMs / 输入放大，含 A、B、差值、变化率
  3) 固定提示：只反映成本与产出量，不含质量判断

说明:
  只读已有 .ocean/eval/batches/<batch_id>.json；不新增采集、不调用模型。
  A 与 B 相同（自比）仍允许，会提示所有差值应为 0。
  批次不存在或无法解析时明确报错并给出 batch_id。

flag:
  --json                       JSON 输出（含可比性、指标、差值与变化率，便于桌面端复用）
  --root <path>                覆盖项目根目录`)
        break
      }
      if (subcommand === 'strength') {
        out(evalStrengthHelp())
        break
      }
      out(`ocean eval — 评估数据：会话 trace 采集、打锚、事实抽取、候选、批次与评测定义

用法:
  ocean eval trace <ingest|scan|list|show|anchor|anchors|extract> ...
  ocean eval candidate <list|show|promote> ...
  ocean eval create <name> --from-trace <id> [--from-trace <id>]... [--window N] [--limit N] [--model <p/m>] [--json]
  ocean eval list [--json]
  ocean eval show <name> [--json]
  ocean eval search <keyword> [--json]
  ocean eval run <name> [--dry-run] [--limit N] [--json]
  ocean eval batches [--trace <id>] [--limit N] [--json]
  ocean eval batch <batch_id> [--json]
  ocean eval compare <batch_a> <batch_b> [--json]
  ocean eval strength <record|list|show> ...

trace — 会话采集、打锚与事实抽取:
  ocean eval trace ingest <file|-> [--harness codex|pi|auto] [--json]
  ocean eval trace scan --dir <path> [--harness codex|pi|auto] [--since YYYY-MM-DD] [--json]
  ocean eval trace list [--json]
  ocean eval trace show <trace_id> [--limit N] [--json]
  ocean eval trace anchor <trace_id> [--force] [--json]
  ocean eval trace anchor --all [--since YYYY-MM-DD] [--force] [--json]
  ocean eval trace anchors [trace_id] [--json]
  ocean eval trace extract <trace_id> [--anchor <id>] [--limit N] [--model <provider>/<model>|--model <model>] [--dry-run] [--json]

candidate — 候选查看与物化:
  ocean eval candidate list [--trace <id>] [--include-discarded] [--include-ephemeral] [--json]
  ocean eval candidate show <candidate_id> [--json]
  ocean eval candidate promote <candidate_id> [--name <n>] [--actor human[:name]|agent:<id>] [--dry-run] [--json]

tasks — 评测定义（<root>/.ocean/eval/tasks/<name>.md，frontmatter + 人读正文）:
  ocean eval create <name> --from-trace <id> [--from-trace <id>]... [--window N] [--limit N] [--model <p/m>] [--json]
  ocean eval list [--json]                  name / traces 数 / updatedAt，按 updatedAt 倒序
  ocean eval show <name> [--json]          原样打印 frontmatter + 正文
  ocean eval search <keyword> [--json]     name 与正文子串匹配（大小写不敏感）
  ocean eval run <name> [--dry-run] [--limit N] [--json]
              逐 trace 复用 extract 逻辑产批次（batch 带 eval / taskHash）；
              缺 trace 记 skipped 继续，全部失败 exit 1；--dry-run 不调用模型
  model 优先级：任务 model > setting/extract.json > llm-config defaultModel

batches / batch — 抽取批次账本:
  ocean eval batches [--trace <id>] [--limit N] [--json]
  ocean eval batch <batch_id> [--json]

compare — 批次成本与产出对比（只读）:
  ocean eval compare <batch_a> <batch_b> [--json]

strength — 资产后验评估（后验强度账本，append-only）:
  ocean eval strength record <kind>/<name> --event <create|agree|edit|disagree> [--id <id>] [--commit <sha>] [--actor human|agent:<id>] [--note <text>] [--json]
  ocean eval strength list [--json]
  ocean eval strength show <kind>/<name> [--json]
  账本 .ocean/eval/strength.jsonl，配置 .ocean/setting/eval.json（缺省内置默认值）；
  create +2 / agree +1 / edit +1 / disagree -1，活跃条目满 maxEntries 时 agree/disagree 记 listFullPenalty（默认 -3）；
  score <= retireThreshold（默认 0）只给 retired 退役建议，不改任何资产文件。

说明:
  ingest 写入 .ocean/traces/<trace_id>/；extract 写 .ocean/candidates/<id>.json 与
  .ocean/eval/batches/<batch_id>.json（append-only，同 id 不覆盖）。
  batches 按 finishedAt 倒序；坏文件跳过不影响其它批次。
  compare 只读批次文件，不新增采集、不调用模型；成本对比不包含质量判断。

运行 'ocean eval trace --help'、'ocean eval candidate --help'、'ocean eval compare --help' 或 'ocean eval strength --help' 查看分组用法。`)
      break
    default:
      out(`未知命名空间: ${namespace}

可用命名空间: workflow | node | knowledge | resource | agent | skill | review | diff | task | reference | eval | setting
运行 'ocean --help' 查看详细用法。`)
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv)

  // version 优先（eager，无需子命令）
  if (args.version) {
    args.flags.json ? printJson({ version: getVersion() }) : printVersion()
    return
  }

  // help 检查（ocean --help, ocean -h, ocean help [namespace], ocean <ns> --help）
  if (args.help) {
    printHelp(args.namespace, args.subcommand, !!args.flags.json)
    if (getHelpJsonCapture() !== null) {
      printJson({ namespace: args.namespace || null, subcommand: args.subcommand || null, help: (getHelpJsonCapture() as string[]).join('\n') })
      setHelpJsonCapture(null)
    }
    return
  }

  // 无 namespace → 打印全局帮助（stdout, exit 0）
  if (!args.namespace) {
    printHelp()
    return
  }

  try {
    const root = resolveRoot(args.root)

    switch (args.namespace) {
      // === workflow execution + design ===
      case 'workflow':
        await handleWorkflow(root, args)
        break

      // === asset management ===
      case 'node':
        handleNode(root, args)
        break
      case 'knowledge':
        handleKnowledge(root, args)
        break
      case 'resource':
        handleResource(root, args)
        break
      case 'agent':
        handleAgent(root, args)
        break
      case 'skill':
        handleSkill(root, args)
        break
      case 'review':
        if (!args.subcommand) {
          printHelp('review')
          break
        }
        handleReview(root, args)
        break
      case 'diff':
        if (!args.subcommand) {
          printHelp('diff')
          break
        }
        handleAssetDiff(root, args)
        break
      case 'task':
        if (!args.subcommand) {
          printHelp('task')
          break
        }
        await handleTask(root, args)
        break
      case 'codebases':
        if (!args.subcommand) {
          printHelp('codebases')
          break
        }
        await handleCodebases(root, args)
        break

      case 'reference':
        if (!args.subcommand) {
          printHelp('reference')
          break
        }
        handleReference(root, args)
        break

      case 'eval':
        if (!args.subcommand) {
          printHelp('eval')
          break
        }
        await handleEval(root, args)
        break

      // === setting ===
      case 'setting':
        if (!args.subcommand) {
          printHelp('setting')
          break
        }
        handleSetting(root, args)
        break

      default:
        throw new UsageError(`未知的命令: ${args.namespace}\n运行 'ocean --help' 查看可用命令。`)
    }
  } catch (e: any) {
    if (args.flags.json) {
      process.stderr.write(JSON.stringify({ error: e.message }) + '\n')
      process.exit(e instanceof UsageError ? 2 : 1)
    }
    err(e)
  }
}

// ---------------------------------------------------------------------------
// workflow: execution commands + design commands
// ---------------------------------------------------------------------------

async function handleWorkflow(root: string, args: ReturnType<typeof parseArgs>): Promise<void> {
  const cmd = args.subcommand

  switch (cmd) {
    // --- execution commands (ported from workflow.ts) ---
    case 'list': {
      // 草稿也是一条真实存在的工作流（create 后尚未 save）：线上列表 + 草稿的并集
      const live = listWorkflows(root).split('\n').filter(Boolean)
      const drafts = new Set(listDraftNames(root))
      const names = [...new Set([...live, ...drafts])].sort()
      // 旧单文件工作流不在列表里（只认文件夹结构），必须显式提示，否则用户以为资产丢了（P2-24）
      const legacy = wfGraph.legacyWorkflowNames(root)
      const legacyHint = legacy.length > 0
        ? `检测到 ${legacy.length} 个旧单文件工作流（.ocean/workflows/*.md）: ${legacy.join(', ')}；运行 ocean workflow migrate-legacy 迁移`
        : ''
      // id 是工作流的稳定标识（来自 WORKFLOW.md frontmatter，旧文件退化为名字；仅草稿用草稿 id）
      if (args.flags.json) {
        // JSON 输出保持数组结构（脚本依赖），提示走 stderr
        if (legacyHint) process.stderr.write(`提示: ${legacyHint}\n`)
        printJson(names.map((name) => ({ name, draft: drafts.has(name), id: wfGraph.workflowId(root, name) })))
      } else {
        printList(names.map((name) => (drafts.has(name) ? `${name} *` : name)), '工作流')
        if (legacyHint) rawOut(`\n提示: ${legacyHint}`)
      }
      break
    }

    case 'instance': {
      if (args.positional[0] === 'list') {
        const wf = typeof args.flags.workflow === 'string' ? args.flags.workflow : undefined
        const kwFlag = typeof args.flags.keyword === 'string' ? args.flags.keyword : undefined
        const kwExtra = args.positional.slice(1).join(',')
        const kw = [kwFlag, kwExtra].filter(Boolean).join(',') || undefined
        if (args.flags.json) printJson(markdownTableToJson(listInstances(root, wf, kw)))
        else printMarkdownTable(listInstances(root, wf, kw))
      } else {
        const workflowName = args.positional[0]
        if (!workflowName) {
          throw new UsageError('创建实例时需要指定工作流名称: ocean workflow instance <name>')
        }
        if (args.flags.instance !== undefined) {
          throw new UsageError('创建实例时不支持 --instance 参数，实例 ID 由内部自动生成')
        }
        const id = genId()
        const limits: Limits = {
          max_steps: getLimit(args.flags, 'max-steps', 100),
          max_loop: getLimit(args.flags, 'max-loop', 10),
          max_retry: getLimit(args.flags, 'max-retry', 2),
        }
        const input = args.flags.input
        if (!input || typeof input !== 'string' || input.trim().length === 0) {
          throw new UsageError('创建实例时 --input <string> 为必填参数，不可为空')
        }
        create(root, workflowName, id, input, limits)
        args.flags.json ? printJson({ action: 'created', instanceId: id }) : printAction('created', { instanceId: id })
      }
      break
    }

    case 'next': {
      const id = args.flags.instance as string
      const json = args.flags.json === true
      const wf = instanceWorkflow(root, id)
      printMarkdownTable(await next(root, wf, id, json))
      break
    }

    case 'complete': {
      const id = args.flags.instance as string
      const wf = instanceWorkflow(root, id)
      const output = typeof args.flags.output === 'string' ? args.flags.output : undefined
      const outputFile = typeof args.flags['output-file'] === 'string' ? args.flags['output-file'] : undefined
      const content = readOutput(output, outputFile)
      const message = await complete(root, wf, id, content)
      args.flags.json ? printJson({ message }) : printMarkdownTable(message)
      break
    }

    case 'fail': {
      const id = args.flags.instance as string
      const reason = args.flags.reason as string
      const wf = instanceWorkflow(root, id)
      args.flags.json ? printJson({ message: fail(root, wf, id, reason), reason }) : printMarkdownTable(fail(root, wf, id, reason))
      break
    }

    case 'choose': {
      const id = args.flags.instance as string
      const branch = args.flags.branch as string
      const reason = args.flags.reason
      if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
        throw new UsageError('决策分支选择时 --reason <string> 为必填参数，不可为空')
      }
      const wf = instanceWorkflow(root, id)
      args.flags.json ? printJson({ message: choose(root, wf, id, branch, reason), branch }) : printMarkdownTable(choose(root, wf, id, branch, reason))
      break
    }

    case 'status': {
      const id = args.flags.instance as string
      const json = args.flags.json === true
      const wf = instanceWorkflow(root, id)
      logTraceCommand(root, wf, id, 'status')
      printMarkdownTable(status(root, wf, id, json))
      break
    }

    case 'artifact': {
      const id = args.flags.instance as string
      const json = args.flags.json === true
      const wf = instanceWorkflow(root, id)
      const sub = args.positional[0] || ''
      switch (sub) {
        case 'list':
          logTraceCommand(root, wf, id, 'artifact list')
          printMarkdownTable(list(root, wf, id, json))
          break
        case 'view': {
          logTraceCommand(root, wf, id, 'artifact view')
          const node = typeof args.flags.node === 'string' ? args.flags.node : undefined
          const invoke = typeof args.flags.invoke === 'string' ? args.flags.invoke : undefined
          const version = typeof args.flags['artifact-version'] === 'string' ? args.flags['artifact-version'] as string : undefined
          printMarkdownTable(view(root, wf, id, node, invoke, json, version))
          break
        }
        case 'search': {
          logTraceCommand(root, wf, id, 'artifact search')
          const keyword = args.flags.keyword as string
          printMarkdownTable(search(root, wf, id, keyword, json))
          break
        }
        case 'timeline':
          logTraceCommand(root, wf, id, 'artifact timeline')
          printMarkdownTable(timeline(root, wf, id, json))
          break
        case 'diff': {
          logTraceCommand(root, wf, id, 'artifact diff')
          const node = args.flags.node as string
          const context = typeof args.flags.context === 'string' ? parseInt(args.flags.context as string, 10) : 3
          const full = args.flags.full === true
          const invoke = typeof args.flags.invoke === 'string' ? args.flags.invoke : undefined
          const versionFrom = typeof args.flags['version-from'] === 'string' ? args.flags['version-from'] as string : undefined
          const versionTo = typeof args.flags['version-to'] === 'string' ? args.flags['version-to'] as string : undefined
          printMarkdownTable(diff(root, wf, id, node, json, context, full, invoke, versionFrom, versionTo))
          break
        }
        case 'update': {
          logTraceCommand(root, wf, id, 'artifact update')
          const node = args.flags.node as string
          const invoke = args.flags.invoke as string
          const output = typeof args.flags.output === 'string' ? args.flags.output : undefined
          const outputFile = typeof args.flags['output-file'] === 'string' ? args.flags['output-file'] : undefined
          const content = readOutput(output, outputFile)
          args.flags.json ? printJson({ message: update(root, wf, id, node, invoke, content) }) : printMarkdownTable(update(root, wf, id, node, invoke, content))
          break
        }
        default:
          throw new Error(`未知的 artifact 子命令: ${sub}`)
      }
      break
    }

    case 'context': {
      const id = args.flags.instance as string
      const wf = instanceWorkflow(root, id)
      const sub = args.positional[0] || ''
      switch (sub) {
        case 'set': {
          logTraceCommand(root, wf, id, 'context set')
          const topic = args.flags.topic as string
          const content = args.flags.content as string
          args.flags.json ? (contextSet(root, wf, id, topic, content), printJson({ action: 'set', topic })) : printMarkdownTable(contextSet(root, wf, id, topic, content))
          break
        }
        case 'get': {
          logTraceCommand(root, wf, id, 'context get')
          const json = args.flags.json === true
          args.flags.json ? printJson({ context: contextGet(root, wf, id, false), instance: id }) : printMarkdownTable(contextGet(root, wf, id, json))
          break
        }
        default:
          throw new Error(`未知的 context 子命令: ${sub}`)
      }
      break
    }

    // --- design commands（草稿 → save 两段式） ---
    case 'create': {
      const name = args.positional[0]
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      const res = wfGraph.create(root, name, { description })
      if (args.flags.json) printJson({ action: 'created', name: res.name, draft: res.draftPath, nodes: res.nodes, edges: res.edges })
      else printAction('created', { name: res.name, draft: res.draftPath })
      break
    }

    case 'add-node': {
      const name = args.positional[0]
      const type = args.flags.type as string
      const label = args.flags.label as string
      const nodeRefPath = typeof args.flags['node-ref'] === 'string' ? args.flags['node-ref'] : undefined
      const content = (type === 'process' || type === 'local') ? readContent(args.flags) : undefined
      const condition = typeof args.flags.condition === 'string' ? args.flags.condition : undefined
      if (type === 'decision' && !condition?.trim()) {
        throw new Error('decision 节点必须提供判断内容（--condition 参数）')
      }
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      const id = wfGraph.addNode(root, name, type, label, { nodeRefPath, content, condition, description })
      args.flags.json ? printJson({ action: 'added', nodeId: id }) : printAction('added', { nodeId: id })
      break
    }

    case 'connect': {
      const name = args.positional[0]
      const from = args.flags.from as string
      const to = args.flags.to as string
      const branch = typeof args.flags.branch === 'string' ? args.flags.branch : undefined
      const edgeId = wfGraph.connect(root, name, from, to, branch)
      args.flags.json ? printJson({ action: 'connected', edgeId }) : printAction('connected', { edgeId })
      break
    }

    case 'add-branch': {
      const name = args.positional[0]
      const nodeId = args.flags.node as string
      const branchName = args.flags.name as string
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      const branchId = wfGraph.addBranch(root, name, nodeId, branchName, description)
      args.flags.json ? printJson({ action: 'added', branchId }) : printAction('added', { branchId })
      break
    }

    case 'remove-node': {
      const name = args.positional[0]
      const nodeId = args.flags.node as string
      wfGraph.removeNode(root, name, nodeId)
      args.flags.json ? printJson({ action: 'removed', nodeId }) : printAction('removed', { nodeId })
      break
    }

    case 'disconnect': {
      const name = args.positional[0]
      const from = args.flags.from as string
      const to = args.flags.to as string
      const branch = typeof args.flags.branch === 'string' ? args.flags.branch : undefined
      wfGraph.disconnect(root, name, from, to, branch)
      args.flags.json ? printJson({ action: 'disconnected', from, to }) : printAction('disconnected', { from, to })
      break
    }

    case 'list-nodes': {
      const name = args.positional[0]
      if (args.flags.json) printJson(markdownTableToJson(wfGraph.listNodes(root, name)))
      else printMarkdownTable(wfGraph.listNodes(root, name))
      break
    }

    case 'list-edges': {
      const name = args.positional[0]
      if (args.flags.json) printJson(markdownTableToJson(wfGraph.listEdges(root, name)))
      else printMarkdownTable(wfGraph.listEdges(root, name))
      break
    }

    case 'read': {
      const name = args.positional[0]
      args.flags.json ? printJson({ content: stripFrontmatter(wfGraph.readWorkflowMd(root, name)) }) : out(stripFrontmatter(wfGraph.readWorkflowMd(root, name)))
      break
    }

    case 'read-flow': {
      const name = args.positional[0]
      args.flags.json ? rawOut(wfGraph.readFlow(root, name)) : out(wfGraph.readFlow(root, name))
      break
    }

    case 'generate': {
      const name = args.positional[0]
      const res = wfGraph.generate(root, name)
      if (args.flags.json) printJson({ action: 'generated', name: res.name, draft: res.draftPath, nodes: res.nodes, edges: res.edges })
      else printAction('generated', { name: res.name, draft: res.draftPath })
      break
    }

    case 'save': {
      const name = args.positional[0]
      if (!name) throw new UsageError('save 需要指定工作流名称：ocean workflow save <name>')
      let relationOverrides: ReturnType<typeof validateReferenceArgs>
      if (args.flagsMulti.reference !== undefined) {
        // 与 save 相同口径的只读预览；没有草稿时交给 save 抛原有错误。
        const preview = wfGraph.referencePreview(root, name)
        if (preview) {
          relationOverrides = validateReferenceArgs({ root, kind: 'workflows', name, content: preview.content, flowJson: preview.flowJson, flagsMulti: args.flagsMulti })
        }
      }
      printWriteResult(args.flags.json === true, 'workflows', name, wfGraph.save(root, name, { relationOverrides }), 'saved')
      break
    }

    case 'import': {
      const name = args.positional[0]
      if (!name) throw new UsageError('import 需要指定工作流名称：ocean workflow import <name> --graph-file <path>')
      const graphFile = args.flags['graph-file']
      if (typeof graphFile !== 'string') throw new UsageError('import 需要 --graph-file <path>（整张图的 JSON：{ nodes, edges }）')
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      printWriteResult(args.flags.json === true, 'workflows', name, wfGraph.importWorkflow(root, name, graphFile, { description }), 'imported')
      break
    }

    case 'discard': {
      const name = args.positional[0]
      if (!name) throw new UsageError('discard 需要指定工作流名称：ocean workflow discard <name>')
      wfGraph.discard(root, name)
      args.flags.json ? printJson({ action: 'discarded', name }) : printAction('discarded', { name })
      break
    }

    case 'draft': {
      const name = args.positional[0]
      if (!name) throw new UsageError('draft 需要指定工作流名称：ocean workflow draft <name>')
      const status = wfGraph.draftStatus(root, name)
      if (args.flags.json) {
        printJson(status)
        break
      }
      printDataTable(['项', '值'], [
        ['工作流', status.name],
        ['草稿', status.hasDraft ? '是' : '否'],
        ['节点数', status.hasDraft ? String(status.nodes) : '-'],
        ['边数', status.hasDraft ? String(status.edges) : '-'],
        ['baseCommit', status.baseCommit || '-'],
        ['基线已前移', status.hasDraft ? (status.stale ? '是（草稿基于较早的通过版本）' : '否') : '-'],
        ['更新时间', status.updatedAt || '-'],
        ['草稿文件', status.draftPath],
      ])
      break
    }
    case 'migrate-legacy': {
      // 结构性写盘：托管态下没有直写入口（先退出托管或迁移完再 init）
      assertStructuralWritable(root, '迁移旧单文件工作流')
      const res = wfGraph.migrateLegacyWorkflows(root)
      if (args.flags.json) {
        printJson(res)
      } else {
        if (res.migrated.length === 0 && res.failed.length === 0) rawOut('没有需要迁移的旧单文件工作流')
        if (res.migrated.length > 0) {
          printDataTable(['已迁移', 'flow.json'], res.migrated.map((m) => [m.name, m.flowJsonPath]))
        }
        if (res.failed.length > 0) {
          printDataTable(['未迁移', '原因'], res.failed.map((f) => [f.name, f.reason]))
        }
      }
      // 部分失败也算失败退出（成功项已完成，失败项原文件保留，可修复后重跑）
      if (res.failed.length > 0) {
        throw new Error(`有 ${res.failed.length} 个旧工作流未迁移（其余已完成），请按上表修复后重跑`)
      }
      break
    }

    case 'doctor': {
      const name = args.positional[0]
      // 不传工作流名时 doctor 内部会在 path.join 处抛裸 TypeError（"The \"path\" argument
      // must be of type string"），用户看不到该传什么。提前转成用法错误。
      if (!name) throw new UsageError('workflow doctor 需要指定工作流名称：ocean workflow doctor <工作流名>（可用 ocean workflow list 查看）')
      const json = args.flags.json === true
      printMarkdownTable(wfGraph.doctor(root, name, json))
      break
    }

    case 'delete': {
      const name = args.positional[0]
      assertDeletable(root)
      wfGraph.del(root, name)
      args.flags.json ? printJson({ action: 'deleted', name }) : printAction('deleted', { name })
      break
    }

    case 'rename': {
      const oldName = args.positional[0]
      const newName = args.positional[1]
      assertRenamable(root)
      wfGraph.rename(root, oldName, newName)
      args.flags.json ? printJson({ action: 'renamed', from: oldName, to: newName }) : printAction('renamed', { from: oldName, to: newName })
      break
    }

    // --- local node ---
    case 'local-node': {
      const sub = args.positional[0] || ''
      const wfName = args.positional[1] || ''
      switch (sub) {
        case 'list':
          if (args.flags.json) printJson(wfGraph.listLocalNodes(root, wfName))
          else printList(wfGraph.listLocalNodes(root, wfName), '局部节点')
          break
        case 'read': {
          const nodeName = args.positional[2] || ''
          args.flags.json ? printJson({ content: stripFrontmatter(wfGraph.readLocalNode(root, wfName, nodeName)) }) : out(stripFrontmatter(wfGraph.readLocalNode(root, wfName, nodeName)))
          break
        }
        case 'create': {
          const nodeName = args.positional[2] || ''
          const content = readContent(args.flags)
          wfGraph.createLocalNode(root, wfName, nodeName, content)
          args.flags.json ? printJson({ action: 'created', name: nodeName }) : printAction('created', { name: nodeName })
          break
        }
        case 'update': {
          const nodeName = args.positional[2] || ''
          const content = readUpdateContent(args.flags, 'ocean workflow local-node update')
          if (content === null) throw new UsageError('local-node update 需要正文：--content "..." 或 --content-file <path>')
          wfGraph.updateLocalNode(root, wfName, nodeName, content)
          args.flags.json ? printJson({ action: 'updated', name: nodeName }) : printAction('updated', { name: nodeName })
          break
        }
        case 'delete': {
          const nodeName = args.positional[2] || ''
          wfGraph.delLocalNode(root, wfName, nodeName)
          args.flags.json ? printJson({ action: 'deleted', name: nodeName }) : printAction('deleted', { name: nodeName })
          break
        }
        default:
          throw new Error(`未知的 local-node 子命令: ${sub}`)
      }
      break
    }

    default:
      if (!cmd) {
        printHelp('workflow')
        return
      }
      throw new UsageError(`未知的 workflow 子命令: ${cmd}\n运行 'ocean workflow --help' 查看详细用法。`)
  }
}

// ---------------------------------------------------------------------------
// node CRUD
// ---------------------------------------------------------------------------

function handleNode(root: string, args: ReturnType<typeof parseArgs>): void {
  const cmd = args.subcommand
  switch (cmd) {
    case 'list':
      if (args.flags.json) printJson(nodeCrud.list(root))
      else printList(nodeCrud.list(root), '节点')
      break
    case 'read': {
      const name = args.positional[0]
      args.flags.json ? printJson({ content: stripFrontmatter(nodeCrud.read(root, name)) }) : out(stripFrontmatter(nodeCrud.read(root, name)))
      break
    }
    case 'create': {
      const name = args.positional[0]
      const content = readContent(args.flags)
      const relationOverrides = validateReferenceArgs({ root, kind: 'nodes', name, content, flagsMulti: args.flagsMulti })
      const type = typeof args.flags.type === 'string' ? args.flags.type : undefined
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      const res = nodeCrud.create(root, name, content, { type, description, relationOverrides })
      printWriteResult(args.flags.json === true, 'nodes', name, res, 'created')
      break
    }
    case 'update': {
      const name = args.positional[0]
      const content = readUpdateContent(args.flags, 'ocean node update')
      const relationOverrides = validateReferenceArgs({ root, kind: 'nodes', name, content, readContent: () => nodeCrud.read(root, name), flagsMulti: args.flagsMulti })
      const type = typeof args.flags.type === 'string' ? args.flags.type : undefined
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      const res = nodeCrud.update(root, name, content, { type, description, relationOverrides })
      printWriteResult(args.flags.json === true, 'nodes', name, res, 'updated')
      break
    }
    case 'delete': {
      const name = args.positional[0]
      assertDeletable(root)
      nodeCrud.del(root, name)
      args.flags.json ? printJson({ action: 'deleted', name }) : printAction('deleted', { name })
      break
    }
    default:
      if (!cmd) {
        printHelp('node')
        return
      }
      throw new UsageError(`未知的 node 子命令: ${cmd}\n运行 'ocean node --help' 查看详细用法。`)
  }
}

// ---------------------------------------------------------------------------
// knowledge CRUD
// ---------------------------------------------------------------------------

function domainBasename(p: string): string {
  const parts = p.split('/')
  return parts[parts.length - 1]
}

// 树形展示 domain 层级（不含知识卡片），返回名称列各行（带层级前缀）
// 根行（knowledges）顶格，顶层 domain 起用树形符号
function domainTreeLines(nodes: DomainNode[]): string[] {
  const lines: string[] = ['knowledges']
  const root: DomainNode = { domain: '', knowledges: [], subdomains: nodes }
  domainBranchLines(root, '', lines)
  return lines
}

function domainBranchLines(node: DomainNode, prefix: string, lines: string[]): void {
  const children = node.subdomains
  children.forEach((child, i) => {
    const isLast = i === children.length - 1
    const branch = isLast ? '└── ' : '├── '
    lines.push(`${prefix}${branch}${domainBasename(child.domain)}`)
    domainBranchLines(child, prefix + (isLast ? '    ' : '│   '), lines)
  })
}

// 收集树中全部 domain 完整路径（深度优先）
function collectDomainPaths(nodes: DomainNode[], paths: string[] = []): string[] {
  for (const node of nodes) {
    paths.push(node.domain)
    collectDomainPaths(node.subdomains, paths)
  }
  return paths
}

function handleKnowledge(root: string, args: ReturnType<typeof parseArgs>): void {
  const cmd = args.subcommand
  switch (cmd) {
    case 'list':
      if (args.flags.json) printJson(knowledgeCrud.list(root))
      else printList(knowledgeCrud.list(root), '知识')
      break
    case 'read': {
      const relPath = args.positional[0]
      args.flags.json ? printJson({ content: stripFrontmatter(knowledgeCrud.read(root, relPath)) }) : out(stripFrontmatter(knowledgeCrud.read(root, relPath)))
      break
    }
    case 'create': {
      const relPath = args.positional[0]
      if (args.flags.content === true) {
        throw new UsageError('创建知识的 --content 值缺失或以 -- 开头无法解析。若正文以 --- 开头（YAML frontmatter），请剥掉 frontmatter 后传入纯正文；长内容可 --content "$(cat 文件)"')
      }
      const content = typeof args.flags.content === 'string' ? args.flags.content : undefined
      if (content === undefined || content.trim() === '') {
        throw new UsageError('创建知识必须通过 --content 传入正文（长内容可 --content "$(cat file.md)"），不支持 --content-file / stdin')
      }
      if (content.trimStart().startsWith('---')) {
        throw new UsageError('知识正文开头不能包含 YAML frontmatter（检测到以 --- 开头）。请传入纯正文，name/summary/tags 由系统自动生成')
      }
      const summary = typeof args.flags.summary === 'string' ? args.flags.summary : undefined
      if (!summary || summary.trim() === '') {
        throw new UsageError('创建知识时 --summary <text> 为必填参数，不可为空')
      }
      const tagsStr = typeof args.flags.tags === 'string' ? args.flags.tags : undefined
      if (tagsStr === undefined || tagsStr.trim() === '') {
        throw new UsageError('创建知识时 --tags <tag1,tag2> 为必填参数，不可为空')
      }
      const tags = tagsStr.split(',').map(t => t.trim())
      const relationOverrides = validateReferenceArgs({ root, kind: 'knowledges', name: relPath, content, flagsMulti: args.flagsMulti })
      const res = knowledgeCrud.create(root, relPath, content, { summary, tags, relationOverrides })
      printWriteResult(args.flags.json === true, 'knowledges', relPath, res, 'created', 'path')
      break
    }
    case 'update': {
      const relPath = args.positional[0]
      if (args.flags.content === true) {
        throw new UsageError('更新知识的 --content 值缺失或以 -- 开头无法解析。若正文以 --- 开头（YAML frontmatter），请剥掉 frontmatter 后传入纯正文；长内容可 --content "$(cat 文件)"')
      }
      if (args.flags['content-file'] !== undefined) {
        throw new UsageError('更新知识不支持 --content-file，正文仅能通过 --content 传入（长内容可 --content "$(cat 文件)"）')
      }
      const contentFlag = typeof args.flags.content === 'string' ? args.flags.content : undefined
      const content = contentFlag !== undefined && contentFlag.trim() !== '' ? contentFlag : undefined
      if (content !== undefined && content.trimStart().startsWith('---')) {
        throw new UsageError('知识正文开头不能包含 YAML frontmatter（检测到以 --- 开头）。请传入纯正文，name/summary/tags 由系统自动生成')
      }
      const summaryFlag = typeof args.flags.summary === 'string' ? args.flags.summary : undefined
      const summary = summaryFlag !== undefined && summaryFlag.trim() !== '' ? summaryFlag : undefined
      const tagsFlag = typeof args.flags.tags === 'string' ? args.flags.tags : undefined
      const tags = tagsFlag !== undefined && tagsFlag.trim() !== '' ? tagsFlag.split(',').map(t => t.trim()) : undefined
      if (content === undefined && summary === undefined && tags === undefined) {
        throw new UsageError('更新知识至少需要提供 --content / --summary / --tags 中的一项有效参数（不可全为空，stdin 输入会被忽略）')
      }
      let body: string
      if (content !== undefined) {
        body = content
      } else {
        try {
          body = stripFrontmatter(knowledgeCrud.read(root, relPath))
        } catch (e: any) {
          if (e && e.code === 'ENOENT') throw new UsageError(`知识不存在: ${relPath}`)
          throw e
        }
      }
      const relationOverrides = validateReferenceArgs({ root, kind: 'knowledges', name: relPath, content: body, flagsMulti: args.flagsMulti })
      const res = knowledgeCrud.update(root, relPath, body, { summary, tags, relationOverrides })
      printWriteResult(args.flags.json === true, 'knowledges', relPath, res, 'updated', 'path')
      break
    }
    case 'delete': {
      const relPath = args.positional[0]
      assertDeletable(root)
      knowledgeCrud.del(root, relPath)
      args.flags.json ? printJson({ action: 'deleted', path: relPath }) : printAction('deleted', { path: relPath })
      break
    }
    case 'domain': {
      const sub = args.positional[0] || ''
      switch (sub) {
        case 'list': {
          const name = args.positional[1]
          if (name === undefined) {
            const tree = knowledgeCrud.listDomainTree(root)
            if (args.flags.json) printJson(collectDomainPaths(tree))
            else if (tree.length === 0) rawOut('（无 domain）')
            else printDomainBox(domainTreeLines(tree))
          } else {
            const node = knowledgeCrud.listDomainSubtree(root, name)
            if (args.flags.json) printJson(node.subdomains.map(s => s.domain))
            else {
              const subNames = node.subdomains.map(s => domainBasename(s.domain))
              if (subNames.length === 0) rawOut(`domain ${name} 下暂无子领域`)
              else printList(subNames, '子领域')
            }
          }
          break
        }
        case 'create': {
          const name = args.positional[1]
          if (!name) throw new UsageError('用法: ocean knowledge domain create <name>')
          assertDomainWritable(root)
          knowledgeCrud.createDomain(root, name)
          args.flags.json ? printJson({ action: 'created', domain: name }) : printAction('created', { domain: name })
          break
        }
        case 'search': {
          const keyword = args.positional[1]
          if (!keyword) throw new UsageError('用法: ocean knowledge domain search <keyword>')
          const results = knowledgeCrud.searchDomains(root, keyword)
          if (args.flags.json) printJson(results)
          else if (results.length === 0) rawOut('未找到匹配的 domain')
          else printDataTable(['domain', '知识数'], results.map(r => [r.domain, String(r.count)]))
          break
        }
        case 'update': {
          const oldName = args.positional[1]
          const newName = args.positional[2]
          if (!oldName || !newName) throw new UsageError('用法: ocean knowledge domain update <old> <new>')
          assertDomainWritable(root)
          knowledgeCrud.updateDomain(root, oldName, newName)
          args.flags.json ? printJson({ action: 'updated', from: oldName, to: newName }) : printAction('updated', { from: oldName, to: newName })
          break
        }
        default:
          throw new UsageError(`未知的 domain 子命令: ${sub}\n用法: ocean knowledge domain list/create/search/update`)
      }
      break
    }
    case 'search': {
      const keyword = args.positional[0]
      if (!keyword) throw new UsageError('用法: ocean knowledge search <keyword> [--top N] [--context N]')
      const top = getLimit(args.flags, 'top', 5)
      const context = getLimit(args.flags, 'context', 2)
      const results = knowledgeCrud.search(root, keyword, { top, context })
      if (args.flags.json) {
        printJson(results)
      } else if (results.length === 0) {
        rawOut('未找到匹配的知识')
      } else {
        const lines: string[] = []
        for (const r of results) {
          const meta = Object.entries(r.metadata)
            .filter(([k]) => k !== 'name' && k !== 'summary')
            .map(([k, v]) => `${k}: ${v}`)
            .join('  |  ')
          lines.push(`# ${r.name}  (${r.path})`)
          if (meta) lines.push(meta)
          if (r.summary) lines.push(`summary: ${r.summary}`)
          for (const m of r.matches) {
            for (const b of m.before) lines.push(`    ${b}`)
            lines.push(`  > (L${m.line}) ${m.text}`)
            for (const a of m.after) lines.push(`    ${a}`)
            lines.push('')
          }
          lines.push('')
        }
        rawOut(wrapBlock(lines.join('\n')).join('\n'))
      }
      break
    }
    default:
      if (!cmd) {
        printHelp('knowledge')
        return
      }
      throw new UsageError(`未知的 knowledge 子命令: ${cmd}\n运行 'ocean knowledge --help' 查看详细用法。`)
  }
}

// ---------------------------------------------------------------------------
// resource CRUD
// ---------------------------------------------------------------------------

function handleResource(root: string, args: ReturnType<typeof parseArgs>): void {
  const cmd = args.subcommand
  switch (cmd) {
    case 'list':
      if (args.flags.json) printJson(resourceCrud.list(root))
      else printList(resourceCrud.list(root), '资源')
      break
    case 'read': {
      const name = args.positional[0]
      args.flags.json ? printJson({ content: stripFrontmatter(resourceCrud.read(root, name)) }) : out(stripFrontmatter(resourceCrud.read(root, name)))
      break
    }
    case 'create': {
      const name = args.positional[0]
      const content = readContent(args.flags)
      const relationOverrides = validateReferenceArgs({ root, kind: 'resources', name, content, flagsMulti: args.flagsMulti })
      const type = typeof args.flags.type === 'string' ? args.flags.type : undefined
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      const res = resourceCrud.create(root, name, content, { type, description, relationOverrides })
      printWriteResult(args.flags.json === true, 'resources', name, res, 'created')
      break
    }
    case 'update': {
      const name = args.positional[0]
      const content = readUpdateContent(args.flags, 'ocean resource update')
      const relationOverrides = validateReferenceArgs({ root, kind: 'resources', name, content, readContent: () => resourceCrud.read(root, name), flagsMulti: args.flagsMulti })
      const type = typeof args.flags.type === 'string' ? args.flags.type : undefined
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      const res = resourceCrud.update(root, name, content, { type, description, relationOverrides })
      printWriteResult(args.flags.json === true, 'resources', name, res, 'updated')
      break
    }
    case 'delete': {
      const name = args.positional[0]
      assertDeletable(root)
      resourceCrud.del(root, name)
      args.flags.json ? printJson({ action: 'deleted', name }) : printAction('deleted', { name })
      break
    }
    default:
      if (!cmd) {
        printHelp('resource')
        return
      }
      throw new UsageError(`未知的 resource 子命令: ${cmd}\n运行 'ocean resource --help' 查看详细用法。`)
  }
}

// ---------------------------------------------------------------------------
// agent CRUD
// ---------------------------------------------------------------------------

function handleAgent(root: string, args: ReturnType<typeof parseArgs>): void {
  const cmd = args.subcommand
  const side = agentCrud.currentSide(root)
  const assertCodexAgentFlags = () => {
    if (side !== 'codex') return
    const unsupported = [
      'color',
      'tools',
      'system-prompt-mode',
      'inherit-project-context',
      'inherit-skills',
    ].filter((key) => args.flags[key] !== undefined)
    if (unsupported.length > 0) {
      throw new Error(
        `codex 来源不支持 ${unsupported.map((key) => `--${key}`).join(', ')}；` +
          'codex agent 支持 --description、--model 与正文（正文对应 developer_instructions）',
      )
    }
  }
  switch (cmd) {
    case 'list':
      if (args.flags.json) printJson(agentCrud.list(root))
      else printList(agentCrud.list(root), '智能体')
      break
    case 'read': {
      const name = args.positional[0]
      // 与桌面端对齐：agent 是同一份 md 文件，但展示的字段随当前资产来源变化——
      // 公共部分只有 name/description/正文，其余是该侧专有字段（model/color/tools 等）。
      // 读哪一侧就只展示哪一侧，不把另一侧的字段泄露过来。
      const view = agentCrud.readComposed(root, name)
      const side = agentCrud.currentSide(root)
      const body = view.body.trim()

      if (args.flags.json) {
        // own 在前、结构字段在后：侧块里若出现 name/description/side/nested/content
        // 这类同名键，一律以文件结构为准，不能让它们静默篡改元信息。
        printJson({
          ...view.own,
          name: view.shared.name ?? null,
          description: view.shared.description ?? null,
          side,
          nested: view.nested,
          content: body,
        })
        break
      }

      const LABELS: Record<string, string> = {
        model: '模型',
        color: '颜色',
        tools: '工具',
        systemPromptMode: '系统提示模式',
        inheritProjectContext: '继承项目上下文',
        inheritSkills: '继承技能',
      }
      const ORDER = ['model', 'color', 'tools', 'systemPromptMode', 'inheritProjectContext', 'inheritSkills']
      const ownKeys = Object.keys(view.own)
      const known = ORDER.filter((k) => ownKeys.includes(k))
      const unknown = ownKeys.filter((k) => !ORDER.includes(k)).sort()

      const rows: string[][] = [
        ['名称', String(view.shared.name ?? '-')],
        ['描述', String(view.shared.description ?? '-')],
        ['资产来源', side],
      ]
      for (const k of [...known, ...unknown]) {
        const v = view.own[k]
        rows.push([LABELS[k] || k, v === undefined || v === null || v === '' ? '-' : String(v)])
      }

      printDataTable(['字段', '值'], rows)
      rawOut('')
      out(body || '（无正文内容）')
      break
    }
    case 'create': {
      assertCodexAgentFlags()
      const name = args.positional[0]
      const content = readContent(args.flags)
      const relationOverrides = validateReferenceArgs({ root, kind: 'agents', name, content, flagsMulti: args.flagsMulti })
      const res = agentCrud.create(root, name, content, {
        description: typeof args.flags.description === 'string' ? args.flags.description : undefined,
        model: typeof args.flags.model === 'string' ? args.flags.model : undefined,
        color: typeof args.flags.color === 'string' ? args.flags.color : undefined,
        tools: typeof args.flags.tools === 'string' ? args.flags.tools : undefined,
        systemPromptMode: typeof args.flags['system-prompt-mode'] === 'string' ? args.flags['system-prompt-mode'] : undefined,
        inheritProjectContext: args.flags['inherit-project-context'] === true,
        inheritSkills: args.flags['inherit-skills'] === true,
        relationOverrides,
      })
      printWriteResult(args.flags.json === true, 'agents', name, res, 'created')
      break
    }
    case 'update': {
      assertCodexAgentFlags()
      const name = args.positional[0]
      const content = readUpdateContent(args.flags, 'ocean agent update')
      const relationOverrides = validateReferenceArgs({ root, kind: 'agents', name, content, readContent: () => agentCrud.read(root, name), flagsMulti: args.flagsMulti })
      const res = agentCrud.update(root, name, content, {
        description: typeof args.flags.description === 'string' ? args.flags.description : undefined,
        model: typeof args.flags.model === 'string' ? args.flags.model : undefined,
        color: typeof args.flags.color === 'string' ? args.flags.color : undefined,
        tools: typeof args.flags.tools === 'string' ? args.flags.tools : undefined,
        systemPromptMode: typeof args.flags['system-prompt-mode'] === 'string' ? args.flags['system-prompt-mode'] : undefined,
        inheritProjectContext: args.flags['inherit-project-context'] === true ? true : undefined,
        inheritSkills: args.flags['inherit-skills'] === true ? true : undefined,
        relationOverrides,
      })
      printWriteResult(args.flags.json === true, 'agents', name, res, 'updated')
      break
    }
    case 'delete': {
      const name = args.positional[0]
      assertDeletable(root)
      agentCrud.del(root, name)
      args.flags.json ? printJson({ action: 'deleted', name }) : printAction('deleted', { name })
      break
    }
    default:
      if (!cmd) {
        printHelp('agent')
        return
      }
      throw new UsageError(`未知的 agent 子命令: ${cmd}\n运行 'ocean agent --help' 查看详细用法。`)
  }
}

// ---------------------------------------------------------------------------
// skill CRUD
// ---------------------------------------------------------------------------

function handleSkill(root: string, args: ReturnType<typeof parseArgs>): void {
  const cmd = args.subcommand
  switch (cmd) {
    case 'list':
      if (args.flags.json) printJson(skillCrud.list(root))
      else printList(skillCrud.list(root), '技能')
      break
    case 'read': {
      const name = args.positional[0]
      args.flags.json ? printJson({ content: stripFrontmatter(skillCrud.read(root, name)) }) : out(stripFrontmatter(skillCrud.read(root, name)))
      break
    }
    case 'create': {
      const name = args.positional[0]
      const content = readContent(args.flags)
      const relationOverrides = validateReferenceArgs({ root, kind: 'skills', name, content, flagsMulti: args.flagsMulti })
      const description = args.flags.description as string
      const res = skillCrud.create(root, name, content, description, { relationOverrides })
      printWriteResult(args.flags.json === true, 'skills', name, res, 'created')
      break
    }
    case 'update': {
      const name = args.positional[0]
      const content = readUpdateContent(args.flags, 'ocean skill update')
      const relationOverrides = validateReferenceArgs({ root, kind: 'skills', name, content, readContent: () => skillCrud.read(root, name), flagsMulti: args.flagsMulti })
      const description = typeof args.flags.description === 'string' ? args.flags.description : undefined
      const res = skillCrud.update(root, name, content, { description, relationOverrides })
      printWriteResult(args.flags.json === true, 'skills', name, res, 'updated')
      break
    }
    case 'delete': {
      const name = args.positional[0]
      assertDeletable(root)
      skillCrud.del(root, name)
      args.flags.json ? printJson({ action: 'deleted', name }) : printAction('deleted', { name })
      break
    }
    default:
      if (!cmd) {
        printHelp('skill')
        return
      }
      throw new UsageError(`未知的 skill 子命令: ${cmd}\n运行 'ocean skill --help' 查看详细用法。`)
  }
}

main().catch((e: any) => {
  process.stderr.write((e?.message ?? String(e)) + '\n')
  process.exit(1)
})
