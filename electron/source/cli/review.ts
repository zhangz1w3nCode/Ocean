// ocean review CLI 侧适配层：审核队列与本地托管（P1 内核 + CLI）。
// 入口负责参数解析与用法拦截（UsageError → exit 2），出口负责输出格式与退出码；
// 业务结果统一来自 core 的 { success } 契约，业务失败抛 Error（exit 1），由 main() 统一捕获。
import { ASSET_KINDS, type AssetKind, isAssetKind } from '../../core/review-paths'
import type { ReviewStatus } from '../../core/review-queue'
import { listQueue, readEntry } from '../../core/review-queue'
import {
  approveEntry,
  getEntryDetail,
  listApproved,
  rejectEntry,
  reviewEntryDiff,
  type ReviewEntryDiffResult,
} from '../../core/review-actions'
import { deletedFilesSummary } from '../../core/review-text'
import {
  type ReviewSource,
  describeReviewSource,
  parseReviewer,
  reviewerInvalidMessage,
  reviewerRequiredMessage,
} from '../../core/review-approver'
import {
  ensureGitignore,
  gitStatus,
  initReviewGit,
  readReviewConfig,
  setBranch,
  type EnsureGitignoreResult,
  type SyncGateState,
} from '../../core/review-git'
import {
  ASSET_SYNC_SKIP_LABELS,
  ASSET_SYNC_SKIP_REASONS,
  applyAssetSync,
  planAssetSync,
  type AssetSyncPlan,
  type AssetSyncResult,
} from '../../core/review-sync'
import {
  type CliArgs,
  contextFlag,
  kindArg,
  out,
  printAction,
  printDataTable,
  printJson,
  rawOut,
  requirePositional,
  strFlag,
  switchFlag,
  UsageError,
} from './common'

// 参数解析器（parseArgs）产出的形状：kind 落在 subcommand，其余位置参数落在 positional
type Args = CliArgs

const STATUSES: ReviewStatus[] = ['pending', 'approved', 'rejected']

// 来源列：有 provenance 显示 `kind:ref (actor: ...)`，没有则 legacy（历史快照允许缺来源，不能卡死队列）
function entrySourceLabel(entry: { provenance?: ReviewSource }): string {
  return describeReviewSource(entry.provenance) ?? 'legacy'
}

// 待审 vs 线上：文本输出（多文件按 === <relPath> === 分节）。
// review diff 与 review show --diff 共用这一份，不搞两套输出。
function printEntryDiff(res: ReviewEntryDiffResult): void {
  // 提示单独走 stderr：不污染可管道的 diff 正文
  if (res.note) process.stderr.write(`提示: ${res.note}\n`)
  const changed = res.files.filter((file) => !file.binary && file.diff)
  const binaries = res.files.filter((file) => file.binary).map((file) => file.relPath)
  const deleted = Array.isArray(res.deletedFiles) ? res.deletedFiles : []

  if (changed.length === 0) {
    rawOut(res.note ? '无内容变化（仅审核字段变化）' : '无内容变化')
  } else {
    // 单文件资产不节头：省掉一层噪音，直接给标准 unified diff
    const multi = res.files.length > 1
    changed.forEach((file, index) => {
      if (multi) {
        if (index > 0) rawOut('')
        rawOut(`=== ${file.relPath} ===`)
      }
      rawOut(file.diff.replace(/\n$/, ''))
    })
  }

  // 删除是集合差异，行级 diff 表达不出来：在 diff 后面单独列一行（P1-T3-1）。
  // 条目 stale（基线已落后）时通过会被后端拒绝，删除只会在 --force 强过时发生：
  // 文案必须带这个限定语，否则看起来像「点通过就会删」（而实际 exit 1）。
  if (deleted.length > 0) {
    if (changed.length > 0 || binaries.length > 0) rawOut('')
    rawOut(`${deletedFilesSummary(deleted.length, res.stale === true)}: ${deleted.join(', ')}`)
  }

  if (binaries.length > 0) {
    if (changed.length > 0) rawOut('')
    rawOut(`二进制文件（不参与 diff）: ${binaries.join(', ')}`)
  }
}

export function handleReview(root: string, args: Args): void {
  const cmd = args.subcommand
  const json = args.flags.json === true

  switch (cmd) {
    case 'list': {
      const statusFlag = strFlag('status', args) || 'pending'
      if (!STATUSES.includes(statusFlag as ReviewStatus)) {
        throw new UsageError(`--status 只接受 ${STATUSES.join(' | ')}`)
      }
      const status = statusFlag as ReviewStatus
      const typeFlag = strFlag('type', args)
      if (typeFlag && !isAssetKind(typeFlag)) {
        throw new UsageError(`未知资产类型: ${typeFlag}（可用：${ASSET_KINDS.join(' | ')}）`)
      }

      if (status === 'approved') {
        const commits = listApproved(root).filter((c) => !typeFlag || c.kind === typeFlag)
        if (json) {
          printJson(commits)
          break
        }
        printDataTable(
          ['提交', '类型', '资产', '时间', '审批人', '来源', '提交信息'],
          commits.map((c) => [c.hash, c.kind, c.name, c.date, c.approver || '-', c.source || 'legacy', c.message]),
        )
        break
      }

      const entries = listQueue(root, status).filter((e) => !typeFlag || e.kind === typeFlag)
      if (json) {
        printJson(entries)
        break
      }
      printDataTable(
        ['类型', '资产', '时间戳', '状态', '审批人', '来源', '拒绝原因'],
        entries.map((e) => [e.kind, e.name, e.timestamp, e.status, '-', entrySourceLabel(e), e.reviewReason || '-']),
      )
      break
    }

    case 'show': {
      const usage = 'ocean review show <type> <name> <timestamp> [--diff]'
      const kind = kindArg(args.positional[0], usage)
      const name = requirePositional(args, 1, '<name>', usage)
      const timestamp = requirePositional(args, 2, '<timestamp>', usage)
      // --diff：在同一份字段表后面追加与 `review diff` 完全相同的对比输出
      const withDiff = switchFlag('diff', args)
      // 无论是否 --diff 都校验 --context，避免「给了非法值却没报错」的不一致
      const context = contextFlag(args)
      const entry = readEntry(root, kind, name, timestamp)
      if (!entry) throw new Error(`待审条目不存在: ${kind}/${name}/${timestamp}`)
      const diff = withDiff ? reviewEntryDiff(root, kind, name, timestamp, { context }) : null
      if (diff && !diff.success) throw new Error(diff.error || '生成 diff 失败')
      if (json) {
        // stale / deletedFiles / skippedPruneFiles 与审核详情同一份判定（stale 与 review list --json 同源）：
        // 这三项过去只出现在文本输出里，脚本只能去解析人读的文本。
        // 详情只在这里取（文本输出不列删除清单），注意它与 --diff 各自取一次详情：CLI 单条，代价可忽略。
        const detail = getEntryDetail(root, kind, name, timestamp)
        if (!detail.success) throw new Error(detail.error || '读取审核详情失败')
        // --json 下 diff 作为 JSON 的一个字段（而不是追加文本），保证 stdout 仍是合法 JSON
        printJson({
          ...entry,
          stale: detail.stale === true,
          deletedFiles: Array.isArray(detail.deletedFiles) ? detail.deletedFiles : [],
          skippedPruneFiles: Array.isArray(detail.skippedPruneFiles) ? detail.skippedPruneFiles : [],
          ...(diff ? { diff } : {}),
        })
        break
      }
      printDataTable(['字段', '值'], [
        ['类型', entry.kind],
        ['资产', entry.name],
        ['时间戳', entry.timestamp],
        ['状态', entry.status],
        ['变更', entry.source === 'create' ? '新建' : '更新'],
        ['审批人', '-'],
        ['来源', entrySourceLabel(entry)],
        ['主文件', entry.primaryRelPath || '-'],
        ['拒绝原因', entry.reviewReason || '-'],
        ['文件', entry.files.map((f) => f.relPath).join(', ')],
      ])
      const primary = entry.files.find((f) => f.relPath === entry.primaryRelPath)
      if (primary) {
        rawOut('')
        out(primary.content)
      }
      if (diff) {
        rawOut('')
        printEntryDiff(diff)
      }
      break
    }

    case 'diff': {
      const usage = 'ocean review diff <type> <name> <timestamp> [--context N] [--json]'
      const kind = kindArg(args.positional[0], usage)
      const name = requirePositional(args, 1, '<name>', usage)
      const timestamp = requirePositional(args, 2, '<timestamp>', usage)
      const context = contextFlag(args)
      const res = reviewEntryDiff(root, kind, name, timestamp, { context })
      if (!res.success) throw new Error(res.error || '生成 diff 失败')
      if (json) {
        printJson(res)
        break
      }
      printEntryDiff(res)
      break
    }

    case 'approve': {
      const usage = 'ocean review approve <type> <name> <timestamp> --by <human[:name]|agent:<id>> [--message <text>] [--force] [--allow-self-approve]'
      const kind = kindArg(args.positional[0], usage)
      const name = requirePositional(args, 1, '<name>', usage)
      const timestamp = requirePositional(args, 2, '<timestamp>', usage)
      // --by 必填：人和 Agent 过去共用同一个 git 身份，审批人身份必须显式给出（缺失 → exit 2）
      const by = strFlag('by', args)
      if (!by) throw new UsageError(reviewerRequiredMessage)
      // 身份格式非法同样按用法错误处理（exit 2），文案来自 i18n 主错误字典
      if (!parseReviewer(by)) throw new UsageError(reviewerInvalidMessage)
      const message = strFlag('message', args)
      // --force：显式逃生口，可放过「同资产有更新的 pending 快照」与「快照基线已落后于线上」
      const force = args.flags.force === true
      // --allow-self-approve：自批逃生口；真正生效时提交里写 Self-approved: true 并在输出告警
      const allowSelfApprove = switchFlag('allow-self-approve', args)
      const res = approveEntry(root, kind, name, timestamp, { message, force, by, allowSelfApprove })
      if (!res.success) throw new Error(res.error || '审核通过失败')
      // 来源缺失（legacy）/ 自批逃生口的告警：必须让用户看到
      const warnings = Array.isArray(res.warnings) ? res.warnings : []
      // 快照之外不会被删的文件（未跟踪的手写文件、快照域之外的路径）一律保留；不说出来用户会以为它们被清理了
      const keptFiles = Array.isArray(res.skippedPruneFiles) ? res.skippedPruneFiles : []
      const keptNote = keptFiles.length > 0
        ? `${keptFiles.length} 个文件不在快照内，已保留（未删除、未提交）: ${keptFiles.join(', ')}`
        : ''
      // 本次通过实际删除了哪些文件：删除不可逆，必须可见（P1-T3-1）
      const deletedFiles = Array.isArray(res.deletedFiles) ? res.deletedFiles : []
      const deletedNote = deletedFiles.length > 0
        ? `本次通过删除了 ${deletedFiles.length} 个文件（已跟踪、不在快照内）: ${deletedFiles.join(', ')}`
        : ''
      // 强制通过必须在结果里标明（否则与普通通过不可区分）
      const overrides = Array.isArray(res.forcedOverrides) ? res.forcedOverrides : []
      const forcedNote = res.forced
        ? `本次通过使用了 --force（强制）${overrides.length > 0 ? `，放过的拦截: ${overrides.join('；')}` : ''}`
        : ''
      if (json) {
        if (keptNote) process.stderr.write(`提示: ${keptNote}\n`)
        if (deletedNote) process.stderr.write(`提示: ${deletedNote}\n`)
        if (forcedNote) process.stderr.write(`提示: ${forcedNote}\n`)
        for (const warning of warnings) process.stderr.write(`警告: ${warning}\n`)
        printJson({
          action: 'approved',
          kind,
          name,
          timestamp,
          hash: res.hash || null,
          message: res.message,
          approver: res.approver || null,
          source: res.source || null,
          ...(res.legacySource ? { legacySource: true } : {}),
          ...(res.selfApproved ? { selfApproved: true } : {}),
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(deletedFiles.length > 0 ? { deletedFiles } : {}),
          ...(keptFiles.length > 0 ? { skippedPruneFiles: keptFiles } : {}),
          ...(res.forced ? { forced: true } : {}),
          ...(overrides.length > 0 ? { forcedOverrides: overrides } : {}),
        })
        break
      }
      // 提交信息现在是「主标题 + trailer 多行」：表格里只放主标题，正文用 git log 查看
      const subject = (res.message || '-').split('\n')[0]
      printAction('approved', {
        hash: res.hash || '-',
        approver: res.approver || '-',
        source: res.legacySource ? 'legacy:unknown' : (res.source ? `${res.source.kind}:${res.source.ref}` : '-'),
        message: subject,
      })
      for (const warning of warnings) rawOut(`警告: ${warning}`)
      if (deletedNote) rawOut(`提示: ${deletedNote}`)
      if (keptNote) rawOut(`提示: ${keptNote}`)
      if (forcedNote) rawOut(`提示: ${forcedNote}`)
      break
    }

    case 'reject': {
      const kind = kindArg(args.positional[0], 'ocean review reject <type> <name> <timestamp> --reason "..."')
      const name = requirePositional(args, 1, '<name>', 'ocean review reject <type> <name> <timestamp> --reason "..."')
      const timestamp = requirePositional(args, 2, '<timestamp>', 'ocean review reject <type> <name> <timestamp> --reason "..."')
      const reason = strFlag('reason', args)
      if (!reason || !reason.trim()) {
        throw new UsageError('拒绝必须通过 --reason "..." 提供原因')
      }
      const res = rejectEntry(root, kind, name, timestamp, reason)
      if (!res.success) throw new Error(res.error || '审核拒绝失败')
      if (json) {
        printJson({ action: 'rejected', kind, name, timestamp, reason })
        break
      }
      printAction('rejected', { reason })
      break
    }

    case 'sync': {
      // 默认 dry-run：只跑 plan（纯读，不写盘、不提交）；--apply 才写盘 + 提交
      const apply = switchFlag('apply', args)
      if (!apply) {
        const plan = planAssetSync(root)
        if (!plan.success) throw new Error(plan.error || '生成同步计划失败')
        if (json) {
          printJson(plan)
          break
        }
        printSyncPlan(plan)
        break
      }
      const res = applyAssetSync(root)
      if (!res.success) throw new Error(res.error || '同步资产失败')
      if (json) {
        printJson(res)
        break
      }
      printSyncResult(res)
      break
    }

    case 'status': {
      const st = gitStatus(root)
      const pendingReviews = listQueue(root, 'pending').length
      const config = readReviewConfig(root)
      // 顺带幂等校验/升级 .ocean/.gitignore，并把「是否已升级 / 是否自定义」打出来
      const gitignore = ensureGitignore(root)
      if (json) {
        printJson({
          managed: st.managed,
          branch: st.branch,
          hasCommits: st.hasCommits,
          pendingCommits: st.uncommitted,
          pendingReviews,
          configBranch: config.branch,
          gitignore: gitignoreJson(gitignore),
          syncState: st.syncState,
          syncBranch: st.syncBranch,
          ...(st.syncError ? { syncError: st.syncError } : {}),
          ...(st.error ? { error: st.error } : {}),
        })
        break
      }
      printDataTable(['项', '值'], [
        ['资产托管', st.managed ? '已托管' : (st.error ? '托管仓库不可用' : '未托管')],
        ['托管分支', st.branch || '-'],
        ['同步状态', syncStateSummary(st.syncState, st.syncError)],
        ['已有提交', st.hasCommits ? '是' : '否'],
        ['未提交变更', String(st.uncommitted)],
        ['待审条数', String(pendingReviews)],
        ['gitignore', gitignoreSummary(gitignore)],
        ...(st.error ? [['错误', st.error] as string[]] : []),
      ])
      break
    }

    case 'init': {
      const res = initReviewGit(root)
      if (!res.success) throw new Error(res.error || '开启资产托管失败')
      const action = res.alreadyManaged ? 'already-managed' : 'initialized'
      if (json) {
        printJson({
          action,
          branch: res.branch,
          hasCommits: !!res.hasCommits,
          initialCommit: res.initialCommit ?? null,
          ...(res.gitignore ? { gitignore: gitignoreJson(res.gitignore) } : {}),
        })
        break
      }
      printAction(action, {
        branch: res.branch || '-',
        'has-commits': res.hasCommits ? 'true' : 'false',
        'initial-commit': res.initialCommit || '-',
        ...(res.gitignore ? { gitignore: gitignoreSummary(res.gitignore) } : {}),
      })
      break
    }

    case 'branch': {
      const branch = requirePositional(args, 0, '<name>', 'ocean review branch <name>')
      const res = setBranch(root, branch)
      if (!res.success) throw new Error(res.error || '切换托管分支失败')
      if (json) {
        printJson({ action: 'switched', branch })
        break
      }
      printAction('switched', { branch })
      break
    }

    default:
      throw new UsageError(`未知的 review 子命令: ${cmd}\n可用：list | show | diff | approve | reject | sync | status | init | branch`)
  }
}

// 被排除文件的计数摘要（桌面端与 CLI 同一份原因与措辞）
function skipSummary(counts: Record<string, number>): string {
  return ASSET_SYNC_SKIP_REASONS.map((reason) => `${ASSET_SYNC_SKIP_LABELS[reason]} ${counts[reason] ?? 0}`).join('、')
}

// 首次同步门禁的文本口径（与桌面端按钮状态同源：core getSyncGate）
function syncStateSummary(state: SyncGateState, error?: string): string {
  switch (state) {
    case 'first':
      return '第一次同步（可同步）'
    case 'synced':
      return '已同步（不会重复提交）'
    case 'unmanaged':
      return '未开启资产托管'
    default:
      return `同步状态校验失败${error ? `: ${error}` : ''}`
  }
}

// .ocean/.gitignore 幂等校验结果（status / init 共用）
function gitignoreSummary(res: EnsureGitignoreResult | undefined): string {
  if (!res) return '-'
  if (res.error) return `校验失败: ${res.error}`
  if (res.custom) {
    return res.hasEvalTasksWhitelist
      ? '含自定义规则（已手动放行 eval/tasks）'
      : '含自定义规则，未自动升级（请手动加入 !eval/tasks/**）'
  }
  if (res.updated) return '已升级（补入 !eval/tasks/**）'
  return '已是最新'
}

function gitignoreJson(res: EnsureGitignoreResult | undefined) {
  if (!res) return null
  return {
    updated: res.updated,
    custom: !!res.custom,
    hasEvalTasksWhitelist: res.hasEvalTasksWhitelist ?? false,
    ...(res.error ? { error: res.error } : {}),
  }
}

// 同步计划（dry-run）：按类型的文件数 / 将补齐审核标记的文件 / 被排除的文件 / 受影响的待审条目
function printSyncPlan(plan: AssetSyncPlan): void {
  rawOut(`同步状态: ${syncStateSummary(plan.syncState, plan.syncError)}（分支 ${plan.syncBranch}）`)
  rawOut('')
  const active = ASSET_KINDS.filter((kind) => plan.counts[kind].total > 0)
  if (active.length > 0) {
    printDataTable(
      ['类型', '总数', '新增', '修改', '规范化', '无变化'],
      active.map((kind) => {
        const c = plan.counts[kind]
        return [kind, String(c.total), String(c.untracked), String(c.modified), String(c.normalize), String(c.unchanged)]
      }),
    )
  } else {
    rawOut('（六类资产目录下没有可同步的文件）')
  }

  if (plan.normalizeFiles.length > 0) {
    rawOut('')
    rawOut(`将补齐审核标记的文件（${plan.normalizeFiles.length} 个）:`)
    for (const item of plan.normalizeFiles) rawOut(`  ${item.path}（${item.fields.join('、')}）`)
  }
  if (plan.untrackedFiles.length > 0) {
    rawOut('')
    rawOut(`将被采纳的新增文件（${plan.untrackedFiles.length} 个）:`)
    for (const p of plan.untrackedFiles) rawOut(`  ${p}`)
  }
  if (plan.modifiedFiles.length > 0) {
    rawOut('')
    rawOut(`已跟踪的改动文件（${plan.modifiedFiles.length} 个）:`)
    for (const p of plan.modifiedFiles) rawOut(`  ${p}`)
  }
  if (plan.binaryFiles.length > 0) {
    rawOut('')
    rawOut(`二进制/非 UTF-8 文件（不补审核标记，原样入库）（${plan.binaryFiles.length} 个）:`)
    for (const p of plan.binaryFiles) rawOut(`  ${p}`)
  }

  rawOut('')
  rawOut(`被排除的文件（不写、不 stage、不删除）: ${plan.skipped.length} 个（${skipSummary(plan.skippedCounts)}）`)
  for (const item of plan.skipped) rawOut(`  ${item.path}（${ASSET_SYNC_SKIP_LABELS[item.reason]}）`)

  rawOut('')
  rawOut(`受影响的过期待审条目: ${plan.stalePending} 条（只统计，不删除、不改写队列条目）`)
  if (!plan.hasChanges) {
    rawOut('资产已是最新，无需同步')
    return
  }
  if (plan.syncState === 'synced') {
    rawOut('提示: 当前分支已同步，--apply 不会重复提交（不写盘、不产生提交）')
    return
  }
  rawOut('提示: 以上为同步计划（未执行），加 --apply 执行')
}

// 同步结果（已执行）
function printSyncResult(res: AssetSyncResult): void {
  if (res.alreadySynced) {
    rawOut('同步状态: 已同步（不会重复提交；本次未写盘、未产生提交）')
    rawOut(`受影响的过期待审条目: ${res.stalePending} 条（只统计，不删除、不改写队列条目）`)
    if (res.skipped.length > 0) {
      rawOut(`被排除文件: ${res.skipped.length} 个（${skipSummary(res.skippedCounts)}）`)
      for (const item of res.skipped) rawOut(`  ${item.path}（${ASSET_SYNC_SKIP_LABELS[item.reason]}）`)
    }
    return
  }
  if (res.changed) {
    rawOut(`规范化文件: ${res.normalizedFiles.length} 个`)
    for (const p of res.normalizedFiles) rawOut(`  ${p}`)
    rawOut(`新增文件: ${res.addedFiles.length} 个`)
    for (const p of res.addedFiles) rawOut(`  ${p}`)
    rawOut(`修改文件: ${res.modifiedFiles.length} 个`)
    rawOut(`提交哈希: ${res.commitHash || '-'}`)
    rawOut(`提交信息: ${res.commitMessage || '-'}`)
    if (res.binaryFiles.length > 0) {
      rawOut(`原样入库的非文本文件（不补审核标记）: ${res.binaryFiles.length} 个`)
      for (const p of res.binaryFiles) rawOut(`  ${p}`)
    }
  } else {
    rawOut('资产已是最新，无需同步')
  }
  rawOut(`受影响的过期待审条目: ${res.stalePending} 条（只统计，不删除、不改写队列条目）`)
  if (res.skipped.length > 0) {
    rawOut(`被排除文件: ${res.skipped.length} 个（${skipSummary(res.skippedCounts)}）`)
    for (const item of res.skipped) rawOut(`  ${item.path}（${ASSET_SYNC_SKIP_LABELS[item.reason]}）`)
  }
}
