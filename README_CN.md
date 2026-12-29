<div align="center">

<img src="./assets/logo.svg" alt="Ocean logo" width="144" />

---

**Agent Harness 增强应用**

Agent 通过 CLI，人通过 GUI。两个入口，一套 Markdown 资产——创建、执行、纠正、迭代，循环发生在你的机器上。

<p align="center">
  <a href="https://opensource.org/licenses/MIT"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg"></a>
  <a href="https://github.com/zhangz1w3nCode/Ocean/releases"><img alt="Release" src="https://img.shields.io/github/v/release/zhangz1w3nCode/Ocean"></a>
  <a href="https://github.com/zhangz1w3nCode/Ocean/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/zhangz1w3nCode/Ocean?style=social"></a>
  <a href="https://github.com/zhangz1w3nCode/Ocean"><img alt="Last commit" src="https://img.shields.io/github/last-commit/zhangz1w3nCode/Ocean"></a>
</p>

[English](./README.md) | [中文](./README_CN.md)

</div>

<p align="center">
  <img src="./assets/preview.png" alt="Ocean 预览" width="800" />
</p>

---

## Ocean 在哪一层

```mermaid
flowchart TB
    subgraph layer3["Agent 之上的层"]
        ocean["Ocean<br/>管理 · 编排 · 增强"]
    end
    subgraph layer2["LLM 之上的层"]
        harness["Agent / Harness<br/>pi · Claude Code · Codex …"]
    end
    subgraph layer1["模型层"]
        llm["LLM"]
    end
    ocean -->|"增强"| harness
    harness -->|"包裹"| llm
```

**Harness 之于 LLM，Ocean 之于 Agent。**

Harness 用工具、循环与上下文包裹 LLM，把它变成能干活的 Agent；Ocean 用管理与编排包裹 Agent，让它的能力资产持续积累、复用、组合。

增强落在三处：

- **资产** —— 7 类能力资产统一管理、相互引用，Agent 的能力有处积累
- **工作流** —— 把多步骤的 Agent 工作编排成可实例化、可重放的流程，一次性执行变成可复用的能力
- **迭代** —— 人纠正、Agent 修改、重新执行，每轮循环都是一次版本，能力复利

Ocean 不做 Harness 的事——不包裹 LLM、不接管 Agent 的运行时。它只占一层：Agent 之上。

## 人和 Agent

Ocean 对两类用户一视同仁——入口不同，数据同源：

```mermaid
flowchart TB
    human["人"]
    agent["Agent"]
    gui["Electron 桌面端 / 本机网页端"]
    cli["ocean CLI<br/>全命令支持 --json"]
    assets[("同一套 Markdown 资产<br/>.ocean/agents · .ocean/skills · .ocean/knowledges<br/>.ocean/nodes · .ocean/resources · .ocean/workflows · .ocean/tasks")]
    human --> gui
    agent --> cli
    gui --> assets
    cli --> assets
```

- **Agent 的入口** —— `ocean` CLI：多个命名空间覆盖全部资产、工作流执行、审核与评估数据，输出机器可读
- **人的入口** —— 桌面 GUI（及本机网页端）：可视化编辑、知识图谱、拖拽编排
- **同一套数据** —— 两个入口操作同一份 Markdown 文件；用任何编辑器直接改，Ocean 照常识别，零数据锁定

## 自我迭代

两个入口的真正价值，是让这个循环转起来：

```mermaid
flowchart LR
    A["创建资产<br/>agent · 人"] --> B["编排工作流<br/>agent · 人"]
    B --> C["实例化执行<br/>agent"]
    C --> D{"纠正<br/>人"}
    D -->|"未达预期"| E["修改工作流<br/>agent"]
    E --> C
    D -->|"达标"| F["能力沉淀"]
    F -.->|"成为下一轮的原料"| A
```

Agent 创建资产、编排工作流、实例化执行、按纠正意见修改；人只在关键处出手——判断结果、给出纠正。每轮循环都是一次版本：修改物化为 Markdown 文件与 meta-data/flow.json 的变更，产物按 v1 / v2 / v3 留痕，trace.jsonl 记录全程，重新实例化验证，直到达标。达标的能力沉淀为资产，成为下一轮的原料。

增强不是一次性的交付，而是这个循环转动的副产物。

## 为什么需要 Ocean

Harness 把 LLM 变成了 Agent，但没有人为 Agent 的能力负责：技能散落在 `.pi/skills/`，智能体定义散落在 `.claude/agents/`，知识、节点、资源、工作流各自为政、互不引用。Agent 越用越多，能力却无法积累。

Ocean 补上这一层，把这些分散的 Markdown 文件变成一个连贯、可管理的系统：

- **引用而非复制** —— 资产之间通过路径引用和 `%` WikiLink 建立关联，而非复制内容。只有 `[[...]]` 会进入资产引用图；`@` 插入的独立反引号路径按设计不进入索引。单一数据源意味着修改一个共享资产或知识条目后，所有引用处自动同步，无需重复维护多份副本。
- **知识图谱化** —— 每条知识以独立 Markdown 文件存储，通过带关系标签的 WikiLink 互联。整个知识网络渲染为可交互的力导向图谱，点击节点即可查看详情，还可调节向心力、节点距离等物理参数。
- **零数据锁定** —— 所有数据以标准 Markdown 文件存储在项目的资产目录中。你可以用任何文本编辑器直接编辑，也可以使用 Ocean 的可视化界面或 CLI 管理。
- **完全本地** —— 没有云服务、没有账号注册、没有数据上传。你的资产始终在你的机器上。
- **可视化编排** —— 在画布上拖拽和连接节点来组合复杂工作流。每个节点可交互 —— 点击配置属性，拖动调整位置，分支创建决策路径。可视化操作让多步骤工作流变得直观可触。

## 资产体系

Ocean 管理 7 类 Agent 资产，每种均支持完整的增删改查、Markdown 预览和引用链接：

| 资产 | 存储位置 | 说明 |
|------|----------|------|
| 智能体 | `.ocean/agents/` | 定义 Agent 配置，支持模型选择、角色指令、图标自定义；含 `pi` / `claude` / `codex` YAML 分块 |
| 技能 | `.ocean/skills/` | 以目录结构打包复杂技能，包含 SKILL.md、脚本、参考文档和示例 |
| 知识 | `.ocean/knowledges/` | 管理业务知识，支持标签、分类、知识域、WikiLink 引用和可视化知识图谱 |
| 节点 | `.ocean/nodes/` | 定义可复用的工作流构建块 |
| 资源 | `.ocean/resources/` | 管理参考资源文件 |
| 工作流 | `.ocean/workflows/` | 工作流定义、局部节点、实例与产物 |
| 任务 | `.ocean/tasks/` | 任务库：任务、上下文与处理时间线 |

所有资产统一存放在 `.ocean/`。可切换的资产来源（设置 > 来源：`claude`、`pi` 或 `codex`）决定读写 agent YAML 的哪一侧配置块，不改变资产目录。

## 功能特性

### 资产管理与跨资产引用

- **`@` 引用** —— 在 Markdown 编辑器中输入 `@` 会插入独立反引号路径；按 owner 决定，它不进入 `reference` 索引，行为保持原状。
- **`%` WikiLink** —— 输入 `%` 插入 ``[[`path`]]`` 或 ``[[`path`|relation]]``。这些链接会跨六类托管资产建立索引；工作流引用只来自 `meta-data/flow.json` 中指向全局节点的 `nodeRefPath`。

每次保存资产时，Ocean 都会从正文重算并覆盖该资产自身 frontmatter 中的出向声明：

```yaml
reference:
  - type: nodes
    name: example
    relation: 可选自由文本标签
```

声明的 `type` + `name` 集合必须与正文中的“可解析引用”完全一致；`relation` 不推断、不枚举，也不参与集合比较。空引用集合省略字段。路径语法可解析但目标资产不存在时仍写入 `reference`，图中对应节点标 `missing: true` 供 doctor 报告。

存量裸名字（`[[name]]`）先解析技能、再解析工作流；技能与工作流同名时视为歧义：不产生 `type`、不写入 `reference`，进入 unresolved 清单，但保存与审核不失败。

`skills/` 等库引用和 `codebases/<name>/` 仍是合法的正文链接，但不属于六类资产引用，会进入 ignored 清单供 doctor 显示；被跳过的 symlink 与生成的 `knowledges/INDEX.md` 也进入扫描忽略清单。图节点为 `{ kind, name, path }`，边 `from` / `to` 使用稳定的 `<kind>/<name>` 标识。`reference.graphDepth` 位于 `.ocean/setting/general.json`，非正整数会回落为 1 并产生 doctor warning。

每份内容只存在于一个位置：不会出现版本漂移，不会有陈旧副本。对一个共享资产的每次改进，都会在整个系统中产生复利效应：引用越多，收益越大。

### 工作流：编排与执行

- 基于 React Flow 的拖拽式流程编辑器：6 种节点类型（开始、结束、处理、判断、业务、局部）、Dagre 自动布局、网格吸附、多选、复制粘贴、右键菜单
- 判断节点分支管理与动态输出端口
- 实例执行：执行进度图（跟随模式、候选后继虚化预渲染）、trace 时间线、浏览器式多实例标签页
- 产物系统：卡片网格化展示、搜索、版本化与 diff 对比
- `complete` 阶段 LLM 智能审核产物
- 生成结构化 WORKFLOW.md 文档，包含 Mermaid 流程图和分步执行路径

### 知识：图谱与目录

- 力导向知识图谱（D3-force）：动态节点大小、关系标签、出入度配色、物理参数可调
- 知识目录页：二级侧边栏布局、WYSIWYG 实时富文本编辑（mermaid 代码块渲染）
- 「相关知识」侧滑 mini 图谱：按局部子图重算出入度，力导向收敛后适配视口
- 知识域管理与 CLI 检索

### 资产审核与本地托管

- 六类资产（节点 / 资源 / 智能体 / 知识 / 技能 / 工作流）由 `.ocean/.git` 一个本地仓库托管，提交到可配置的托管分支（默认 `ocean-assets`）
- 创建与更新一律先进审核队列（`.ocean/reviewQueue/`），通过后才落盘并产生该资产的一条提交；拒绝只改队列快照
- 一级「审核」菜单：审核管理（待审 / 已拒绝 / 已通过、类型筛选与搜索、多文件逐文件 diff）、设置（托管状态、托管分支、LLM 提交信息）
- 资产列表显示待审角标；可选 LLM 按 Angular 规范生成提交信息
- CLI 对等能力：`ocean review list|show|approve|reject|status|init|branch`

### 任务库

- 任务管理：关联任务多选、胶囊式输入、完整增删改查
- 任务上下文（context）读写与 trace 追踪
- 处理时间线：ReactFlow 横向节点链图，点击高亮与详情面板
- CLI 端对等能力（`ocean task`）

### AI 驱动的内容创建

- **手动创建** —— 直接编写内容
- **LLM 创建** —— 使用 AI 生成内容，支持自定义提示词模板
- **Agentic 创建** —— AI 自主使用工具和文件系统访问能力创建内容
- Agentic 工具集：`file-read`、`file-write`、`file-edit`、`bash-execute`
- 9 家 LLM 提供商：OpenAI、Anthropic、Azure、Google、Groq、xAI、Mistral、OpenRouter，及 OpenAI 兼容自定义端点
- 内容优化，git diff 风格可视化对比

### Markdown 编辑与渲染

- 基于 CodeMirror 6 的 Markdown 编辑器，支持语法高亮与 `@` 提及补全
- GitHub Flavored Markdown 渲染（表格、删除线、任务列表）
- Mermaid 图表渲染
- 代码块语法高亮（highlight.js）
- 通过 rehype-raw 支持内嵌 HTML

## Ocean CLI

Agent 侧的统一入口，与 GUI 操作同一套资产：

| 命名空间 | 能力 |
|----------|------|
| `workflow` | 工作流增删改查、图编辑、实例执行（next / complete / fail / choose / status）、产物查询（版本化 / diff / timeline）、局部节点 |
| `knowledge` | 知识增删改查、检索、知识域管理 |
| `task` | 任务增删改查、上下文、trace、检索 |
| `node` / `resource` / `agent` / `skill` | 各自的增删改查 |
| `reference` | 引用图查询（`in` / `out` / `impact` / `graph`）与 `doctor` 自检 |
| `eval` | 评估数据命名空间：trace 采集 / 打锚 / 抽取（`eval trace ...`）、候选（`eval candidate list` / `show` / `promote`）、抽取批次（`eval batches` / `batch`）与资产后验强度账本（`eval strength record` / `list` / `show`） |
| `setting` | 项目设置：LLM 模型查看（`setting llm`）与资产来源（`setting source`） |

全命令支持 `--json`（机器可读）与 `--help`；表格与方框输出由内置的自适应渲染器（`electron/source/cli/ui.ts`）负责，会按终端宽度排版；在管道下没有终端宽度时，可通过 `OCEAN_WIDTH` 或 `COLUMNS` 指定。

安装：桌面端「设置 → CLI Agent」一键安装（写入 `ocean` 命令：优先 `/usr/local/bin`，其次 `/opt/homebrew/bin`，兜底 `~/.ocean/bin` 并自动配置 PATH）。

```bash
ocean workflow list --json
ocean knowledge search "架构设计"
ocean task read <任务名>
```

### 引用图与 `--reference`

`ocean reference` 始终读线上 `.ocean/`（磁盘当前内容），每次全量扫描、不缓存：

```bash
ocean reference in nodes/example             # 入向 / 反向边：哪些资产指向我
ocean reference out nodes/example --json     # 出向 / 正向边：我指向哪些资产
ocean reference impact skills/base --depth 2 # 传递反向闭包（只看设计文件）
ocean reference graph --format mermaid       # json（默认）| dot | mermaid
ocean reference graph --center nodes/a --depth 2   # 以 nodes/a 为中心的局部子图
ocean reference doctor --json                # 有 error 级问题时 exit 1
ocean reference init --json                  # 存量资产补 reference 并入审核队列（仅托管项目；幂等）
```

`impact` 只扫描六类设计资产，不含工作流实例与运行期产物。未给 `--depth` 时读取 `.ocean/setting/general.json` 的 `reference.graphDepth`（默认 1）；非正整数 `--depth` 会带提示回落到该配置/默认深度。`graph --format json` 就是 core 的 `{ nodes, edges }`；`dot` / `mermaid` 只做格式转换。给了 `--center <kind>/<name>` 时，`graph` 输出以它为中心、`--depth` 层内的局部子图（无向：入边 + 出边；默认读 `reference.graphDepth`）；不给 `--center` 时输出完整图，此时单独传 `--depth` 是用法错误（exit 2）。

五类资产的 `create` / `update` 与 `workflow save` 支持可重复的 `--reference <kind>:<name>[:<label>]`。它是校验参数：`kind` + `name` 集合必须与正文 `[[...]]` 解析结果完全一致。正文有、参数漏，参数有、正文没有，或正文无引用却传了 `--reference`，都是用法错误（exit 2），不写盘。`label` 不参与集合比较；带 label 时会覆盖该目标落库的 `relation`（正文 `|旧` 变成 `relation: 新`；正文无 label 时补上 CLI 的 label）。CLI 不改写正文。`doctor` 对 error 级问题 exit 1，包括悬空目标（指向不存在的资产）；同名歧义裸名、畸形 `[[`、旧前缀与 ignored 链接按 warning 处理。

`ocean reference init [--json]` 用于给存量资产一次性补齐引用。资产枚举 = **审核分支 HEAD 已跟踪的资产 ∪ 磁盘上的新资产**：HEAD 有、工作区被 dirty 删除主文档的资产仍按 HEAD 底稿处理，不会静默缺席。对已托管到审核分支 HEAD 的资产，快照以 **HEAD 内容为底稿**（仅 HEAD 尚未包含的全新资产才用工作区磁盘内容），按正文用与「一次正常保存」相同的规则重算 `reference`，再把**重写后的主文档**（剥离 `reviewStatus` 等审核字段）与线上比较：完全一致才跳过；只要不一致就写入一条待审快照并入队——包括 type+name 集合相同但 `relation`/格式漂移的情况（这正是正常保存会为 reference 变更入队的内容；`source` 对已托管资产为 `update`、新资产为 `create`）。裸名解析（`[[same]]`）同样使用 HEAD ∪ 磁盘新增的名称索引：dirty 删掉两个同名资产中的一个，不会把歧义变成一条错误的 reference。已有 pending 条目时跳过且不覆盖；若该资产当前正文存在解析问题，会把诊断作为 `warning` 一并列出。正文畸形、`reference` 字段重复/非法、裸名歧义或未知、非法链接路径、名称首尾含空白、主文档非文本或 symlink，都按单项 `failed` 处理且不阻断其它资产（非文本/symlink 主文档仍计入 `total`）。两个文件归一化后同名时（例如 `nodes/a.md` 与 `nodes/a .md`，或 `skills/s/` 与 `skills/s /`），每个冲突文件都记 `failed` 并列出全部路径，`total` 恒等于处理数 + failed 数。命令仅在托管项目（`.ocean/.git`）可用，未托管时 exit 2 并提示先运行 `ocean review init`。`--json` 下成功与入口级失败都在 stdout 返回同一个对象形状（`schemaVersion`、`success`、`total`、`results`、`counts`，失败时另有 `error`）；退出码语义不变（未托管 2、仓库损坏 1）。命令幂等：连续执行第二次不会新增队列条目。

### 资产后验强度（`ocean eval strength`）

`ocean eval strength` 把 ExpeL 式规则强度事件追加到文件账本 `.ocean/eval/strength.jsonl`，不改资产 frontmatter，也不改任何资产文件。默认分值为 `create +2`、`agree +1`、`edit +1`、`disagree -1`；当活跃条目数达到 `strength.maxEntries` 时，`agree` / `disagree` 使用 `strength.listFullPenalty`（默认 `-3`）。配置位于 `.ocean/setting/eval.json`，不存在时使用内置默认值。重复的 `--id` 是幂等的（省略 `--id` 会生成新的事件 id）；`score <= retireThreshold`（默认 `0`）只给出 `retired` 退役建议，不删除也不修改资产。

```bash
ocean eval strength record nodes/example --event create --id review-123 --json
ocean eval strength list --json
ocean eval strength show nodes/example --json
```

### Trace 采集（`ocean eval trace`）

`ocean eval trace` 把本地 Codex / Pi 会话 JSONL 采集到 `.ocean/traces/<trace_id>/`，落 `meta.json` 与 `events.jsonl`，并归一为同一套事件（`message`、`tool_call`、`tool_result`、`error`；`user_correction` / `test_result` 预留给后续阶段）。这一阶段只做采集归一：不抽取事实、不审核、不写数据库，也不改 `.ocean` 下其它资产。

```bash
ocean eval trace ingest path/to/session.jsonl          # auto：首行 session_meta → codex，session → pi
ocean eval trace ingest path/to/session.jsonl --harness pi --json
ocean eval trace scan --dir ~/.codex/sessions --since 2026-12-01 --json
ocean eval trace list --json                           # 返回 JSON 数组
ocean eval trace show <trace_id> --limit 20 --json
```

- `ingest` 接受文件或 `-`（stdin）；`--harness` 缺省为 `auto`。
- `scan` 只递归挑选 `.jsonl`，不跟随符号链接；`--since YYYY-MM-DD` 按文件 mtime 过滤。
- 写入以 `trace_id + seq` 幂等：同一会话重复 ingest 不新增事件行。文件用 tmp + rename 原子替换；同一 trace 的并发 ingest 在进程内串行。
- 损坏的 JSONL 行会跳过并计入 `damaged`，不会让整次采集失败。
- `sk-...`、`ghp_` / `gho_` / `ghs_`、`Bearer` token、`api_key=` 的值统一落为 `[REDACTED]`。

### Trace 打锚（`ocean eval trace anchor`）

`ocean eval trace anchor` 对一次 trace 的归一事件套用四条可解释规则，写入 `.ocean/traces/<trace_id>/anchors.jsonl`（每行一个 JSON 锚点）。纯规则实现：不调用模型、不写数据库，也不改 `events.jsonl` 或其它 `.ocean` 资产。同一输入重算得到同一组锚点与同一组 `anchor_id`（由 `trace_id`、`kind`、`startSeq`、`endSeq` 稳定哈希得到）。

```bash
ocean eval trace anchor <trace_id> [--json] [--force]
ocean eval trace anchor --all [--since YYYY-MM-DD] [--json] [--force]
ocean eval trace anchors [trace_id] [--json]
```

- `anchor` 原子覆盖写 `anchors.jsonl`；已有 `anchors.jsonl` 的 trace 默认跳过，`--force` 才重算覆盖。
- `anchor --all` 处理全部 trace；`--since` 按 trace 的 `last_ts`（缺失时用 `updated_at`）过滤，不是文件 mtime。
- `anchors` 只读；不带 `trace_id` 时汇总全部已计算 trace，`--json` 始终输出数组（没有锚点时为 `[]`）。
- 锚点字段：`anchor_id`、`trace_id`、`kind`、`startSeq`、`endSeq`、`evidenceSeqs`、`ruleId`、`confidence`（`rule` 或 `heuristic`）、`detail`；工具失败恢复时另有 `recovered: true`。

| kind | 规则 |
|---|---|
| `tool_failure` | `tool_result` 且 `status=failed`；其后 3 个事件内同 tool 成功则 `recovered=true` |
| `user_correction` | `role=user` 且命中纠正词；区间向前回溯最多 5 个事件 |
| `verification` | `kind=test_result`，或 `tool_result` 内容命中测试通过特征 |
| `decision` | assistant 消息同时命中决策词与多选项线索；`confidence=heuristic` |

词表放在 `.ocean/setting/anchors.json`（可选）。文件缺失或损坏时回落内置默认；配置了哪个列表就整体替换该默认列表，空数组表示关闭该线索。`verificationPassPatterns` 按不区分大小写的正则匹配。

```json
{
  "userCorrectionKeywords": [
    "不对",
    "错了",
    "不是这样",
    "不是这个意思",
    "纠正一下",
    "我说的是",
    "我是说",
    "重新做",
    "别这样",
    "wrong",
    "that's not",
    "incorrect",
    "i meant",
    "i said"
  ],
  "decisionKeywords": [
    "决定",
    "选择",
    "选定",
    "采用",
    "就用",
    "就按",
    "决定用",
    "结论是",
    "我选",
    "decision",
    "decided",
    "choose",
    "chose",
    "go with",
    "let's use",
    "we'll use",
    "plan is"
  ],
  "decisionOptionCues": [
    "还是",
    "或者",
    "选项",
    "二选一",
    "三选一",
    "权衡",
    "取舍",
    "vs",
    "versus",
    "either",
    "alternatively",
    "trade-off"
  ],
  "verificationPassPatterns": [
    "\\b\\d+\\s+(?:tests?\\s+)?passed\\b",
    "\\b(?:all\\s+)?tests?\\s+passed\\b",
    "\\b0\\s+failed\\b",
    "(?:^|\\n)\\s*PASS\\b",
    "✓"
  ]
}
```

### 事实抽取：anchor → candidate（`ocean eval trace extract`）

`ocean eval trace extract` 把锚点转成结构化候选。模型只允许填写事实字段，候选类型由代码计算，绝不交给模型。每条候选原子写入 `.ocean/candidates/<candidate_id>.json`（一条候选一个文件；不写数据库、不碰其它 `.ocean` 资产）。

```bash
ocean eval trace extract <trace_id> [--anchor <anchor_id>] [--limit N] [--model <provider>/<model>|--model <model>] [--dry-run] [--json]
ocean eval candidate list [--trace <trace_id>] [--include-discarded] [--include-ephemeral] [--json]
ocean eval candidate show <candidate_id> [--json]
ocean eval candidate promote <candidate_id> [--name <n>] [--actor human[:name]|agent:<id>] [--dry-run] [--json]
```

模型必须只返回一个 JSON 对象，字段为 `claim`、`scope`、`evidence_quote`、`flags`（`imperative`、`has_reproduction`、`has_steps`、`has_tool_list`、`has_io_contract`、`is_task_state`、`is_role_definition`）与 `confidence`，不得输出 type。代码按固定顺序判定类型：

| 条件（先命中者生效） | 类型 |
|---|---|
| `imperative=true` | `rule` |
| `has_reproduction=true` | `knowledge` |
| `has_steps=true` 且 `has_tool_list=true` | `skill` |
| `has_steps=true` 且 `has_tool_list=false` | `resource` |
| `has_io_contract=true` | `node` |
| `is_task_state=true` | `memory` |
| 其它 | `undetermined` |

随后按类型校验必填字段；缺一即降为 `undetermined`（仍是 `proposed`，并记录 `typeDowngradedFrom` / `typeDowngradeReason`）：

- `rule`：要求 `imperative` 与反例证据——引用事件必须落在锚点 `evidenceSeqs` 内，且锚点本身是 `tool_failure` 或 `user_correction`。
- `knowledge`：非空 `scope` 且 `evidence_quote` 有效。
- `skill`：`has_steps` + `has_tool_list`；`node`：`has_io_contract`；`memory`：`is_task_state`。

`evidence_quote` 是硬校验：必须是锚点窗口（`windowBefore` / `windowAfter`）内某条事件 `content` 的逐字、区分大小写子串。对不上即整条作废（`status=discarded`，`discardReason=evidence_quote_not_in_window`）。模型超时 / HTTP / 网络错误会写 `discarded`，原因为 `model_error: ...` 并计入 `errors`；模型返回非 JSON 则写 `discarded`，原因为 `invalid json: ...`。同批次其它锚点继续执行。`--dry-run` 只打印 payload 摘要：不创建客户端、不调用模型、不写候选。

候选结构：

```json
{
  "candidate_id": "cand-0123456789abcdef",
  "trace_id": "…",
  "anchor_id": "…",
  "type": "rule",
  "claim": "…",
  "scope": "…",
  "evidence": { "seq": 42, "quote": "逐字原文" },
  "model": { "providerId": "…", "model": "…", "promptVersion": "…", "temperature": 0 },
  "status": "proposed"
}
```

`--model` 指定本次使用的模型：支持 `<provider>/<model>`（provider 名或 id 均可）或裸 `<model>`（在当前 provider 里唯一命中才可用）。优先级为：`--model`（命令行）→ 评测定义里的 model（预留给 PR9）→ `.ocean/setting/extract.json` → `.ocean/llm-config.json` 的 `defaultModel`。不做静默回落：未知模型、或裸名命中多个 provider 都会 exit 2，并提示 `ocean setting llm` 查看可用模型（随后列出该 provider 的 `availableModels`）。命中高优先级时命令行会打印 `本次使用 <provider>/<model>（配置默认 <defaultModel>）`。`ocean setting llm` 列出已配置的 provider 与模型；`ocean setting source` 查询当前资产来源（pi / claude / codex）。

配置放在 `.ocean/setting/extract.json`（可选；缺失或损坏时回落默认值）：

```json
{
  "enabled": true,
  "providerId": "",
  "model": "",
  "temperature": 0,
  "maxTokens": 1024,
  "windowBefore": 3,
  "windowAfter": 3,
  "maxCandidatesPerRun": 5
}
```

`providerId` / `model` 留空时复用工作流产物审核的 provider 解析（`.ocean/llm-config.json`，第一个可用 provider / 其 `defaultModel`）。请求超时复用共享的 90s LLM 超时。`--limit` 与 `maxCandidatesPerRun` 都会限制单次处理的锚点数，取更小值。

### 候选与抽取批次（`ocean eval candidate` / `ocean eval batches`）

`ocean eval candidate list` 读取 `.ocean/candidates/*.json`，默认只显示 `status=proposed` 且非 ephemeral 的候选；`ocean eval candidate show <candidate_id>` 查看单条候选；`ocean eval candidate promote` 通过 S1 结构门禁后把资产草稿送入审核队列，不直接 approve。

```bash
ocean eval candidate list --trace <trace_id> --json
ocean eval candidate show <candidate_id> --json
ocean eval candidate promote <candidate_id> --name <资产名> --actor human:e2e --dry-run --json
ocean eval batches --trace <trace_id> --limit 10 --json
ocean eval batch <batch_id> --json
```

每次真实执行 `ocean eval trace extract` 都会向 `.ocean/eval/batches/<batch_id>.json` 追加一条记录（append-only，同 id 不覆盖）。`batch.model.source` 记录模型来源（`cli` / `task` / `setting` / `default`），便于 `ocean eval compare` 解释两次为何用了不同模型。批次记录带 `trace_id` 以及模型用量 / 跳过锚点 / 结果计数；`ocean eval batches` 按时间倒序列出，`ocean eval batch` 查看单条。promote 成功后候选回写为 `status=promoted`、`promotedAt` 与 `assetRef`；审核快照 provenance 记录 `candidate_id` / `trace_id` / `anchor_id` / `actor`。

## 网页端（个人本机使用）

不改一行 `electron/launch.cjs`，用纯 node 进程加载同一套 91 个 IPC handler，通过 HTTP + SSE 服务浏览器。

```bash
pnpm web:build   # 构建前端（= pnpm build）
pnpm web:serve   # 手动启动 http://127.0.0.1:8787（托管 dist/ + API + SSE）
pnpm web:dev     # 开发模式：vite(5273) + API(8787)，前端改动热更新
```

也可以在桌面端「设置 → 通用 → 网页端访问」用开关托管。开关状态是项目级的，持久化在 `<项目>/.ocean/setting/general.json`。注意：开关托管与手动 `pnpm web:serve` 共用 8787 端口，二者不可同时开启。

鉴权：`/api/*` 与 `/api/events` 没有正确 token 一律 401，静态页面不需要 token。正常 `pnpm web:serve` 时 token 每次启动随机，只注入到它自己托管的首页 HTML（`window.__OCEAN_WEB_TOKEN__`），网页端自动带上。脚本直连 API 需固定 token：`OCEAN_WEB_TOKEN=<值> pnpm web:serve`，请求带 `x-ocean-token: <值>`（SSE 用 `?token=<值>`）。

`pnpm web:dev` 的页面由 vite(5273) 提供，没有 HTML 注入点，因此走 `scripts/dev-web.mjs`：每次启动生成一个随机 token，同一个值分别交给两侧（server 的 `OCEAN_WEB_TOKEN`；vite 的 `VITE_OCEAN_WEB_TOKEN`，前端以 `import.meta.env.VITE_OCEAN_WEB_TOKEN` 读到）。dev token 不是固定常量，也不会进构建产物：`vite.config` 在 build 时会丢弃环境里的 `VITE_OCEAN_WEB_TOKEN` 并把它 define 成空串，所以进不了 `dist/`。解析顺序为 `window.__OCEAN_WEB_TOKEN__` → 该 dev 值，生产行为不变。服务只监听 `127.0.0.1`，仅限个人本机使用；不要暴露到公网。

## 技术栈

| 分类 | 技术 | 版本 |
|------|------|------|
| 框架 | React | 19.2 |
| 语言 | TypeScript | 5.9 |
| 构建工具 | Vite | 5.4 |
| 桌面端 | Electron | 40.4 |
| 应用打包 | electron-builder | 26.7 |
| CLI 构建 | esbuild | 0.28 |
| 样式 | Tailwind CSS | 3.4 |
| 动画 | Framer Motion | 12.34 |
| 图标 | Lucide React | 0.563 |
| 状态管理 | Zustand | 5.0 |
| 流程编辑器 | @xyflow/react (React Flow) | 12.10 |
| 自动布局 | @dagrejs/dagre | 2.0 |
| 力导向图 | D3-force + react-force-graph-2d | 3.0 / 1.29 |
| 代码编辑器 | CodeMirror 6 (@uiw/react-codemirror) | 4.25 |
| 富文本编辑 | @atomic-editor/editor | 0.6 |
| Markdown 渲染 | react-markdown + remark-gfm + rehype-highlight | 10.1 |
| Diff 视图 | react-diff-viewer-continued | 4.4 |
| 图表 | Mermaid | 11.12 |
| 拖拽排序 | @dnd-kit | 6.3 / 10.0 |
| Frontmatter | yaml | 2.9 |
| CLI 输出渲染 | 内置 `electron/source/cli/ui.ts` + get-east-asian-width | 1.7 |
| 测试 | Vitest | 2.1 |
| 包管理器 | pnpm | 10.19 |

## 快速开始

### 环境要求

- **Node.js** >= 18
- **pnpm** >= 8（推荐 10.19+）

### 安装

```bash
git clone https://github.com/zhangz1w3nCode/Ocean.git
cd Ocean
pnpm install
```

### 开发

```bash
pnpm dev           # 启动 Vite 开发服务器（Web 模式，http://localhost:5173）
pnpm electron:dev  # 启动 Electron 开发模式（桌面应用 + 热重载）
```

### 构建

```bash
pnpm build          # 构建 Web 产物（dist/）
pnpm electron:build # 构建并打包 Electron 应用（含 ocean CLI）
```

构建产物：
- **Web**: `dist/`
- **macOS**: `release/`（Apple Silicon arm64 的 DMG 安装包）
- **Windows**: `release/`（x64 的 NSIS 安装包）

打包后的 CLI 位于应用内 `Resources/cli/ocean`（macOS：`Ocean.app/Contents/Resources/cli/ocean`）。

## 项目结构

```
Ocean/
├── electron/                    # Electron 主进程与 Node 侧
│   ├── launch.cjs               # 主进程入口（91 个 IPC handler）
│   ├── preload.dev.cjs          # 预加载脚本（暴露 electronAPI）
│   ├── bin/ocean.ts             # ocean CLI 入口
│   ├── core/                    # CLI 核心逻辑
│   │   ├── executor.ts          # 工作流执行引擎
│   │   ├── artifact_query.ts    # 产物查询（版本化 / diff / timeline）
│   │   ├── llm_review.ts        # LLM 产物审核
│   │   ├── taskStore.cjs        # 任务共享存储层（GUI 与 CLI 共用）
│   │   └── …                    # workflow / knowledge / node / resource / agent / skill / task
│   ├── server/                  # 网页端（HTTP + SSE，复用 IPC handler）
│   └── tools/                   # Agent 工具适配器（bash / read / write / edit）
├── src/
│   ├── pages/                   # 16 个页面：资产页 ×6、知识 ×3、工作流 ×2、任务库、流程编辑器、设置 ×2、项目选择
│   ├── components/              # agent / flow / knowledge / layout / node / resource / settings / skill / tasks / ui / workflow
│   ├── hooks/                   # useAgentLoop / useAgenticExecutor / useKnowledgeGraph / useReferenceItems
│   ├── services/                # llmService（9 家 provider，经 IPC 走主进程）/ agentLoopService
│   ├── stores/                  # Zustand 状态管理（13 个 store）
│   ├── types/                   # TypeScript 类型定义
│   └── utils/                   # 工具函数（存储、资产来源、工作流生成、图谱解析）
├── assets/                      # README 图片（logo、截图）
├── build/                       # 构建资源（应用图标）
└── package.json · vite.config.ts · tailwind.config.ts · tsconfig.json
```

## 数据存储

所有数据以 Markdown 文件（可选 YAML Frontmatter）形式存储在项目目录中：

```
your-project/
├── .ocean/                      # 资产根（六类受审核资产使用 .ocean/.git）
│   ├── agents/                  # 智能体定义 (*.md；含 pi/claude/codex YAML 分块)
│   ├── skills/                  # 技能包（每个技能一个目录）
│   ├── knowledges/              # 知识条目 (*.md)
│   ├── nodes/                   # 节点定义 (*.md)
│   ├── resources/               # 资源文件 (*.md)
│   ├── workflows/               # 工作流定义
│   │   └── workflow-name/
│   │       ├── WORKFLOW.md      # 生成的工作流文档
│   │       ├── meta-data/
│   │       │   └── flow.json    # 图结构数据（节点与边）
│   │       ├── nodes/           # 局部节点（local 类型）
│   │       └── instance/        # 实例（每个实例一个目录）
│   │           └── {instance-id}/
│   │               ├── instance.md  # 工作流文档快照
│   │               ├── status.json  # 执行状态（权威状态源）
│   │               ├── process.md   # 人类可读的执行轨迹
│   │               ├── context.md   # 暂存上下文
│   │               ├── trace/
│   │               │   └── trace.jsonl   # 结构化追踪日志
│   │               └── artifacts/
│   │                   └── {node}/{invoke}/v{N}/detail.md   # 版本化产物
│   ├── tasks/                   # 任务库
│   ├── traces/                  # Trace（每次 trace 的 meta.json + events.jsonl + anchors.jsonl）
│   ├── candidates/              # 抽取出的候选（每条候选一个 <candidate_id>.json）
│   ├── eval/                    # 评估账本（batches/<batch_id>.json）
│   ├── setting/                 # 项目设置（general.json、可选的 anchors.json / extract.json）
│   └── asset-root.json          # 来源选择：claude | pi | codex
```

受 `.ocean/.git` 审核托管的六类是 `agents`、`skills`、`knowledges`、`nodes`、`resources`、`workflows`。`tasks/`、`codebases/` 属于运行期目录，`asset-root.json` 属于项目配置，不在审核托管集合内。

每个资产都是标准的 Markdown 文件，支持可选的 YAML Frontmatter 元数据。这意味着你可以用 Git 对资产进行版本控制，也可以用任何文本编辑器直接编辑。


## 许可证

[MIT](./LICENSE)
