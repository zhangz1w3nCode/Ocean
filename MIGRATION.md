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

## 引用写法也要统一

**引用字符串里的点前缀也要去掉**，与目录名保持一致：

```
.nodes/xxx.md       →  nodes/xxx.md
.knowledges/xxx.md  →  knowledges/xxx.md
.resources/xxx.md   →  resources/xxx.md
```

**为什么要改**：Ocean 的解析器同时接受两种写法（`.nodes/x` 和 `nodes/x` 都映射到 `.ocean/nodes/x`），但两种写法并存会让数据产生歧义——看的人无法判断哪个是准的。统一成去点形式后，节点路径就是 `<资产类型>/<相对路径>`，只有一种读法。

**需要改的**：

- `flow.json` 里的 `nodeRefPath: ".nodes/xxx.md"` → `"nodes/xxx.md"`
- 知识卡片里的 `[[.knowledges/xxx]]` → `[[knowledges/xxx]]`
- `.nodes` 里 `resource: [[`.resources/xxx.md`|标题]]` → `resource: [[`resources/xxx.md`|标题]]`
- 技能里的路径说明 `.knowledges/xxx` → `knowledges/xxx`

**不需要改的**（历史存档，改了就失真）：

- `.ocean/workflows/*/instance/` 下的实例执行记录
- `.ocean/tasks/` 下的历史任务记录

这些是「当时发生的事实」，保持原样。解析器仍能读它们。

### 改写脚本

在项目根执行（**先备份**，见上一节）：

```bash
python3 - <<'SCRIPT'
import os, re, pathlib

# 只改活跃资产目录；instance 历史记录不动，tasks 目录整个跳过
TARGETS = ['.ocean/knowledges', '.ocean/nodes', '.ocean/resources',
           '.ocean/codebases', '.ocean/skills', '.ocean/agents', '.ocean/workflows']
PAT = re.compile(r'\.(knowledges|nodes|tasks|workflows|resources|codebases)/')

changed = 0
for base in TARGETS:
    if not os.path.isdir(base):
        continue
    for root, _, files in os.walk(base):
        rel = root.replace(os.sep, '/')
        if '/instance/' in rel:
            continue
        for name in files:
            if not name.endswith(('.md', '.json')):
                continue
            path = pathlib.Path(root, name)
            try:
                text = path.read_text(encoding='utf-8')
            except (UnicodeDecodeError, OSError):
                continue
            new = PAT.sub(r'\1/', text)
            if new != text:
                path.write_text(new, encoding='utf-8')
                changed += 1
                print('改写', path)
print('完成，共改写', changed, '个文件')
SCRIPT
```

脚本只做三件事：找 `.<资产类型>/`、去掉那个点、跳过 `/instance/`。不会碰 `.pi/`、`.claude/`、`.git/`、`.ocean/` 这些其他点目录。

**漏改也不会坏**：`resolveAssetRef` 继续兼容带点形式，所以即使某个文件被跳过，读取仍然正常。统一改写是为了消除歧义，不是修 bug。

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