# 资产设置 · 引用索引卡片 E2E（reference-init）

执行日期：2026-12-28。分支：`feat/asset-reference-init-card`（base = `zhangz1w3nCode/feat-ocean-reference-init`）。

## 环境

- Electron 40（`electron/launch.cjs`），Vite dev server 独立端口 **5561**，CDP 独立端口 **10061**。
- 每个场景独立临时 userData（`/tmp/ref-index-card-e2e/udata-*`），并把 `HOME` 指到 `/tmp/ref-index-card-e2e/home`，
  避免 IPC 里 `set-project-path → ~/.ocean/cli-root` 写穿真实用户目录。
- fixture 全部在 `/tmp/ref-index-card-e2e/` 下，用 `ocean review init` 建 `.ocean/.git`，
  资产正文引用统一写成 `[[`kind/name.md`]]`（无 backtick 的 `[[name]]` 只接受存量技能/流程裸名）。
- Electron 窗口在后台/被遮挡时 renderer 是 `visibilityState=hidden`，framer-motion 的 rAF 会停摆，
  页面切换动画卡在初始 opacity；E2E 里用 `osascript` 把窗口置前后再操作。

## fixture

| 名称 | 内容 | 期望 |
| --- | --- | --- |
| `pA` | `review init` 基线后未运行过；无 `general.json` | 空态卡片：待运行 / 从未运行 / 四指标 0 |
| `pB` | alpha/beta/delta/gamma 已归一化并提交到 HEAD；zeta 先入队后再改正文；epsilon 为磁盘新增 | upToDate 4 / queued 1 / pendingExists 1 / failed 0 |
| `pC` | 基线 + `nodes/broken.md` 正文含未闭合 `[[` | upToDate 4 / failed 1 + 错误摘要 |
| `pE` | 基线 + `general.json` 的 `language: "en-US"` | 卡片全英文，无 CJK |
| `pF` | 有 `.ocean/nodes` 但没有 `.ocean/.git`（未托管） | 入口失败：失败徽标 + “尚未开启资产托管”摘要，不崩溃 |

## 结果

### A 空态卡片

- 徽标「待运行」，状态行「上次运行 从未运行」，四指标 0/0/0/0，主按钮「初始化引用」可点。
- 截图：`screenshots/reference-init-card/A-empty-zh.png`

### B 初始化：运行中 → 完成，四指标与 CLI 一致

- 运行中（真实 IPC 延迟 5s 观察）：徽标「运行中」、灰色 spinner + 不确定进度条、主按钮禁用且文案「正在初始化…」。
- 完成：徽标「已完成」，四指标 **4 / 1 / 1 / 0**；同一状态副本跑 `ocean reference init --json`
  得到 `upToDate 4, queued 1, pendingExists 1, failed 0`（`total 6`），逐项一致。
- 落盘交叉验证：`.ocean/setting/general.json` 写入
  `reference.index = { lastRunAt, counts }`，`language` / `webServerEnabled` / `reference.graphDepth` 原样保留；
  `ocean review list` 显示 zeta、epsilon 两条 pending。
- 刷新后卡片仍显示「已完成」与上次运行时间、上次指标（挂载读取 `reference.index`）。
- 截图：`screenshots/reference-init-card/B-running-zh.png`、`B-done-zh.png`

### C 失败态（畸形 `[[`）

- 徽标「失败」，四指标 4 / 0 / 0 / 1，卡片底部白底细边错误行：`无法解析的 WikiLink：[[ 后面没有闭合。`
- 页面未崩溃，主按钮可再次点击；同 fixture 的 CLI 输出 `upToDate 4, failed 1` 与页面一致。
- 另测未托管项目（pF）：徽标「失败」+“尚未开启资产托管（.ocean/.git 不存在）…”摘要，不崩溃。
- 截图：`screenshots/reference-init-card/C-failed-zh.png`

### D 查看审核队列

- 点击「查看审核队列」→ 一级导航「审核」、二级「审核管理」，状态筛选为「待审」，列表就是本次入队的 zeta/epsilon。
- 截图：`screenshots/reference-init-card/D-review-pending-zh.png`

### E 英文模式零中文

- `general.json` 写 `language: "en-US"` 后卡片文案全英文（标题/副标题/徽标/上次运行/四指标/按钮/底部提示），
  卡片内 `innerText` 无 CJK；完成态徽标 `Complete`，指标 4/0/0/0。
- 未托管失败态在英文下显示 `Asset management is not enabled yet. Initialize asset management first.`，卡片内无 CJK。
- 截图：`screenshots/reference-init-card/E-empty-en.png`、`E-done-en.png`、`E-failed-en.png`

## 单测与构建

- `pnpm exec vitest run`：106 个测试文件 / 1110 个用例全绿（含新增 3 个测试文件：
  `electron/core/__tests__/reference-init-result.test.ts`、`src/utils/referenceIndex.test.ts`、
  `src/utils/referenceIndexRun.test.ts`）。
- `pnpm exec tsc --noEmit` 与 `pnpm exec tsc -p electron/tsconfig.json --noEmit` 均通过。
- `pnpm build`（tsc + vite build）通过。

## 复现要点

1. `pnpm build:electron`、`pnpm build:cli`，用 `electron/dist/cli/ocean` 造 fixture。
2. `vite --port 5561 --strictPort --host 127.0.0.1`；Electron 用 `VITE_DEV_SERVER_URL=http://127.0.0.1:5561`。
   （`localhost` 在 macOS 上可能先解析到 `::1` 导致 `ERR_CONNECTION_REFUSED`，用 `127.0.0.1`。）
3. Electron 必须把窗口置前（`osascript` 激活进程），否则页面切换动画不前进，落到卡片页不可达。
