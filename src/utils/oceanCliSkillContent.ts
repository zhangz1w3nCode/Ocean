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
| \`ocean review approve <type> <name> <timestamp> --by <by> [--message <text>] [--force] [--allow-self-approve]\` | 落盘 + 一条提交 + 删队列快照；\`--by <by>\` 必填（\`human[:name]\` 或 \`agent:<id>\`，缺失/格式非法 exit 2），提交写 \`Reviewed-by: <by>\`、资产 frontmatter 写 \`approver\`；快照来源写 \`Source: <kind>:<ref> (actor: ...)\`，历史快照没有来源视为 legacy（允许通过但告警 + \`Source: legacy:unknown\`，不卡死队列）；来源 actor 与 \`--by\` 相同为自批，默认拒绝（exit 1），\`--allow-self-approve\` 才放行并写 \`Self-approved: true\`；另默认拒绝两类拦截：（a）用旧快照覆盖更新的待审（b）**快照基线已落后于线上**；\`--force\` 放行并列出实际放过的项 |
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

智能体存于 \`.ocean/agents/<name>.md\`（同一份 md 承载 pi / claude / codex 三侧配置，读到哪些字段取决于 \`ocean setting source\`：pi 侧只看 pi 块，claude 侧只看 claude 块，codex 侧只看 codex 块）。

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

### 评估强度（eval strength）：资产后验强度账本

强度事件追加到 \`.ocean/eval/strength.jsonl\`（append-only），不改资产 frontmatter，也不改任何资产文件。配置在 \`.ocean/setting/eval.json\`（不存在时用内置默认值）。

| 命令 | 作用 |
|------|------|
| \`ocean eval strength record <kind>/<name> --event <create\|agree\|edit\|disagree> [--id <id>] [--commit <sha>] [--actor human\|agent:<id>] [--note <text>] [--json]\` | 追加一条强度事件；默认 create +2 / agree +1 / edit +1 / disagree -1；活跃条目满 maxEntries 时 agree / disagree 记 listFullPenalty（默认 -3） |
| \`ocean eval strength list [--json]\` | 列出各资产的 score / 事件数 / status（active / retired） |
| \`ocean eval strength show <kind>/<name> [--json]\` | 查看单个资产的分值与全部事件 |

- 同一 \`--id\` 幂等：重复 id 不重复计分；省略 \`--id\` 自动生成
- \`score <= retireThreshold\`（默认 0）只输出 retired 退役建议，不删除、不修改资产文件
- \`record\` 只写账本；\`review approve\` / \`reject\` 不会自动记分（避免隐式副作用）

### 配置

| 命令 | 作用 |
|------|------|
| \`ocean setting source\` | 查询当前资产来源（pi、claude 或 codex） |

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

// 英文版：命令、flag、路径、JSON 字段与 zh 完全一致，只有说明文字翻译成英文。
// 结构一致性由 oceanCliSkillContent.test.ts 的双语对照用例守住（命令集合、小节齐全、无中文残留）。
export const SKILL_CONTENT_EN = `---
name: ocean-cli
description: Ocean App CLI. Use the ocean CLI to operate every asset managed by Ocean (resources, knowledge, tasks, skills, nodes, workflows, and more). Triggers: run workflow, execute workflow, ocean command, operate skill, create node, task management
---

# ocean-cli

## Commands

### Review and hosting (review): the gate for every asset write

Once hosting is enabled (\`.ocean/.git\`, default branch \`ocean-assets\`): **create/update are always queued first**, and the live side keeps the approved version; only \`approve\` writes to disk and creates one commit for that asset. Queue snapshots live under \`.ocean/reviewQueue/<kind>/<name>/<millisecond timestamp>/\`.

| Command | Purpose |
|---------|---------|
| \`ocean review status [--json]\` | Whether hosting is enabled, the hosting branch, pending count, uncommitted change count, first-sync state (\`syncState\` / \`syncBranch\`) |
| \`ocean review init\` | Enable hosting: \`git init\` + allowlist \`.gitignore\` + baseline commit of existing assets; writes the baseline commit hash and branch to \`.ocean/review-git.json\` (\`initialCommit\` / \`branch\`) |
| \`ocean review branch <name>\` | Switch the hosting branch (creates it if missing; history is kept, the repository is not rebuilt) |
| \`ocean review list [--status pending\\|approved\\|rejected] [--type <kind>] [--json]\` | Pending/rejected entries read from the queue; approved entries read from git log |
| \`ocean review show <type> <name> <timestamp> [--diff] [--json]\` | Show the files and main-file content of one pending entry; \`--diff\` appends a per-file comparison against the approved live version (same output as \`review diff\`, exposed as a JSON field with \`--json\`); \`--json\` always includes \`stale\` / \`deletedFiles\` / \`skippedPruneFiles\` (empty arrays when there is nothing) |
| \`ocean review diff <type> <name> <timestamp> [--context N] [--json]\` | Per-file unified diff of the pending snapshot vs the approved live version (\`@@\` hunks, context defaults to 3); \`--json\` outputs \`{ success, stale, files: [{ relPath, binary, adds, dels, diff }], note?, deletedFiles? }\` |
| \`ocean review approve <type> <name> <timestamp> --by <by> [--message <text>] [--force] [--allow-self-approve]\` | Write to disk + one commit + delete the queue snapshot; \`--by <by>\` is required (\`human[:name]\` or \`agent:<id>\`; missing/invalid exits 2), written as the commit trailer \`Reviewed-by: <by>\` and as \`approver\` in the asset frontmatter; the snapshot source becomes \`Source: <kind>:<ref> (actor: ...)\`; snapshots without a source are treated as legacy (allowed with a warning and \`Source: legacy:unknown\`, so the existing queue is not blocked); when the source actor equals \`--by\` it is self-approval, rejected by default (exit 1) unless \`--allow-self-approve\` is given, which writes \`Self-approved: true\`; two guards are also rejected by default: (a) overwriting a newer pending entry with an older snapshot, (b) **the snapshot baseline is behind the live version**; \`--force\` lets them through and lists exactly which guards were bypassed |
| \`ocean review reject <type> <name> <timestamp> --reason <text>\` | Reason is required; only the queue snapshot changes (\`reviewStatus: rejected\`), neither the live side nor git is touched |
| \`ocean review sync [--apply] [--json]\` | One-shot asset sync: adopt existing assets under \`.ocean/\` (untracked + with uncommitted changes) as "approved" and commit them in one go (skipping per-entry review), filling in missing review markers; guarded by the **first-sync gate** (no repeated commits once synced); dry-run by default and prints the current state and plan, only \`--apply\` writes and commits (when already synced it prints "already synced" and writes nothing); \`--json\` outputs the full plan/result structure (including \`syncState\` / \`syncBranch\` / \`syncInitialCommit\` / \`syncTip\`) |

Conventions:
- **Live / approved = the hosting branch HEAD**: queuing no longer requires a clean worktree (manual edits to tracked files and untracked files do not block queuing); review diff / details / unchanged checks always read the HEAD tree, never the worktree; for update commands the existing content baseline prefers HEAD (falling back to disk when HEAD has nothing, so newly copied assets that were never approved still work); \`review approve\` first reverts manual changes to that asset's scope in HEAD, then writes the snapshot and commits (untracked manual files inside that asset are left untouched and not committed)
- Under hosting, \`create/update\` prints \`queued <kind>/<name>/<timestamp>\` and **the live file stays unchanged**; without hosting it writes to disk immediately
- **No content change means no queue entry**: under hosting, if the submitted content — after stripping the review fields (\`reviewStatus\` / \`reviewedAt\` / \`reviewReason\`) — is identical file by file to the approved live version, no snapshot is created and **nothing is queued**; it prints "no diff from live, not queued" (\`--json\` returns \`{ action: "unchanged", kind, name }\` without a timestamp); **saves that only change review fields count as no content change as well**. Workflow drafts \`save\` / \`import\` follow the same rule
- Under hosting, \`delete\` / workflow \`rename\` / knowledge \`domain update\` are always rejected (the queue model has no direct-write escape hatch)
- One asset may have several pending entries; they are approved in timestamp order, and **a later approval overwrites an earlier one** (out-of-order approval is rejected unless \`--force\` is used)
- Diff rules for \`review diff\` / \`review show --diff\`: only **review fields are stripped** (\`reviewStatus\` / \`reviewedAt\` / \`reviewReason\`); real metadata changes such as \`description\` / \`tags\` remain visible (stderr prints one line when fields were stripped); binary files are only marked, never diffed; a file missing from the live side (a newly created asset) is compared against empty content; when there is no visible difference it prints "no content change (review fields only)", and multi-file assets are split into \`=== <relPath> ===\` sections
- **Files removed by an approval must be visible**: for directory assets, text files that are "inside the snapshot scope in HEAD but not in the snapshot" (i.e. deleted by the author in the draft) are deleted on approval, but review details, \`review show --diff\` / \`review diff\` and \`review approve\` all list them before/after the fact (JSON field \`deletedFiles\`); HEAD text files outside the snapshot scope (such as \`skills/<name>/**/instance/**\`) are always kept and explained in the details (JSON field \`skippedPruneFiles\`); untracked manual files in the worktree are not in HEAD and are neither deleted nor listed (treated as unseen); HEAD binary files are left untouched and never become deletion candidates (listed separately under \`binaryFiles\`)
- **The deletion list is computed against the current live side and does not mean "clicking approve will delete them"**: when an entry is \`stale\` (baseline behind), approval is rejected by the backend and deletion only happens with \`--force\`; in that case the message is "this entry is stale, approval will be rejected; forcing with \`--force\` will delete N files" rather than "this approval deletes N files". Entries that can be approved normally still report "this approval deletes N files"
- **One-shot sync (\`review sync\`)**: normalization (adding \`reviewStatus\` / \`reviewedAt\`) only applies to text main files inside the six asset folders and inside the snapshot scope (\`isSnapshotRelPath\`) (\`<kind>/<name>.md\`, \`skills/<name>/SKILL.md\`, \`workflows/<name>/WORKFLOW.md\`); **binary/non-UTF-8 files are committed as-is without review markers** (content untouched, listed separately under \`binaryFiles\`); instance segments / \`.git\` directories / \`.DS_Store\` / \`.review.json\` / files outside the snapshot scope are **not written, not staged and not deleted**, and count as \`skipped\` (\`skippedCounts\` breaks them down by reason: \`instance\` / \`git-dir\` / \`ds-store\` / \`review-meta\` / \`outside-snapshot\`); review markers use the same field set as \`approve\` (\`approvedContent()\`), and files already \`approved\` with a \`reviewedAt\` are left untouched (idempotent); the commit message is \`chore(review): sync N assets\` (body lists details per type); **the review queue is never touched** (only the affected stale pending count \`stalePending\` is reported, entries are neither deleted nor rewritten), and neither are \`.ocean/.gitignore\` / \`review-git.json\`; with no changes it prints "assets are already up to date, nothing to sync" and does not create an empty commit; not hosted / repository unavailable / nested legacy \`.git\` fail immediately with a non-zero exit code
- **First-sync gate (one-shot sync is only available once per branch)**: \`.ocean/review-git.json\` (a local file, not tracked by git) records the hosting branch \`branch\` selected in settings and the initialization commit \`initialCommit\` (the baseline commit hash of \`review init\`); the single rule is: take the tip of the configured branch \`refs/heads/<branch>\` (not whatever HEAD happens to be checked out) and compare it with \`initialCommit\` — equal, or the branch has no commits yet → \`first\` (sync allowed); different → \`synced\` (first sync already done). If \`initialCommit\` is missing in an old project, fall back to that branch's root commit (\`git rev-list --max-parents=0 refs/heads/<branch>\`); not hosted → \`unmanaged\`; repository unavailable / git failure → \`error\`. When \`synced\`, the desktop "Sync assets" button shows "Synced" and is disabled, CLI \`review sync --apply\` writes nothing, creates no commit and prints "already synced" (exit code 0), and core \`applyAssetSync\` returns \`changed: false, alreadySynced: true\`; dry-run still lists the plan and reports the state. Switching branches is judged by the new branch's tip: a new branch cut from the initial commit is still \`first\`, a new branch cut from a synced commit is \`synced\`
- Every \`review list --json\` entry carries \`stale\`: \`true\` when the live baseline at queue time (\`baseRef\`) differs from the current HEAD (list/details mark it "stale", approval is rejected unless \`--force\` is used); \`review show --json\` / \`review diff --json\` carry the same \`stale\` (same judgment), and \`review approve --json\` additionally carries \`deletedFiles\` / \`skippedPruneFiles\` plus, when \`--force\` takes effect, \`forced: true\` and \`forcedOverrides\` (the guards actually bypassed, such as "a newer pending snapshot exists for the same asset …" and "the snapshot baseline is behind the live version")

### Version comparison (diff): approved versions only, unrelated to the review queue

\`ocean diff\` compares **two "approved" commits of the same asset**: it only reads \`.ocean/.git\` history — not the worktree, not the review queue.

| Command | Purpose |
|---------|---------|
| \`ocean diff <kind> <name> --from <ref> [--to <ref>] [--context N] [--json]\` | Per-file unified diff between two approved versions; \`--from\` is required, \`--to\` defaults to \`HEAD\` |

- \`<kind>\`: nodes / resources / agents / knowledges / skills / workflows; \`<ref>\`: short SHA / \`HEAD\` / \`HEAD~2\` / tag
- Text output is split into \`=== <relPath> (<status>) ===\` sections (\`M\` modified / \`A\` added / \`D\` deleted), each followed by the \`@@\` unified diff; with no differences at all it prints "the two versions have no content differences"
- \`--json\` outputs \`{ success, from, to, files: [{ relPath, status, binary, adds, dels, diff }], note? }\` (\`from\` / \`to\` are the resolved full SHAs); on failure \`{ success: false, error }\` with a non-zero exit code
- Directory assets (skills / workflows) are compared file by file without the runtime \`instance/\` tree; text is compared after stripping review fields (two versions that differ only in \`reviewStatus\` / \`reviewedAt\` are not a content difference, stderr prints one line); binary files are only marked \`binary: true\` and produce no diff
- Not hosted → "version history requires asset hosting to be enabled"; invalid ref → states explicitly whether \`--from\` or \`--to\` is at fault; asset missing from both versions → error suggesting \`ocean review list --status approved\` to find approved assets

**Division of labor with \`ocean review diff\` (do not mix them up)**

| | What is compared | Parameters | What is read |
|---|---|---|---|
| \`ocean review diff <type> <name> <timestamp>\` | The **pending snapshot** in the review queue vs live (HEAD) | timestamp | Queue snapshot + HEAD tree |
| \`ocean diff <kind> <name> --from <ref>\` | **Between two approved versions** | git ref | git history (committed trees) |

Use case: "what did this pending change alter" → \`review diff\`; "what changed from the previous version to this one" → \`ocean diff --from <old ref>\`.

### References (reference): the reference graph of the six asset kinds

\`ocean reference\` reads the live \`.ocean/\` (the current disk content) every time, fully rescanning without caching; the graph is computed by core. References are declared in each asset's main Markdown YAML frontmatter: \`reference: [{ type, name, relation? }]\`. \`type\` + \`name\` identify the target asset and \`relation\` is an optional relation label.

Path examples: \`\`[[\`path\`]]\`\` / \`\`[[\`path\`|label]]\`\`; only resolvable \`[[...]]\` links between the six asset kinds enter the reference graph.

| Command | Purpose |
|---------|---------|
| \`ocean reference in <kind>/<name>\` | Inbound (reverse edges): which assets point to this asset |
| \`ocean reference out <kind>/<name>\` | Outbound (forward edges): which assets this asset points to |
| \`ocean reference impact <kind>/<name> [--depth n]\` | Reverse transitive closure impact; scans design assets only, excluding workflow instances |
| \`ocean reference graph [--center <kind>/<name>] [--depth n] [--format json\\|dot\\|mermaid]\` | Reference graph; \`json\` is core's \`{ nodes, edges }\`, while \`dot\` / \`mermaid\` only reformat it. Without \`--center\` the full graph is printed and passing \`--depth\` alone is a usage error (exit 2); with \`--center\` an undirected local subgraph (in + out edges) is printed and \`--depth\` defaults to \`reference.graphDepth\` (default 1) |
| \`ocean reference init [--json]\` | Backfill references for existing assets into the review queue: uses the hosting branch HEAD as the baseline (disk only for brand-new assets); if the rewritten main document (after stripping review fields) is byte-identical to live, skip it; hosted projects only (run \`ocean review init\` first if unhosted); idempotent (a second run adds nothing) |
| \`ocean reference doctor [--json]\` | Self-check; dangling targets are errors (exit 1); ambiguous names, malformed \`[[\`, and legacy prefixes are warnings |

Write entry point: \`--reference <kind>:<name>[:<label>]\`, repeatable. It is a validation parameter: the target set (\`kind\` + \`name\`) must exactly match what the body \`[[...]]\` links resolve to — a link in the body missing from the parameters, or a parameter missing from the body, is an error (exit 2), and a failed validation writes nothing and does not modify the body. \`label\` does not participate in the set comparison; when present it overrides the stored \`relation\` for that target (a body \`|old\` becomes \`relation: new\`; a body without a label gets the CLI label).

| Asset | \`--reference\` usage for create / update |
|-------|-------------------------------------------|
| Nodes | \`ocean node create <name> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean node update <name> ... [--reference <kind>:<name>[:<label>]]...\` |
| Resources | \`ocean resource create <name> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean resource update <name> ... [--reference <kind>:<name>[:<label>]]...\` |
| Knowledge | \`ocean knowledge create <path> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean knowledge update <path> ... [--reference <kind>:<name>[:<label>]]...\` |
| Agents | \`ocean agent create <name> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean agent update <name> ... [--reference <kind>:<name>[:<label>]]...\` |
| Skills | \`ocean skill create <name> ... [--reference <kind>:<name>[:<label>]]...\` / \`ocean skill update <name> ... [--reference <kind>:<name>[:<label>]]...\` |
| Workflows | \`ocean workflow save <name> ... [--reference <kind>:<name>[:<label>]]...\` (workflows have no regular create/update write path; \`save\` is the only commit entry point) |

### Workflows

| Command | Purpose | Requires --instance |
|---------|---------|:---:|
| \`ocean workflow list\` | List available workflows | No |
| \`ocean workflow instance <name>\` | Create a workflow instance and return the instance-id | Returns id |
| \`ocean workflow instance list\` | List instances | No |
| \`ocean workflow next\` | Pull the next node content | Yes |
| \`ocean workflow complete\` | Submit artifacts and advance | Yes |
| \`ocean workflow fail\` | Mark as failed | Yes |
| \`ocean workflow choose\` | Choose a decision branch | Yes |
| \`ocean workflow status\` | Show progress | Yes |
| \`ocean workflow artifact list/view/search/timeline/diff\` | Artifact operations | Yes |
| \`ocean workflow context set/get\` | Context operations | Yes |

### Workflow design/drawing commands (draft → save, editing is never queued)

Same as the desktop app: **edits only touch the draft** (\`.ocean/reviewDraft/workflows/<name>.json\` plus \`nodes/*.md\` in the same directory) — nothing is written or queued; only \`save\` generates \`WORKFLOW.md\` + \`meta-data/flow.json\` and **queues once** (exactly one pending entry under hosting, written straight to disk otherwise).

When the draft has **no content change** compared with the approved live version (identical file by file after stripping review fields), \`save\` / \`import\` also **queue nothing**: it prints "no diff from live, not queued", the draft is deleted as usual, and neither the live side nor the queue changes (no \`review approve\` needed).

Draft phase (never queued):

| Command | Purpose |
|---------|---------|
| \`ocean workflow create <name> [--description <text>]\` | Create a draft (start + end + one edge), **nothing written to disk** |
| \`ocean workflow add-node <name> --type/--label/--node-ref/--content/--condition\` | Add a node; without a draft it is derived from the approved live version first |
| \`ocean workflow connect <name> --from <id> --to <id> [--branch <name>]\` | Connect nodes |
| \`ocean workflow add-branch <name> --node <id> --name <name>\` | Add a branch (a fallback "other" branch is appended automatically) |
| \`ocean workflow remove-node <name> --node <id>\` | Remove a node and its edges |
| \`ocean workflow disconnect <name> --from <id> --to <id> [--branch <name>]\` | Remove an edge |
| \`ocean workflow generate <name>\` | dagre auto-layout (draft only) |
| \`ocean workflow draft <name>\` | Show draft state (node/edge counts, baseCommit) |
| \`ocean workflow discard <name>\` | Discard the draft (live side untouched) |
| \`ocean workflow local-node list/read/create/update/delete <wf> [name]\` | Local node CRUD; under hosting only the draft changes and it is queued together with \`workflow save\` |

Commit:

| Command | Purpose |
|---------|---------|
| \`ocean workflow save <name> [--reference <kind>:<name>[:<label>]]...\` | **The only commit entry point for graph editing** (automation may use \`import\` directly): validate the draft → generate \`WORKFLOW.md\` + \`meta-data/flow.json\` + local nodes → queue once and delete the draft; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean workflow import <name> --graph-file <path> [--description <text>]\` | Import a whole graph and commit it directly in one go (no draft; for automation) |

Reads (read the draft when present, otherwise the approved live version): \`list-nodes\` / \`list-edges\` / \`read-flow\` / \`doctor\`; \`read\` reads the live \`WORKFLOW.md\`.

Other:

| Command | Purpose |
|---------|---------|
| \`ocean workflow list [--json]\` | Names with a draft get a \`*\` suffix; \`--json\` is \`{ name, draft, id }\` and \`id\` comes from \`WORKFLOW.md\` frontmatter |
| \`ocean workflow doctor <name> [--json]\` | Check workflow integrity (11 checks) |
| \`ocean workflow delete <name>\` | Delete a workflow (and its draft) |
| \`ocean workflow rename <old> <new>\` | Rename a workflow (the draft is renamed too) |
| \`ocean workflow migrate-legacy\` | Migrate an old single-file workflow (\`.ocean/workflows/<name>.md\`) into the folder layout (md kept as-is + \`meta-data/flow.json\` generated from frontmatter \`flowData\`) |

**Breaking change**: the old \`create → add-node → generate\` flow must end with \`ocean workflow save <name>\`, otherwise nothing is written or queued. The old flow queued on every step under hosting, and later commands still read the unchanged live graph (\`connect\` could not find nodes added by \`add-node\`, and \`generate\` overwrote and dropped earlier nodes) — with the draft phase only mutating memory/draft, that problem no longer exists.

### Node management

Nodes live in \`.ocean/nodes/<name>.md\` (frontmatter holds \`name\`/\`type\`/\`description\`; the body is the node content).

| Command | Purpose |
|---------|---------|
| \`ocean node list\` | List all nodes |
| \`ocean node read <name>\` | Read a node body |
| \`ocean node create <name> [--reference <kind>:<name>[:<label>]]...\` | Create a node; \`--type\` defaults to \`business\`, \`--description\` is optional; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean node update <name> [--reference <kind>:<name>[:<label>]]...\` | Update a node; the body is required (\`--content\`/\`--content-file\`/stdin, missing → exit 2), pass \`--no-content\` to keep the body when only changing \`--type\`/\`--description\`; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean node delete <name>\` | Delete the node file |

### Resource management

Resources live in \`.ocean/resources/<name>.md\` (frontmatter holds \`id\`/\`type\`/\`description\`; the body is the resource content).

| Command | Purpose |
|---------|---------|
| \`ocean resource list\` | List all resources |
| \`ocean resource read <name>\` | Read a resource body |
| \`ocean resource create <name> [--reference <kind>:<name>[:<label>]]...\` | Create a resource; \`--type\` defaults to \`rule\`, \`--description\` is optional; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean resource update <name> [--reference <kind>:<name>[:<label>]]...\` | Update a resource; body rules are the same as nodes (missing body → error, \`--no-content\` keeps it); repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean resource delete <name>\` | Delete the resource file |

### Knowledge management

Knowledge lives in \`.ocean/knowledges/<path>.md\` (subdirectories are domains, written into the YAML header automatically). **Live means approved**: no \`status\` filtering is applied and review state is only expressed by \`reviewStatus\` (pending/rejected in the queue, approved on approval). Cards in hidden directories (such as \`.raw/\`) are not listed by \`list\` but can still be read by path with \`read\`.

| Command | Purpose |
|---------|---------|
| \`ocean knowledge list\` | List all knowledge |
| \`ocean knowledge read <path>\` | Read a knowledge body (\`<path>\` is relative to \`.ocean/knowledges/\`, e.g. \`project/xxx.md\`) |
| \`ocean knowledge create <path> [--reference <kind>:<name>[:<label>]]...\` | Create knowledge; \`--summary\` and \`--tags\` are required and must not be empty; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean knowledge update <path> [--reference <kind>:<name>[:<label>]]...\` | Update knowledge; all three fields are optional and keep their previous values when omitted; without a body the existing body is kept; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean knowledge delete <path>\` | Delete knowledge |
| \`ocean knowledge search <keyword>\` | Search **all live knowledge** (no status filtering) and return no full text; \`--top\` (default 5) / \`--context\` (default 2) |
| \`ocean knowledge domain list [name]\` / \`create <name>\` / \`search <keyword>\` / \`update <old> <new>\` | List / create / search / rename domain folders (renaming also refreshes the domain field of every knowledge under it) |

### Agent management

Agents live in \`.ocean/agents/<name>.md\` (one md file holds the pi / claude / codex sides; which fields are read depends on \`ocean setting source\`: the pi side only reads the pi block, the claude side only the claude block, the codex side only the codex block).

| Command | Purpose |
|---------|---------|
| \`ocean agent list\` | List all agents |
| \`ocean agent read <name>\` | Read an agent (common \`name\`/\`description\`/body + fields specific to the current source side) |
| \`ocean agent create <name> [--reference <kind>:<name>[:<label>]]...\` | Create an agent; \`--model\` depends on the source: the claude side defaults to \`haiku\`, the pi side writes no \`model\` field when unspecified (provider/model form), and the codex side also has no default and stores the model name directly. \`--system-prompt-mode\`/\`--color\`/\`--tools\`/\`--inherit-project-context\`/\`--inherit-skills\` only apply to pi/claude; codex supports \`--description\`, \`--model\` and the body; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean agent update <name> [--reference <kind>:<name>[:<label>]]...\` | Update an agent; body rules are the same as nodes (missing body → error, \`--no-content\` keeps it); an empty \`--description\` does not overwrite the previous description, and an empty \`--model\` does not overwrite the previous model; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean agent delete <name>\` | Delete the agent file |

### Skill management

Skills live in \`.ocean/skills/<name>/\` (\`SKILL.md\` plus the \`scripts/\`, \`references/\`, \`examples/\` subdirectories, all created together).

| Command | Purpose |
|---------|---------|
| \`ocean skill list\` | List all skills |
| \`ocean skill read <name>\` | Read a skill body (without frontmatter) |
| \`ocean skill create <name> [--reference <kind>:<name>[:<label>]]...\` | Create a skill; \`--description\` is required; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean skill update <name> [--reference <kind>:<name>[:<label>]]...\` | Update a skill; body rules are the same as nodes (missing body → error, \`--no-content\` keeps it); \`--description\` is optional and an empty value does not overwrite the previous description; repeatable \`--reference\` validates the body's reference set and overrides relation |
| \`ocean skill delete <name>\` | Delete the skill directory (including every subdirectory) |

### Codebase management

Codebases live in \`.ocean/codebases/<name>/README.md\` (legal \`--related-codebases\` values can only come from here).

| Command | Purpose |
|---------|---------|
| \`ocean codebases list\` | List all codebases |
| \`ocean codebases search <keyword>\` | Search codebase README content |
| \`ocean codebases create <name>\` | Create a codebase, one of three ways: \`--url\` clone / \`--from-local\` copy a local directory / blank project by default; \`--description\` is optional |
| \`ocean codebases update <name>\` | Update the codebase README content |
| \`ocean codebases delete <name>\` | Delete a codebase |

### Task management

Tasks live in \`.ocean/tasks/\` (same storage and state machine as the desktop task library; date directories \`.ocean/tasks/{YYYY-MM-DD}/\` are not tasks).

| Command | Purpose |
|---------|---------|
| \`ocean task list\` | List tasks (newest update first; \`--status\` filters exactly, \`--keyword\` matches name/assignee/codebase/tag/status substrings, same semantics as desktop) |
| \`ocean task search <keyword>\` | Full-text search of task bodies and context bodies (\`--top N\`/\`--context N\`/\`--status\`; hits include position and line numbers) |
| \`ocean task read <name>\` | Read a task (metadata + body + context topics + event count) |
| \`ocean task create <name>\` | Create a task (initial status "pending") |
| \`ocean task update <name>\` | Update a task (including status transitions; omitted fields keep their previous values) |
| \`ocean task context list/read/save <name>\` | Task contexts (save overwrites by name) |
| \`ocean task trace <name>\` | Timeline event stream (within one update, field-change events precede the status-change event) |

### Eval posterior strength (eval strength): asset strength ledger

Strength events are appended to \`.ocean/eval/strength.jsonl\` (append-only); asset frontmatter and every asset file are left untouched. Configuration lives in \`.ocean/setting/eval.json\` (built-in defaults when absent).

| Command | Purpose |
|---------|---------|
| \`ocean eval strength record <kind>/<name> --event <create\|agree\|edit\|disagree> [--id <id>] [--commit <sha>] [--actor human\|agent:<id>] [--note <text>] [--json]\` | Append one strength event; defaults create +2 / agree +1 / edit +1 / disagree -1; when active entries reach maxEntries, agree / disagree use listFullPenalty (default -3) |
| \`ocean eval strength list [--json]\` | List each asset score / event count / status (active / retired) |
| \`ocean eval strength show <kind>/<name> [--json]\` | Show one asset score and full event history |

- The same \`--id\` is idempotent (a repeated id never double-counts); omitting \`--id\` generates one
- \`score <= retireThreshold\` (default 0) only yields a retired recommendation; no asset file is deleted or modified
- \`record\` only appends to the ledger; \`review approve\` / \`reject\` never auto-score (no implicit side effects)

### Configuration

| Command | Purpose |
|---------|---------|
| \`ocean setting source\` | Show the current asset source (pi, claude or codex) |

## Agent loop

1. Create assets: \`ocean skill/agent/resource/knowledge/node create\` (under hosting, create/update only queue and print \`queued <kind>/<name>/<timestamp>\`; \`ocean review approve <kind> <name> <timestamp>\` is required to write to disk; when there is no content change it prints "no diff from live, not queued" and needs no approve)
2. Compose a workflow (draft → save): \`ocean workflow create\` -> \`add-node\` -> \`connect\` -> \`add-branch\` -> \`doctor\` -> \`generate\` -> **\`save\`**; under hosting, \`save\` still needs \`ocean review approve workflows <name> <timestamp>\` to write to disk (when the draft has no content change, \`save\` queues nothing and prints "no diff from live, not queued", no approve needed)
3. Instantiate and execute: \`ocean workflow instance <name>\` -> \`next\` -> \`complete\`/\`choose\`/\`fail\` loop
4. Inspect: \`ocean workflow status\` + \`artifact list/view/diff/timeline\`
5. Iterate: \`ocean node/knowledge update\` + \`workflow remove-node/disconnect/add-node/connect\` (draft edits) -> \`doctor\` -> \`generate\` -> **\`save\`** -> \`review approve\` -> re-instantiate

## Key conventions

- Global flag: \`--root <path>\` overrides the project root
- Content input, pick one: \`--content "short content"\` / \`--content-file <path>\` / stdin (exception: ocean knowledge and ocean task do not support this)
- Updating node/resource/agent/skill requires a body (missing → exit 2); to change metadata only, pass \`--no-content\` explicitly (it takes precedence over \`--content\`); \`--description\` omitted or empty keeps the previous description
- ocean knowledge create: \`--summary\` and \`--tags\` are required and must not be empty; the body can only be passed with \`--content "$(cat file)"\` and must not start with YAML frontmatter
- ocean knowledge update: \`--content\`/\`--summary\`/\`--tags\` are all optional (omitted keeps the previous value) and at least one must be valid; the body can only be passed with \`--content "$(cat file)"\` and must not start with YAML frontmatter
- The knowledge frontmatter \`status\` field is deprecated: readers do not depend on it and desktop/CLI saves actively clear old values; review state is only \`reviewStatus\`
- With hosting on: \`create/update\` queue and print \`queued <kind>/<name>/<ts>\`, the live side is unchanged; only \`review approve\` writes and commits (each approval = one commit for that asset); \`delete\`/\`rename\`/\`domain update\` are rejected
- Workflow graph editing has two phases: draft commands are never queued, only \`save\`/\`import\` commit; the draft lives in \`.ocean/reviewDraft/workflows/<name>.json\` and is not tracked by git; when the draft has no content change, \`save\`/\`import\` also queue nothing (prints "no diff from live, not queued")
- Saves with no content change (identical to live after stripping review fields) are never queued: they print "no diff from live, not queued" and neither the live side nor the queue changes; saves that only change review fields are treated the same way
- Under hosting, \`workflow save\` must pass graph validation (empty graph / missing start / missing end / isolated node / unconnected decision branch / unreachable node); on failure the draft is kept
- ocean knowledge domain: a domain is the folder a knowledge lives in (relative to .ocean/knowledges); create/update writes the domain field into the YAML header automatically; \`domain list\` renders the whole domain hierarchy as a tree table (the name column includes tree prefixes, knowledge cards are excluded, JSON is an array of full paths), \`domain list <name>\` lists only its direct child domains (the table shows the name itself, JSON is an array of full paths, not recursive), \`domain create <name>\` creates a folder, \`domain search <keyword>\` matches names, \`domain update <old> <new>\` renames it and refreshes the domain field of every knowledge under it
- ocean task create/update/context save: task content and context content can only be passed with \`--content "$(cat file)"\` (--content-file / stdin are rejected, and the body must not start with YAML frontmatter)
- ocean task update: omitted \`--content\`/\`--handler\`/\`--related-codebases\`/\`--tags\`/\`--related\` keep their previous values; clear them explicitly with \`--no-handler\`/\`--no-related-codebases\`/\`--no-tags\`/\`--no-related\`/\`--no-workflow\`/\`--no-workflow-instance\` (array flags are comma-separated, e.g. \`--related-codebases Ocean,pi-agent\`; codebase names must exist under the current project's \`.ocean/codebases/\`, otherwise exit 2)
- ocean task state machine (forward only, terminal states locked): pending → in progress → completed|cancelled; pending may also jump straight to a terminal state; pending → in progress requires an assignee (passing \`--handler\` in this update transitions automatically, no \`--status\` needed)
- ocean task search split: \`list --keyword\` only searches summary fields (same as desktop), use \`search\` for bodies/context bodies
- Version comparison split: \`ocean review diff\` compares "pending snapshot vs live" (timestamp parameter), \`ocean diff <kind> <name> --from <ref>\` compares "two approved versions" (git ref parameter, history only)
- On save the main Markdown frontmatter \`reference\` is recomputed from the body and overwritten; it is validated again before approval and approval is rejected if the declarations do not match the parsed body set
- \`review init\` / \`review sync\` generate references item by item: a single failure is skipped and reported without blocking the whole run
- The reference index only collects resolvable \`[[...]]\` links between the six design asset kinds: bare backticks inserted by \`@\` do not count; library references, \`codebases\`, workflow local nodes and generated \`INDEX.md\` do not count
- \`ocean workflow doctor\` runs 11 integrity checks (non-empty / start / end / out-edges / in-edges / isolated / branches / reachability / edge refs / file refs / decision condition completeness)
- agents/skills always live in \`.ocean/agents\` and \`.ocean/skills\` and do not follow the asset-root setting.
`

export type OceanCliSkillLanguage = 'zh-CN' | 'en-US'

/** 安装/生成时按项目语言选内容：en-US 用英文版，其余（含 zh-CN）保持中文原文。 */
export const getOceanCliSkillContent = (language: string): string =>
  language === 'en-US' ? SKILL_CONTENT_EN : SKILL_CONTENT
