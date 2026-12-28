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

---

# 补测：新增 4 条端到端用例（2026-12-29，PR #153 验收）

执行日期：2026-12-29。worktree：PR #153 head `7fcc1de`（`feat/asset-reference-init-card`，stacked on #146）。
独立端口 Vite **5581** / CDP **10081**；临时 `HOME=/tmp/ref-card-153-e2e/home`、每场景独立 userData
`/tmp/ref-card-153-e2e/udata-*`；fixture 在 `/tmp/ref-card-153-e2e/c1|c2|c3`，用 `ocean review init` 建托管。

### 复现要点（本次环境补充）

- 窗口必须 `osascript` 置前；此外 DevTools 会以独立窗口抢焦点，导致主 renderer `visibilityState=hidden`，
  framer-motion 的 `AnimatePresence mode="wait"` 卡在退场、二级页不挂载。E2E 里先 `GET /json/close/<devtools-id>`
  关掉 DevTools，并注入 `requestAnimationFrame -> setTimeout` 垫片后再操作，页面切换才稳定前进。
- reference-init IPC 很快（≈百毫秒），正常点击即可等到「运行中 → 已完成/失败」。

## 用例 1：连续两次运行（幂等）

- fixture `c1`：4 个已通过资产（alpha/beta/delta/gamma） + 两个磁盘新增、未提交的 zeta1/zeta2（均引用 beta）。
- 第一次「初始化引用」完成：徽标「已完成」，四指标 **已一致 4 / 新增待审 2 / 已在队列 0 / 失败 0**。
- 克隆第一次完成后的同状态副本 `c1-golden`，再点第二次「初始化引用」：
  - 徽标仍「已完成」；四指标 **4 / 0 / 2 / 0**，即 `新增待审=0`、`已在队列(2)=第一次入队数(2)`。
  - 同一状态副本执行 `ocean reference init --json`（`--root c1-golden`）：`upToDate 4, queued 0, pendingExists 2, failed 0`，
    与卡片第二次结果逐项一致。
- 落盘：`.ocean/setting/general.json` 的 `reference.index.counts` 两次分别为 `{4,2,0,0}`、`{4,0,2,0}`，`lastRunAt` 更新。
- 截图：`screenshots/reference-init-card/case1-empty-zh.png`、`case1-run1-done-zh.png`、`case1-run2-done-zh.png`。

## 用例 2：失败后原地重试到成功

- fixture `c2`：4 个已通过资产 + 磁盘新增 `nodes/broken.md`，正文含未闭合 `[[`。
- 第一次「初始化引用」：徽标「失败」，四指标 **4 / 0 / 0 / 1**，错误摘要
  ``无法解析的 WikiLink：[[`nodes/beta.md`。``（`general.json.reference.index.counts={4,0,0,1}`）。
- 修正正文为 `[[`nodes/beta.md`]]`，用 CLI `ocean reference init`（入队）→ `ocean review approve nodes broken <ts>`
  提交到托管 HEAD；`ocean review status --json` 显示 `pendingReviews 0, syncState synced`（托管一致）。
- 原地再点「初始化引用」：徽标变「已完成」，失败摘要消失，四指标 **5 / 0 / 0 / 0**；
  同项目 `ocean reference init --json` 对账同为 `5 / 0 / 0 / 0`。
- 截图：`screenshots/reference-init-card/case2-failed-zh.png`、`case2-retry-done-zh.png`。

## 用例 3：整机重启持久化

- fixture `c3`：同 `c1` 底座（4 已通过 + zeta1/zeta2 新增）。首次「初始化引用」完成：徽标「已完成」，
  上次运行 `2026-12-29 00:23`，四指标 **4 / 2 / 0 / 0**。
- 按端口精确结束本次 Electron（`lsof -tiTCP:10081` → kill），用**同一 userData + 同一 HOME + 同一 fixture**
  重新启动；再次进「资产 · 设置」（不跑任何运行）。
- 重启后：徽标「已完成」、上次运行时间相同、四指标 **4 / 2 / 0 / 0**，与重启前逐项一致；
  `.ocean/setting/general.json` 的 `reference.index`（`lastRunAt=2026-12-28T16:23:28.940Z`, counts 4/2/0/0）未变。
- 截图：`screenshots/reference-init-card/case3-before-restart-zh.png`、`case3-after-restart-zh.png`（两图逐字节一致）。

## 用例 4：运行时切语言

先给出**真实结论**（不是假设）：

- 本分支（#146 基座）**没有**应用内「设置 → 通用 → 语言」控件。`src/components/settings/GeneralSettings.tsx`
  只有 ocean-cli 安装 / skill / 网页端访问；`src/components/settings/OtherSettings.tsx` 明写「后续将支持外观、语言、快捷键」。
  `main`（32ca307）同样没有语言控件；`react-i18next` 的 `LanguageSettingRow`（方案 A 分段控件）只存在于 i18n 分支，
  #153 基座不含该基建。证据截图：`screenshots/reference-init-card/case4-settings-general-no-language-control.png`。
- 卡片本身只读 `<项目>/.ocean/setting/general.json` 的 `language`，在**挂载时**决定文案，不订阅实时变更。

在当前分支上，用卡片真实消费的设置项 `language` 验证语言切换（不重启应用）：

- 卡片挂载（中文，已完成 4/2/0/0）；通过应用自身 `save-general-settings` IPC 写入 `language:"en-US"`（保留 `reference.index`）。
  - 不重载：卡片仍为中文（`hasCjk=true`）——证实无实时订阅、需要重载/重挂载。
  - 整页重载（**同一 Electron 进程 pid 4774，不重启应用**）后再进「资产 · 设置」：卡片全英文——
    标题 `Reference index`、副标题英文、徽标 `Complete`、四指标 `Up to date / New for review / Already queued / Failed`、
    按钮 `Initialize references` / `Open review queue`、底部提示英文；卡片 `innerText` **无任何 CJK（hasCjk=false）**。
- 写回 `language:"zh-CN"` 并再次重载（同 pid 4774）：卡片恢复全中文（`引用索引`/`已完成`/`已一致` 等，`hasCjk=true`），四指标不变。
- 截图：`screenshots/reference-init-card/case4-en-remount.png`（英文零 CJK）、`case4-zh-back.png`（切回中文）。

状态：卡片级语言切换 **通过**（EN 零 CJK、切回中文、全程同一进程不重启，需重载/重挂载才生效）；
字面要求的「应用内 设置 → 通用 → 语言」入口在本分支 **不存在**（属未合入的 i18n 功能），记为真实差异项。

## 单测与构建（本次）

- `pnpm exec vitest run`：**106 文件 / 1110 用例全绿**。
  - 注：首轮曾在「Electron + Vite 同时在跑」时出现 2 个环境性失败：`cli-install.test.ts` 的 2.5s 计时用例
    （实测 2690ms，属负载抖动）、`review-noop-save.test.ts` 依赖仓库内被 gitignore 的
    `.ocean/skills/ocean-cli/SKILL.md`（新 worktree 缺该本地文件）。停掉 e2e 进程并补齐该 gitignore 夹具后，
    全量重跑 106/1110 全绿；两处均非代码回归。
- `pnpm exec tsc --noEmit`（渲染端）退出码 0；`pnpm exec tsc -p electron/tsconfig.json --noEmit`（Electron）退出码 0。
- `pnpm build`（tsc + vite build）退出码 0（仅有既有 chunk 体积提示）。

## 新增用例结论汇总

| 用例 | 结果 | 关键证据 |
| --- | --- | --- |
| 1 连续两次运行 | 通过 | 4/2/0/0 → 4/0/2/0；`pendingExists=2=run1.queued`；同状态副本 CLI 一致 |
| 2 失败后重试成功 | 通过 | 4/0/0/1（失败摘要）→ 修后 5/0/0/0；`review approve` 后 pendingReviews 0 |
| 3 整机重启持久化 | 通过 | 杀进程重启（同 userData/HOME），徽标/时间/四指标逐项一致 |
| 4 运行时切语言 | 卡片级通过，UI 入口缺失 | EN `innerText` 零 CJK、同 pid 重载生效；本分支无 设置→通用→语言 控件 |

## A–F 现有覆盖本轮复核（2026-12-29，与新增用例同一边界）

- A 空态：空项目卡片「待运行 / 上次运行 从未运行 / 0/0/0/0」（`screenshots/reference-init-card/case1-empty-zh.png`）。
- B 运行中→完成（与 CLI 对账）：case2 观察到「待运行 → 运行中 → 失败」；case1 两次「已完成」且与同状态副本
  `ocean reference init --json` 逐项一致。
- C 失败态（畸形 `[[`）：case2 失败 4/0/0/1 + 错误摘要（`case2-failed-zh.png`）。
- D 审核跳转：点「查看审核队列」→ 一级「审核」/ 二级「审核管理」，筛选「待审」，列出本轮入队的 zeta1/zeta2
  （`caseD-review-jump-zh.png`）。
- E 英文零中文：英文卡片标题/副标题/徽标/四指标/按钮/底部提示全英文，`innerText` 无 CJK（`case4-en-remount.png`）。
- F 未托管：`.ocean/nodes` 存在但 `.ocean/.git` 不存在 → 徽标「失败」+“尚未开启资产托管（.ocean/.git 不存在）…”，
  四指标 0/0/0/0、上次运行「从未运行」，页面不崩溃（`caseF-unmanaged-zh.png`）。

结论：A–F 现有覆盖与新增 4 条本轮均已复核；其中用例 4 的应用内语言入口缺失已如上单列。
