// ocean review CLI 侧适配层：审核队列与本地托管（P1 内核 + CLI）。
// 入口负责参数解析与用法拦截（UsageError → exit 2），出口负责输出格式与退出码；
// 业务结果统一来自 core 的 { success } 契约，业务失败抛 Error（exit 1），由 main() 统一捕获。
import { ASSET_KINDS, type AssetKind, isAssetKind } from '../../core/review-paths'
import type { ReviewStatus } from '../../core/review-queue'
import { listQueue, readEntry } from '../../core/review-queue'
import { approveEntry, listApproved, rejectEntry } from '../../core/review-actions'
import { gitStatus, initReviewGit, readReviewConfig, setBranch } from '../../core/review-git'
import { UsageError, out, printAction, printDataTable, printJson, rawOut } from './common'

type Args = {
  subcommand: string
  positional: string[]
  flags: Record<string, string | boolean>
}

const STATUSES: ReviewStatus[] = ['pending', 'approved', 'rejected']

// 标量 flag：值为布尔说明 flag 后面跟的是下一个 --flag（或值缺失），必须报错而不是静默忽略
function strFlag(key: string, args: Args): string | undefined {
  const v = args.flags[key]
  if (v === true) throw new UsageError(`--${key} 缺少值`)
  return typeof v === 'string' ? v : undefined
}

function kindArg(value: string | undefined, usage: string): AssetKind {
  if (!value) throw new UsageError(`缺少资产类型（${ASSET_KINDS.join(' | ')}）：${usage}`)
  if (!isAssetKind(value)) {
    throw new UsageError(`未知资产类型: ${value}（可用：${ASSET_KINDS.join(' | ')}）`)
  }
  return value
}

function requirePositional(args: Args, index: number, name: string, usage: string): string {
  const value = args.positional[index]
  if (!value) throw new UsageError(`缺少参数 ${name}：${usage}`)
  return value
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
          ['提交', '类型', '资产', '时间', '提交信息'],
          commits.map((c) => [c.hash, c.kind, c.name, c.date, c.message]),
        )
        break
      }

      const entries = listQueue(root, status).filter((e) => !typeFlag || e.kind === typeFlag)
      if (json) {
        printJson(entries)
        break
      }
      printDataTable(
        ['类型', '资产', '时间戳', '状态', '拒绝原因'],
        entries.map((e) => [e.kind, e.name, e.timestamp, e.status, e.reviewReason || '-']),
      )
      break
    }

    case 'show': {
      const kind = kindArg(args.positional[0], 'ocean review show <type> <name> <timestamp>')
      const name = requirePositional(args, 1, '<name>', 'ocean review show <type> <name> <timestamp>')
      const timestamp = requirePositional(args, 2, '<timestamp>', 'ocean review show <type> <name> <timestamp>')
      const entry = readEntry(root, kind, name, timestamp)
      if (!entry) throw new Error(`待审条目不存在: ${kind}/${name}/${timestamp}`)
      if (json) {
        printJson(entry)
        break
      }
      printDataTable(['字段', '值'], [
        ['类型', entry.kind],
        ['资产', entry.name],
        ['时间戳', entry.timestamp],
        ['状态', entry.status],
        ['来源', entry.source === 'create' ? '新建' : '更新'],
        ['主文件', entry.primaryRelPath || '-'],
        ['拒绝原因', entry.reviewReason || '-'],
        ['文件', entry.files.map((f) => f.relPath).join(', ')],
      ])
      const primary = entry.files.find((f) => f.relPath === entry.primaryRelPath)
      if (primary) {
        rawOut('')
        out(primary.content)
      }
      break
    }

    case 'approve': {
      const kind = kindArg(args.positional[0], 'ocean review approve <type> <name> <timestamp>')
      const name = requirePositional(args, 1, '<name>', 'ocean review approve <type> <name> <timestamp>')
      const timestamp = requirePositional(args, 2, '<timestamp>', 'ocean review approve <type> <name> <timestamp>')
      const message = strFlag('message', args)
      // --force：允许用旧快照覆盖同资产更新的 pending 快照（默认拒绝，避免静默回退）
      const force = args.flags.force === true
      const res = approveEntry(root, kind, name, timestamp, { message, force })
      if (!res.success) throw new Error(res.error || '审核通过失败')
      // 快照之外未跟踪的文件一律保留（不删）；不说出来用户会以为它们被一起清理掉了
      const keptFiles = Array.isArray(res.skippedPruneFiles) ? res.skippedPruneFiles : []
      const keptNote = keptFiles.length > 0
        ? `${keptFiles.length} 个未跟踪文件不在快照内，已保留（未删除、未提交）: ${keptFiles.join(', ')}`
        : ''
      if (json) {
        if (keptNote) process.stderr.write(`提示: ${keptNote}\n`)
        printJson({
          action: 'approved',
          kind,
          name,
          timestamp,
          hash: res.hash || null,
          message: res.message,
          ...(keptFiles.length > 0 ? { skippedPruneFiles: keptFiles } : {}),
        })
        break
      }
      printAction('approved', { hash: res.hash || '-', message: res.message || '-' })
      if (keptNote) rawOut(`提示: ${keptNote}`)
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

    case 'status': {
      const st = gitStatus(root)
      const pendingReviews = listQueue(root, 'pending').length
      const config = readReviewConfig(root)
      if (json) {
        printJson({
          managed: st.managed,
          branch: st.branch,
          hasCommits: st.hasCommits,
          pendingCommits: st.uncommitted,
          pendingReviews,
          configBranch: config.branch,
          ...(st.error ? { error: st.error } : {}),
        })
        break
      }
      printDataTable(['项', '值'], [
        ['资产托管', st.managed ? '已托管' : (st.error ? '托管仓库不可用' : '未托管')],
        ['托管分支', st.branch || '-'],
        ['已有提交', st.hasCommits ? '是' : '否'],
        ['未提交变更', String(st.uncommitted)],
        ['待审条数', String(pendingReviews)],
        ...(st.error ? [['错误', st.error] as string[]] : []),
      ])
      break
    }

    case 'init': {
      const res = initReviewGit(root)
      if (!res.success) throw new Error(res.error || '开启资产托管失败')
      const action = res.alreadyManaged ? 'already-managed' : 'initialized'
      if (json) {
        printJson({ action, branch: res.branch, hasCommits: !!res.hasCommits })
        break
      }
      printAction(action, { branch: res.branch || '-', 'has-commits': res.hasCommits ? 'true' : 'false' })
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
      throw new UsageError(`未知的 review 子命令: ${cmd}\n可用：list | show | approve | reject | status | init | branch`)
  }
}