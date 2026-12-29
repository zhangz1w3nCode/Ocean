/**
 * 审核字段剥离（纯文本，零 node 依赖）。
 *
 * 单独成文件的唯一理由：**渲染进程**也要用同一份实现（审核弹窗把 oldValue/newValue 交给
 * react-diff-viewer 前要先剥字段），而 `review-diff.ts` 已经带上 fs / git 依赖（`ocean diff` 要读
 * git 历史），不能进浏览器构建。放在这里，渲染进程与 CLI 仍然是同一份剥字段逻辑，不是两套。
 *
 * 约定：本文件只能 import 纯字符串工具（frontmatter-patch / review-frontmatter），
 * 一旦引入 fs / child_process / electron，浏览器构建就会坏。
 */
import { splitFrontmatter } from './frontmatter-patch'
import { setFrontmatterFields } from './review-frontmatter'

// 审核流程自己写入的字段：它们的 pending → approved 变化是噪声，不是待审内容
// （approver 是 PR4 审批人溯源新增的审核字段，同样不该出现在 diff / 无差异判定里）
export const REVIEW_FIELDS = ['reviewStatus', 'reviewedAt', 'reviewReason', 'approver'] as const

// 提示文案（stdout 之外单独一行，不混进 diff 正文）
export const REVIEW_FIELDS_NOTE = '已忽略审核字段（reviewStatus / reviewedAt / reviewReason / approver）'

const REVIEW_FIELD_LINE_RE = new RegExp(`^(?:${REVIEW_FIELDS.join('|')})\\s*:`)

/**
 * 「通过会删除这些文件」的提示文案（CLI 文本与桌面提示块共用这一句，不搞两套口径）。
 *
 * 为什么必须区分 stale：删除清单是按**当前线上**算出来的（快照之外、已跟踪的文本文件），
 * 但基线已过时的条目连通过都过不了（后端基线闸直接拒绝），它的删除只可能在 `--force` 强过时发生。
 * 用同一句「本次通过会删除」就是在暗示「点通过就会删」，与事实相反。
 */
export function deletedFilesSummary(count: number, stale = false): string {
  return stale
    ? `该条目已过时，通过会被拒绝；若用 --force 强制通过，将删除 ${count} 个文件（已跟踪、不在快照内）`
    : `本次通过会删除 ${count} 个文件（已跟踪、不在快照内）`
}

/**
 * 只剥掉 frontmatter 里的审核字段（reviewStatus / reviewedAt / reviewReason），其余字节原样保留。
 *
 * 为什么不整段剥 frontmatter：`description` / `tags` / `summary` 这类真实元信息变更会被一起藏掉，
 * 届时 diff 显示「无内容变化」，审核者会以为没改过 —— 那是错误信息。
 * 只剥审核字段既能消掉 pending → approved 的噪声，又不掩盖真实元信息修改。
 *
 * 无 frontmatter、或 frontmatter 里没有审核字段时是**恒等函数**（不重写文件，不做行尾归一）。
 */
export function stripReviewFields(raw: string): string {
  const text = String(raw ?? '')
  const parts = splitFrontmatter(text)
  if (!parts.hasFrontmatter) return text
  const hasReviewField = parts.fields.split(/\r?\n/).some((line) => REVIEW_FIELD_LINE_RE.test(line))
  if (!hasReviewField) return text
  const patch: Record<string, undefined> = {}
  for (const field of REVIEW_FIELDS) patch[field] = undefined
  const stripped = setFrontmatterFields(text, patch)
  const after = splitFrontmatter(stripped)
  // 审核字段是 frontmatter 仅有的内容时，空壳 `---\n\n---` 也一起去掉，避免留下假差异
  if (after.hasFrontmatter && after.fields.trim() === '') return after.body
  return stripped
}
