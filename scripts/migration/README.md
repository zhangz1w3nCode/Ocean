# 资产目录迁移

把 Ocean 的八类资产目录从旧位置搬到 `.ocean/` 下，并把文件内的引用写法统一为去点形式。

**脚本主体：[`migrate.mjs`](./migrate.mjs)**

> 升级到采用 `.ocean/` 结构的版本后，代码不会自动搬迁数据。不迁移的话，打开项目后所有资产列表都会显示为空。

## 前置条件

**先备份整个项目目录。** 迁移会移动文件，虽然脚本本身不删除内容，但目录位置变化后回滚需要靠备份。

```bash
cp -R <你的项目根> <你的项目根>.backup-$(date +%Y%m%d)
```

`.pi/`、`.claude/`、`.knowledges/`、`.nodes/`、`.tasks/`、`.workflows/`、`.resources/` 一般都在 `.gitignore` 里，但 **`.codebases/` 不在**。如果你的 `.codebases` 里有被 git 跟踪的内容，迁移后 git 会看到一批删除记录——建议先提交当前状态。

## 用法

脚本默认是 **dry-run**，不加 `--apply` 只打印计划，不写盘。

```bash
# 1. 预览（建议先跑这个，确认计划符合预期）
node scripts/migration/migrate.mjs

# 2. 指定项目根
node scripts/migration/migrate.mjs --root /path/to/project

# 3. 实际执行
node scripts/migration/migrate.mjs --root /path/to/project --apply

# 4. 只搬目录、不改写文件内引用
node scripts/migration/migrate.mjs --apply --no-rewrite
```

| 参数 | 作用 |
|---|---|
| （无） | 预览，不写盘 |
| `--apply` | 实际执行迁移 |
| `--root <path>` | 项目根目录，默认为当前目录 |
| `--no-rewrite` | 只搬目录，跳过引用改写 |
| `-h` / `--help` | 显示帮助 |

## 搬迁映射

| 旧位置 | 新位置 |
|---|---|
| `.knowledges/` | `.ocean/knowledges/` |
| `.nodes/` | `.ocean/nodes/` |
| `.tasks/` | `.ocean/tasks/` |
| `.workflows/` | `.ocean/workflows/` |
| `.resources/` | `.ocean/resources/` |
| `.codebases/` | `.ocean/codebases/` |
| `.pi/skills/` 或 `.claude/skills/` | `.ocean/skills/` |
| `.pi/agents/` 或 `.claude/agents/` | `.ocean/agents/` |

`skills` / `agents` 曾按资产来源分放，正常情况下只会存在一份。若 `.pi` 与 `.claude` 下同时存在，脚本只搬第一份，另一份原地保留并给出提示——不会静默丢弃。

## 引用改写

改写只作用于 `.ocean/` 下的活跃资产，涉及 `.md` / `.mdx` / `.json` / `.yaml` / `.yml` / `.txt`：

| 改写前 | 改写后 |
|---|---|
| `.nodes/xxx.md` | `nodes/xxx.md` |
| `.knowledges/xxx.md` | `knowledges/xxx.md` |
| `.workflows/w/WORKFLOW.md` | `workflows/w/WORKFLOW.md` |
| `.pi/agents/xxx.md` | `agents/xxx.md` |
| `.claude/skills/x/SKILL.md` | `skills/x/SKILL.md` |

**为什么不只是「兼容就行」**：Ocean 的解析器同时接受带点和去点两种写法，两种都能读。但两种写法并存会让数据产生歧义——看的人无法判断哪个是准的。统一成去点形式后，节点路径就是 `<资产类型>/<相对路径>`，只有一种读法。

改写规则带 lookbehind 否定断言（`(?<![\w.\/])`），不会把 `src/nodes/x.ts`、`my-nodes/x.md` 这类普通路径误当成资产引用。

## 不改写的内容

以下属于「当时发生的事实」，改写会让它失真：

- `.ocean/workflows/*/instance/` —— 实例执行快照
- `.ocean/tasks/` —— 历史任务记录

这些地方的旧写法保持原样。解析器仍能读它们，只是不做统一。

`.timelines`、`.experiences`、`.worktrees` 不属于 Ocean 管理的资产，脚本完全不碰。

## 安全特性

- **默认 dry-run**：不加 `--apply` 绝不写盘
- **幂等**：目标已存在则跳过，重复执行安全（实测第二次执行 8 项全跳过、0 个文件改写）
- **不静默覆盖**：目标目录已存在时只警告，不合并、不删除
- **跨分区回退**：`rename` 遇 `EXDEV` 时自动改为复制后删除源
- **失败即停**：任一目录搬移失败立即报错退出，不继续后续操作

## 迁移后验证

```bash
# 资产能被列出
ocean node list
ocean knowledge list
ocean agent list
ocean workflow list

# 工作流节点引用可达（doctor 必须传工作流名）
ocean workflow doctor <工作流名>
```

再打开 Ocean 桌面端，逐项确认知识库、节点库、工作流、资源、代码库、任务列表非空，并打开一个已有工作流确认节点内容能正常显示。

## CLI 如何定位项目根

CLI 从**当前执行目录**向上找，第一个含 `.ocean/` 的目录即为项目根。`$HOME` 本身不算（那里的 `.ocean` 是全局配置目录，存放 `cli-root`）。

只有在当前目录和所有祖先目录都没有 `.ocean/` 时，才回退到桌面端记录的当前项目（`~/.ocean/cli-root`）。用 `--root <路径>` 可强制指定，跳过所有探测。

## 排查

| 现象 | 原因与处理 |
|---|---|
| 迁完列表仍为空 | 目标路径写错，或桌面端打开的是另一个项目。用 `--root` 指定确认 |
| `未找到 .ocean 目录` | 当前目录与祖先都没有 `.ocean/`，且无 `cli-root` 可回退。`cd` 到项目根或传 `--root` |
| doctor 报「节点文件缺失」 | 节点文件未搬或 `nodeRefPath` 指向不存在的位置。确认 `.ocean/nodes/` 下是否有对应文件 |
| 改写漏了某些文件 | 检查是否落在 `instance/` 或 `tasks/` 下（按设计跳过），或扩展名不在改写范围内 |