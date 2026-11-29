# 资产目录迁移说明

本版本把 Ocean 的八类资产目录从项目根搬到了 `.ocean/` 下，并去掉了点前缀。

## 这次改了什么

```
.knowledges    →  .ocean/knowledges
.nodes         →  .ocean/nodes
.tasks         →  .ocean/tasks
.workflows     →  .ocean/workflows
.resources     →  .ocean/resources
.codebases     →  .ocean/codebases
.pi/skills     →  .ocean/skills      （或 .claude/skills，取决于你的资产来源设置）
.pi/agents     →  .ocean/agents      （或 .claude/agents，同上）
```

## 升级时必须做的一件事

**代码不会自动搬迁数据。** 不搬的话，打开项目后所有资产列表都会显示为空。

⚠️ **执行前先备份**。下面的 `mv` 是破坏性操作。注意：`.pi/`、`.claude/`、`.knowledges/`、`.nodes/`、`.tasks/`、`.workflows/`、`.resources/` 都在 `.gitignore` 里，但 **`.codebases/` 不在**——如果你的 `.codebases` 里有被 git 跟踪的内容，`mv` 后 git 会看到一批删除记录，建议用 `git mv` 而非 `mv`，或先提交当前状态。

整体备份建议：

```bash
cp -R <你的项目根> <你的项目根>.backup-$(date +%Y%m%d)
```

然后在项目根执行（先确认路径正确再执行）：

```bash
cd <你的项目根>

mkdir -p .ocean

# 六类根目录资产
for d in knowledges nodes tasks workflows resources codebases; do
  if [ -d ".$d" ] && [ ! -e ".ocean/$d" ]; then
    mv ".$d" ".ocean/$d"
    echo "moved .$d -> .ocean/$d"
  elif [ -d ".$d" ]; then
    echo "跳过 .$d：.ocean/$d 已存在，请手动处理"
  fi
done

# skills / agents：正常情况下只会有一个来源（.pi 或 .claude）
for pair in "skills:.pi/skills:.claude/skills" "agents:.pi/agents:.claude/agents"; do
  kind="${pair%%:*}"
  rest="${pair#*:}"
  src_pi="${rest%%:*}"
  src_claude="${rest##*:}"

  if [ -e ".ocean/$kind" ]; then
    echo "跳过 $kind：.ocean/$kind 已存在，请手动处理"
    continue
  fi
  if [ -d "$src_pi" ]; then
    mv "$src_pi" ".ocean/$kind"
    echo "moved $src_pi -> .ocean/$kind"
    [ -d "$src_claude" ] && echo "注意：$src_claude 仍存在，请确认是否废弃"
  elif [ -d "$src_claude" ]; then
    mv "$src_claude" ".ocean/$kind"
    echo "moved $src_claude -> .ocean/$kind"
  fi
done
```

搬完后进入应用确认各类资产列表非空。命令行可用 `ocean workflow doctor <工作流名>` 检查单个工作流完整性（注意需要传工作流名），或 `ocean workflow list` 先看能否列出工作流。

## 不需要做的事（重要）

**文件内部的引用字符串一个字都不用改。**

- `flow.json` 里的 `nodeRefPath: ".nodes/xxx.md"` —— 保持原样
- 知识卡片里的 `[[.knowledges/xxx]]` —— 保持原样
- `.nodes` 里 `resource: [[`.resources/xxx.md`|标题]]` —— 保持原样
- 技能里的路径说明 —— 保持原样

Ocean 解析引用时会把带点（`.nodes/x`）和去点（`nodes/x`）两种写法都映射到 `.ocean/nodes/x`。这是本次迁移能不动存量数据的原因。

## Agent 侧的影响

- **通过 CLI 读取不受影响。** Agent 用 `ocean next`、`ocean workflow` 等命令读取节点内容时，CLI 内部已经接了路径映射，`nodeRefPath` 写带点还是去点都能正确解析。
- **直接按文本路径读文件需要注意。** 如果 agent 拿到一个路径字符串并在项目根直接 `cat` 它，需要是 `.ocean/` 开头的完整路径。新生成的工作流引用已经是这种形式。

## 这三个目录不动

`.timelines`、`.experiences`、`.worktrees` 不属于 Ocean 管理的资产，保持原位。

它们的读写方是技能脚本与 git 本身，不在本次迁移范围内。

## 验证

迁移后打开项目，逐项确认：

- 知识库、节点库、工作流、资源、代码库、任务列表非空
- 打开一个已有工作流，节点内容能正常显示
- 打开一个知识卡片，WikiLink 能正常识别

或执行：

```bash
ocean workflow doctor
```