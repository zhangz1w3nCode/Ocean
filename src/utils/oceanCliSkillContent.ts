// ocean-cli skill 的生成源：设置页「ocean-cli skill → 安装」与 scripts/gen-ocean-cli-skill.mjs 共用这一份常量。
//
// 只改这个文件，不要直接编辑生成产物（.ocean/skills/ocean-cli/SKILL.md 会被重新生成覆盖）：
//   node scripts/gen-ocean-cli-skill.mjs <项目根>
//
// 本文件是纯字符串模块（无 import、无副作用），esbuild 可单独打成 CJS 供脚本 require。
// 正文里的反引号与 Markdown 表格内的竖线（反斜杠 + 竖线）在模板字符串里都要转义，改动时注意保持。

export const SKILL_NAME = 'ocean-cli'

export const SKILL_CONTENT = `---
name: ocean-cli
description: Ocean App的CLI工具 通过ocean cli可以操作被Ocean托管的各类资产(资源文件/知识/任务/技能/节点/工作流等) 触发词：执行工作流、跑工作流、ocean 命令、操作技能、创建节点、任务管理
---

# ocean-cli

## 命令

### 审核与托管（review）：所有资产写入的闸门

托管开启后（\`.ocean/.git\`，默认分支 \`ocean-assets\`）：**create/update 一律先入队**，线上保持已通过版本；\`approve\` 才落盘并产生该资产一条提交。队列快照在 \`.ocean/reviewQueue/<kind>/<name>/<毫秒时间戳>/\`。

| 命令 | 作用 |
|------|------|
| \`ocean review status [--json]\` | 是否托管、托管分支、待审数、未提交变更数、首次同步状态（\`syncState\` / \`syncBranch\`） |
| \`ocean review init\` | 开启托管：\`git init\` + 白名单 \`.gitignore\` + 现有资产基线提交；并把基线提交 hash 与分支写入 \`.ocean/review-git.json\`（\`initialCommit\` / \`branch\`） |
| \`ocean review branch <name>\` | 切换托管分支（不存在则新建，历史保留，不重建仓库） |
| \`ocean review list [--status pending\\|approved\\|rejected] [--type <kind>] [--json]\` | 待审/已拒绝读队列，已通过读 git log |
| \`ocean review show <type> <name> <timestamp> [--diff] [--json]\` | 查看某条待审的文件与主文件内容；\`--diff\` 追加与线上已通过版本的逐文件对比（与 \`review diff\` 同一份输出，\`--json\` 时 diff 作为 JSON 字段）；\`--json\` 必带 \`stale\` / \`deletedFiles\` / \`skippedPruneFiles\`（无内容时为空数组） |
| \`ocean review diff <type> <name> <timestamp> [--context N] [--json]\` | 待审快照 vs 线上已通过版本的逐文件 unified diff（\`@@\` 分块，context 默认 3）；\`--json\` 输出 \`{ success, stale, files: [{ relPath, binary, adds, dels, diff }], note?, deletedFiles? }\` |
| \`ocean review approve <type> <name> <timestamp> [--message <text>] [--force]\` | 落盘 + 一条提交 + 删队列快照；默认拒绝两类拦截：（a）用旧快照覆盖更新的待审（b）**快照基线已落后于线上**（入队后线上又被通过过）；\`--force\` 放行，并在输出里列出实际放过的项 |
| \`ocean review reject <type> <name> <timestamp> --reason <text>\` | 原因必填；只改队列快照（\`reviewStatus: rejected\`），不动线上与 git |
| \`ocean review sync [--apply] [--json]\` | 一键同步资产：把 \`.ocean/\` 下已有资产（未跟踪的 + 有未提交改动的）采纳为「已通过」并一次性提交（跳过逐条审核），补齐缺失的审核标记字段；受**首次同步门禁**约束（已同步后不重复提交）；默认 dry-run 打印当前同步状态与计划，\`--apply\` 才写盘并提交（已同步时直接输出已同步、不写盘不提交）；\`--json\` 输出计划/结果的完整结构（含 \`syncState\` / \`syncBranch\` / \`syncInitialCommit\` / \`syncTip\`） |

约定：
- **线上 / 已通过 = 托管分支 HEAD**：入队不再检查工作区是否干净（已跟踪文件的手动改动 / 未跟踪文件都不拦入队）；审核 diff / 详情 / 无差异判定一律读 HEAD 树、不读工作区；update 类命令的现有内容底稿优先读 HEAD（HEAD 没有时回退磁盘，支持拷进来还没通过的新资产）；\`review approve\` 先回退该资产范围在 HEAD 里的手动改动，再落盘快照并提交（该资产内未跟踪的手工文件保留原样、不入提交）
- 托管态下 \`create/update\` 输出 \`queued <kind>/<name>/<timestamp>\`，**线上文件不变**；未托管则直接落盘
- **无内容变更不入队**：托管态下若提交内容剥离审核字段（\`reviewStatus\` / \`reviewedAt\` / \`reviewReason\`）后与线上已通过版本逐文件相同，则不建快照、**不入队**，输出「与线上无差异，未入队」（\`--json\` 为 \`{ action: "unchanged", kind, name }\`，没有时间戳）；**仅改审核字段的保存同样视为无内容变更**。工作流草稿 \`save\` / \`import\` 同此口径
- 托管态下 \`delete\` / 工作流 \`rename\` / 知识 \`domain update\` 一律被拒绝（入队模型没有直写逃生口）
- 同资产可有多条待审，按时间戳排队逐条通过；**后通过的快照会覆盖先通过的**（越序通过默认被拦，需 \`--force\`）
- \`review diff\` / \`review show --diff\` 的 diff 口径：比较时**只剥离审核字段**（\`reviewStatus\` / \`reviewedAt\` / \`reviewReason\`），\`description\` / \`tags\` 等真实元信息变更仍可见（剥过时 stderr 提示一行）；二进制文件只标记不产 diff；线上没有该文件（新建资产）按空内容对比；无可见差异时输出「无内容变化（仅审核字段变化）」，多文件资产按 \`=== <relPath> ===\` 分节
- **通过即删除的文件必须可见**：目录型资产里「不在快照内、HEAD 里快照域内的文本文件」（= 作者在草稿里删掉的）仍会随通过删除，但审核详情、\`review show --diff\` / \`review diff\`、\`review approve\` 都会在事前/事后列出（JSON 字段 \`deletedFiles\`）；快照域之外的 HEAD 文本文件（如 \`skills/<name>/**/instance/**\`）一律保留，并在详情里说明（JSON 字段 \`skippedPruneFiles\`）；工作区未跟踪的手工文件不在 HEAD、不删也不列入（当作没看到）；HEAD 里的二进制文件仍不动、不进删除候选（单独列在 \`binaryFiles\`）
- **删除清单是按当前线上算的，不等于「点通过就会删」**：条目 \`stale\`（基线已落后）时通过会被后端拒绝，删除只会在 \`--force\` 强过时发生——此时文本提示是「该条目已过时，通过会被拒绝；若用 \`--force\` 强制通过，将删除 N 个文件」，不是「本次通过会删除 N 个文件」；能正常通过的条目仍是「本次通过会删除 N 个文件」
- **一键同步（\`review sync\`）**：规范化（补 \`reviewStatus\` / \`reviewedAt\`）只对六类目录内、快照域（\`isSnapshotRelPath\`）内的文本主文件做（\`<kind>/<name>.md\`、\`skills/<name>/SKILL.md\`、\`workflows/<name>/WORKFLOW.md\`）；**二进制/非 UTF-8 文件不补审核标记但原样入库**（内容一字不改，单独列在 \`binaryFiles\`）；instance 段 / \`.git\` 目录 / \`.DS_Store\` / \`.review.json\` / 快照域外的文件**不写、不 stage、不删除**，计入 \`skipped\`（\`skippedCounts\` 按原因分：\`instance\` / \`git-dir\` / \`ds-store\` / \`review-meta\` / \`outside-snapshot\`）；审核标记与 \`approve\` 同一份字段集（\`approvedContent()\`），已 \`approved\` 且有 \`reviewedAt\` 的文件不动（幂等）；提交信息 \`chore(review): 同步 N 个资产\`（body 按类型列明细）；**不动审核队列**（只统计受影响的过期待审条数 \`stalePending\` 并提示，不删除不改写条目）与 \`.ocean/.gitignore\` / \`review-git.json\`；无改动输出「资产已是最新，无需同步」且不制造空提交；未托管 / 仓库不可用 / 嵌套旧 \`.git\` 直接报错，退出码非 0
- **首次同步门禁（一键同步只在每个分支的第一次可用）**：\`.ocean/review-git.json\`（本地文件，不进 git）记录设置中选中的托管分支 \`branch\` 与初始化提交 \`initialCommit\`（\`review init\` 的基线提交 hash）；判定唯一口径：取设置中选中的分支 \`refs/heads/<branch>\`（不是碰巧 checkout 的 HEAD）的 tip 与 \`initialCommit\` 比较——相等或该分支还没提交过 → \`first\`（可同步），不等 → \`synced\`（已完成首次同步）。\`initialCommit\` 缺失的老项目按该分支根提交（\`git rev-list --max-parents=0 refs/heads/<branch>\`）兜底判定；未托管 → \`unmanaged\`；仓库不可用 / git 失败 → \`error\`。\`synced\` 时桌面「同步资产」按钮显示「已同步」并禁用，CLI \`review sync --apply\` 不写盘、不产生提交并输出「已同步」（退出码 0），core \`applyAssetSync\` 返回 \`changed: false, alreadySynced: true\`；dry-run 仍可列计划并标出状态。切分支按新配置分支的 tip 判定：从初始提交切出的新分支仍是 \`first\`，从已同步提交切出的新分支是 \`synced\`
- \`review list --json\` 的每条带 \`stale\`：入队时的线上基线（\`baseRef\`）与当前 HEAD 不一致时为 \`true\`（列表/详情标「已过时」，通过会被拒绝，除非 \`--force\`）；\`review show --json\` / \`review diff --json\` 同样带 \`stale\`（同一份判定），\`review approve --json\` 额外带 \`deletedFiles\` / \`skippedPruneFiles\`，以及 \`--force\` 生效时的 \`forced: true\` 与 \`forcedOverrides\`（实际放过的拦截项，如「同资产存在更新的待审快照 …」与「快照基线已落后于线上」）

### 版本对比（diff）：只看已通过版本，与审核队列无关

\`ocean diff\` 比的是**同一资产两次「已通过」提交之间的差异**：只读 \`.ocean/.git\` 的历史，不读工作区、不看审核队列。

| 命令 | 作用 |
|------|------|
| \`ocean diff <kind> <name> --from <ref> [--to <ref>] [--context N] [--json]\` | 两个已通过版本之间的逐文件 unified diff；\`--from\` 必填，\`--to\` 缺省 \`HEAD\` |

- \`<kind>\`: nodes / resources / agents / knowledges / skills / workflows；\`<ref>\`: 短 SHA / \`HEAD\` / \`HEAD~2\` / tag
- 文本输出按 \`=== <relPath> (<status>) ===\` 分节（\`M\` 修改 / \`A\` 新增 / \`D\` 删除），每节后跟 \`@@\` 分块的 unified diff；完全没有差异输出「两个版本之间没有内容差异」
- \`--json\` 输出 \`{ success, from, to, files: [{ relPath, status, binary, adds, dels, diff }], note? }\`（\`from\` / \`to\` 是解析后的完整 SHA）；失败时 \`{ success: false, error }\` 且退出码非 0
- 目录型资产（skills / workflows）逐文件比较，运行期 \`instance/\` 不参与；文本先剥审核字段再比（两条版本只差 \`reviewStatus\` / \`reviewedAt\` 不算内容差异，stderr 提示一行）；二进制文件只标记 \`binary: true\` 不产 diff
- 未开启托管 → 「需开启资产托管后才有版本历史」；ref 非法 → 明确指出是 \`--from\` 还是 \`--to\`；资产在两个版本里都不存在 → 报错并提示用 \`ocean review list --status approved\` 找已通过资产

**与 \`ocean review diff\` 的分工（别混用）**

| | 比较对象 | 参数 | 读哪里 |
|---|---|---|---|
| \`ocean review diff <type> <name> <timestamp>\` | 审核队列里的**待审快照** vs 线上（HEAD） | 时间戳 | 队列快照 + HEAD 树 |
| \`ocean diff <kind> <name> --from <ref>\` | **两个已通过版本之间** | git ref | git 历史（已提交的树） |

场景：想知道「这次待审改了什么」→ \`review diff\`；想知道「上个版本到这个版本改了什么」→ \`ocean diff --from <旧ref>\`。

### 引用关系（reference）：六类设计资产的引用图

\`ocean reference\` 只读线上 \`.ocean/\`（磁盘当前内容），每次全量扫描、不缓存；图由 core 计算。引用声明存于各资产主 Markdown 的 YAML frontmatter：\`reference: [{ type, name, relation? }]\`。\`type\` + \`name\` 是目标资产标识，\`relation\` 是可选关系标签。

路径示例：\`\`[[\`path\`]]\`\` / \`\`[[\`path\`|label]]\`\`；只有六类设计资产之间可解析的 \`[[...]]\` 会进入引用图。

| 命令 | 作用 |
|------|------|
| \`ocean reference in <kind>/<name>\` | 入向（反向边）：哪些资产指向当前资产 |
| \`ocean reference out <kind>/<name>\` | 出向（正向边）：当前资产指向哪些资产 |
| \`ocean reference impact <kind>/<name> [--depth n]\` | 反向传递闭包影响面；只扫描设计资产，不含工作流实例 |
| \`ocean reference graph [--center <kind>/<name>] [--depth n] [--format json\\|dot\\|mermaid]\` | 引用图；\`json\` 即 core 的 \`{ nodes, edges }\`，\`dot\` / \`mermaid\` 只做格式转换。无 \`--center\` 输出完整图，此时单独传 \`--depth\` 是用法错误（exit 2）；有 \`--center\` 输出无向局部子图（入边 + 出边），\`--depth\` 缺省读 \`reference.graphDepth\`（默认 1） |
| \`ocean reference doctor [--json]\` | 自检；悬空目标为 error（exit 1）；同名歧义、畸形 \`[[\`、旧前缀为 warning |
| \`ocean reference init [--json]\` | 存量资产补 reference 并入审核队列：以审核分支 HEAD 为底稿（仅全新资产用磁盘），重写后主文档（剥离审核字段）与线上完全一致才跳过；仅托管项目（未托管先 \`ocean review init\`）；幂等（二次执行不新增） |

写入入口：\`--reference <kind>:<name>[:<label>]\` 可重复。它是校验参数：目标集合（\`kind\` + \`name\`）必须与正文 \`[[...]]\` 解析结果完全一致，正文有而参数漏、参数有而正文没有都报错（exit 2），校验失败不写盘、不改正文。\`label\` 不参与集合比较；带 label 时覆盖该目标落盘的 \`relation\`（正文 \`|旧\` 变成 \`relation: 新\`，正文无 label 时补上 CLI 的 label）。

| 资产 | create / update 的 \`--reference\` 用法 |
|------|------|
| 节点 | \`ocean node create <name> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean node update <name> ... [--reference <kind>:<name>[:<label>]]...\` |
| 资源 | \`ocean resource create <name> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean resource update <name> ... [--reference <kind>:<name>[:<label>]]...\` |
| 知识 | \`ocean knowledge create <path> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean knowledge update <path> ... [--reference <kind>:<name>[:<label>]]...\` |
| 智能体 | \`ocean agent create <name> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean agent update <name> ... [--reference <kind>:<name>[:<label>]]...\` |
| 技能 | \`ocean skill create <name> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean skill update <name> ... [--reference <kind>:<name>[:<label>]]...\` |
| 工作流 | \`ocean workflow save <name> ... [--reference <kind>:<name>[:<label>]]...\`（工作流无普通 create/update 写入入口，\`save\` 是唯一提交入口） |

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

与桌面端一致：**编辑期只改草稿**（\`.ocean/reviewDraft/workflows/<name>.json\` + 同目录 \`nodes/*.md\`），不写盘、不入队；\`save\` 才生成 \`WORKFLOW.md\` + \`meta-data/flow.json\` 并**一次入队**（托管态恰好 1 条待审，未托管直接落盘）。

草稿与线上已通过版本**无内容变更**（剥离审核字段后逐文件相同）时，\`save\` / \`import\` 同样**不入队**：输出「与线上无差异，未入队」，草稿照常删除、线上与队列都不动（这时不需要 \`review approve\`）。

草稿期（不入队）：

| 命令 | 作用 |
|------|------|
| \`ocean workflow create <name> [--description <text>]\` | 新建草稿（start + end + 一条边），**不落盘** |
| \`ocean workflow add-node <name> --type/--label/--node-ref/--content/--condition\` | 加节点；无草稿时先从线上已通过版本派生 |
| \`ocean workflow connect <name> --from <id> --to <id> [--branch <name>]\` | 连线 |
| \`ocean workflow add-branch <name> --node <id> --name <name>\` | 加分支（自动追加"其他"兜底） |
| \`ocean workflow remove-node <name> --node <id>\` | 删节点 + 关联边 |
| \`ocean workflow disconnect <name> --from <id> --to <id> [--branch <name>]\` | 删边 |
| \`ocean workflow generate <name>\` | dagre 自动布局（只作用于草稿） |
| \`ocean workflow draft <name>\` | 查看草稿状态（节点/边数量、baseCommit） |
| \`ocean workflow discard <name>\` | 丢弃草稿（不影响线上） |
| \`ocean workflow local-node list/read/create/update/delete <wf> [name]\` | 局部节点 CRUD；托管中只改草稿，随 \`workflow save\` 一次入队 |

提交：

| 命令 | 作用 |
|------|------|
| \`ocean workflow save <name> [--reference <kind>:<name>[:<label>]]...\` | **图编辑的唯一提交入口**（自动化可直接用 \`import\`）：校验草稿 → 生成 \`WORKFLOW.md\` + \`meta-data/flow.json\` + 局部节点 → 一次入队，并删除草稿；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean workflow import <name> --graph-file <path> [--description <text>]\` | 一次性导入整张图并直接提交（不产生草稿，自动化用） |

读取（草稿存在时读草稿，否则读线上已通过版本）：\`list-nodes\` / \`list-edges\` / \`read-flow\` / \`doctor\`；\`read\` 读线上 \`WORKFLOW.md\`。

其它：

| 命令 | 作用 |
|------|------|
| \`ocean workflow list [--json]\` | 有草稿的名字后加 \`*\`；\`--json\` 为 \`{ name, draft, id }\`，\`id\` 取自 \`WORKFLOW.md\` frontmatter |
| \`ocean workflow doctor <name> [--json]\` | 检查工作流完整性（11 项检查） |
| \`ocean workflow delete <name>\` | 删除工作流（连带删除草稿） |
| \`ocean workflow rename <old> <new>\` | 重命名工作流（草稿跟着改名） |
| \`ocean workflow migrate-legacy\` | 把旧的单文件工作流（\`.ocean/workflows/<name>.md\`）迁移成文件夹结构（md 原样保留 + 由 frontmatter 的 \`flowData\` 生成 \`meta-data/flow.json\`） |

**破坏性变更**：旧的 \`create → add-node → generate\` 流程必须在末尾补 \`ocean workflow save <name>\`，否则不会落盘/入队。旧流程在托管态下每一步立即入队，且后续命令仍读未变动的线上图（\`add-node\` 后 \`connect\` 找不到新节点、\`generate\` 会覆盖并丢掉先前节点）——改成草稿期只改内存/草稿后该问题不存在。


### 节点管理

节点存于 \`.ocean/nodes/<name>.md\`（frontmatter 记 \`name\`/\`type\`/\`description\`，正文即节点内容）。

| 命令 | 作用 |
|------|------|
| \`ocean node list\` | 列出所有节点 |
| \`ocean node read <name>\` | 读取节点正文 |
| \`ocean node create <name> [--reference <kind>:<name>[:<label>]]...\` | 创建节点；\`--type\` 缺省 \`business\`，\`--description\` 可选；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean node update <name> [--reference <kind>:<name>[:<label>]]...\` | 更新节点；正文必传（\`--content\`/\`--content-file\`/管道三选一，缺省报错 exit 2），只改 \`--type\`/\`--description\` 时加 \`--no-content\` 表示不动正文；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean node delete <name>\` | 删除节点文件 |

### 资源管理

资源存于 \`.ocean/resources/<name>.md\`（frontmatter 记 \`id\`/\`type\`/\`description\`，正文即资源内容）。

| 命令 | 作用 |
|------|------|
| \`ocean resource list\` | 列出所有资源 |
| \`ocean resource read <name>\` | 读取资源正文 |
| \`ocean resource create <name> [--reference <kind>:<name>[:<label>]]...\` | 创建资源；\`--type\` 缺省 \`rule\`，\`--description\` 可选；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean resource update <name> [--reference <kind>:<name>[:<label>]]...\` | 更新资源；正文规则同节点（缺省报错，\`--no-content\` 保留正文）；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean resource delete <name>\` | 删除资源文件 |

### 知识管理

知识存于 \`.ocean/knowledges/<path>.md\`（子目录即 domain，自动写入 YAML 头）。**线上即已通过**：不按任何 \`status\` 过滤，审核状态只由 \`reviewStatus\` 表示（队列里 pending/rejected，通过时写 approved）。隐藏目录（如 \`.raw/\`）下的卡片不由 \`list\` 列出，但 \`read\` 可按路径读到。

| 命令 | 作用 |
|------|------|
| \`ocean knowledge list\` | 列出所有知识 |
| \`ocean knowledge read <path>\` | 读取知识正文（\`<path>\` 相对 \`.ocean/knowledges/\`，如 \`project/xxx.md\`） |
| \`ocean knowledge create <path> [--reference <kind>:<name>[:<label>]]...\` | 创建知识；\`--summary\` 与 \`--tags\` 必填不可为空；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean knowledge update <path> [--reference <kind>:<name>[:<label>]]...\` | 更新知识；三项均可选、缺省保留原值；无正文则保留原正文；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean knowledge delete <path>\` | 删除知识 |
| \`ocean knowledge search <keyword>\` | 检索**线上全部知识**（不按 status 过滤），不返回原文；\`--top\`（默认 5）/\`--context\`（默认 2） |
| \`ocean knowledge domain list [name]\` / \`create <name>\` / \`search <keyword>\` / \`update <old> <new>\` | domain 文件夹的列表/创建/检索/重命名（重命名同步刷新下属知识的 domain 字段） |

### 智能体管理

智能体存于 \`.ocean/agents/<name>.md\`（同一份 md 承载 pi / claude / codex 三侧配置，读到哪些字段取决于 \`ocean config asset-root\`：pi 侧只看 pi 块，claude 侧只看 claude 块，codex 侧只看 codex 块）。

| 命令 | 作用 |
|------|------|
| \`ocean agent list\` | 列出所有智能体 |
| \`ocean agent read <name>\` | 读取智能体（公共 \`name\`/\`description\`/正文 + 当前来源侧专有字段） |
| \`ocean agent create <name> [--reference <kind>:<name>[:<label>]]...\` | 创建智能体；\`--model\` 按来源不同：claude 侧缺省 \`haiku\`，pi 侧未指定则不写 \`model\` 字段（provider/model 形式），codex 侧同样无默认且直接写模型名称。\`--system-prompt-mode\`/\`--color\`/\`--tools\`/\`--inherit-project-context\`/\`--inherit-skills\` 仅适用于 pi/claude；codex 支持 \`--description\`、\`--model\` 与正文；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean agent update <name> [--reference <kind>:<name>[:<label>]]...\` | 更新智能体；正文规则同节点（缺省报错，\`--no-content\` 保留正文）；\`--description\` 传空值不覆盖原描述，\`--model\` 传空值同样不覆盖原模型；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean agent delete <name>\` | 删除智能体文件 |

### 技能管理

技能存于 \`.ocean/skills/<name>/\`（\`SKILL.md\` + \`scripts/\`、\`references/\`、\`examples/\` 三个子目录，create 时一并建好）。

| 命令 | 作用 |
|------|------|
| \`ocean skill list\` | 列出所有技能 |
| \`ocean skill read <name>\` | 读取技能正文（不含 frontmatter） |
| \`ocean skill create <name> [--reference <kind>:<name>[:<label>]]...\` | 创建技能；\`--description\` 必填；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
| \`ocean skill update <name> [--reference <kind>:<name>[:<label>]]...\` | 更新技能；正文规则同节点（缺省报错，\`--no-content\` 保留正文）；\`--description\` 可选，传空值不覆盖原描述；可重复 \`--reference\` 校验正文引用集合并覆盖 relation |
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
| \`ocean config asset-root\` | 查询当前资产来源（pi、claude 或 codex） |

## Agent 自循环

1. 创建资产: \`ocean skill/agent/resource/knowledge/node create\`（托管态 create/update 只入队，输出 \`queued <kind>/<name>/<timestamp>\`，需 \`ocean review approve <kind> <name> <timestamp>\` 才落盘；与线上无内容变更时直接输出「与线上无差异，未入队」、无需 approve）
2. 编排工作流（草稿 → 保存）: \`ocean workflow create\` -> \`add-node\` -> \`connect\` -> \`add-branch\` -> \`doctor\` -> \`generate\` -> **\`save\`**；托管态 \`save\` 后还需 \`ocean review approve workflows <name> <timestamp>\` 才落盘（草稿与线上无内容变更时 \`save\` 不入队，提示「与线上无差异，未入队」，无需 approve）
3. 实例化执行: \`ocean workflow instance <name>\` -> \`next\` -> \`complete\`/\`choose\`/\`fail\` 循环
4. 查看详情: \`ocean workflow status\` + \`artifact list/view/diff/timeline\`
5. 优化迭代: \`ocean node/knowledge update\` + \`workflow remove-node/disconnect/add-node/connect\`（改草稿） -> \`doctor\` -> \`generate\` -> **\`save\`** -> \`review approve\` -> 重新实例化

## 关键约定

- 全局 flag: \`--root <path>\` 覆盖项目根
- 内容输入三选一: \`--content "短内容"\` / \`--content-file <path>\` / stdin（例外：ocean knowledge 与 ocean task 不适用）
- node/resource/agent/skill 的 update 必须提供正文（缺省报错 exit 2）；只改元信息时显式加 \`--no-content\` 表示不动正文（优先于 \`--content\`）；\`--description\` 不传或传空值均保留原描述
- ocean knowledge create: \`--summary\` 与 \`--tags\` 必填不可为空；正文仅能用 \`--content "$(cat 文件)"\` 传入；正文开头不得包含 YAML frontmatter
- ocean knowledge update: \`--content\`/\`--summary\`/\`--tags\` 三项均可选（缺省保留原值），至少一项有效；正文仅 \`--content "$(cat 文件)"\` 且开头不得含 YAML frontmatter
- 知识 frontmatter 已废弃 \`status\` 字段：读取端不依赖它，桌面/CLI 保存时会主动清掉旧值；审核状态只看 \`reviewStatus\`
- 托管开启后：\`create/update\` 入队并输出 \`queued <kind>/<name>/<ts>\`，线上不变；\`review approve\` 才落盘 + 提交（每次通过 = 该资产一条 commit）；\`delete\`/\`rename\`/\`domain update\` 被拒绝
- 工作流图编辑分两段：草稿期命令不入队，\`save\`/\`import\` 才提交；草稿在 \`.ocean/reviewDraft/workflows/<name>.json\`，不进 git；草稿与线上无内容变更时 \`save\`/\`import\` 同样不入队（输出「与线上无差异，未入队」）
- 无内容变更（剥离审核字段后与线上一致）的保存一律不入队：输出「与线上无差异，未入队」，线上与队列都不动；仅改审核字段的保存也按无差异处理
- 托管态下 \`workflow save\` 必须通过图校验（空图/缺 start/缺 end/孤立节点/决策分支未连全/不可达节点），失败保留草稿
- ocean knowledge domain: domain 即知识所在文件夹（相对 .ocean/knowledges），create/update 知识时自动写入 YAML 头 domain 字段；\`domain list\` 树形表格展示全部 domain 层级（名称列含树形前缀，不含知识卡片，JSON 为完整路径数组）、\`domain list <name>\` 仅列其直接子 domain（表格显示名称本身，JSON 为完整路径数组，不递归）、\`domain create <name>\` 建文件夹、\`domain search <keyword>\` 匹配名称、\`domain update <old> <new>\` 重命名并同步下属知识 domain 字段
- ocean task create/update/context save: 任务内容与上下文内容仅能用 \`--content "$(cat 文件)"\` 传入（禁用 --content-file / stdin，正文开头不得包含 YAML frontmatter）
- ocean task update: \`--content\`/\`--handler\`/\`--related-codebases\`/\`--tags\`/\`--related\` 未提供则保留原值；显式清空用 \`--no-handler\`/\`--no-related-codebases\`/\`--no-tags\`/\`--no-related\`/\`--no-workflow\`/\`--no-workflow-instance\`（数组 flag 逗号分隔，如 \`--related-codebases Ocean,pi-agent\`；代码库名必须是当前项目 \`.ocean/codebases/\` 下真实存在的，否则报错 exit 2）
- ocean task 状态机（仅前进，终态锁定）: 等待处理 → 处理中 → 已完成|已取消；等待处理也可直接进终态；等待处理 → 处理中 必须已有处理人（本次 \`--handler\` 指定即自动流转，无需再加 \`--status\`）
- ocean task 检索分工: \`list --keyword\` 只搜摘要字段（同桌面端），正文/上下文正文检索用 \`search\`
- 版本对比分工：\`ocean review diff\` 看「待审快照 vs 线上」（时间戳参数），\`ocean diff <kind> <name> --from <ref>\` 看「两个已通过版本之间」（git ref 参数，只读历史）
- 保存时从正文重算并覆盖主 Markdown frontmatter 的 \`reference\`；审核通过前再次校验，声明与正文解析集合不一致则拒绝通过
- \`review init\` / \`review sync\` 生成 reference 时逐项处理，单项失败跳过并报告，不阻断整体
- 引用索引只收六类设计资产之间可解析的 \`[[...]]\`：\`@\` 插入的裸反引号不计入；库引用、\`codebases\`、工作流局部节点、生成的 \`INDEX.md\` 不计入
- \`ocean workflow doctor\` 检查 11 项完整性（非空/起始/结束/出边/入边/孤立/分支/可达/边引用/文件引用/decision 判断内容完整性）
- agents/skills 固定存于 \`.ocean/agents\`、\`.ocean/skills\`，不随资产来源设置变化。
`
