// 审批人身份与变更来源（自我进化链路 · PR4：审核溯源与审批人，「人闸门」那块）。
//
// 两个正交概念，都不要和历史遗留的 QueueMeta.source（create/update，审核卡展示用）混在一起：
// - 审批人 approver：`--by <human[:name]|agent:<id>>`，CLI approve 必填，写进提交 trailer `Reviewed-by:`。
//   人和 Agent 过去共用同一套 git 身份，事后无法区分谁批的；这里把审批人显式落进提交与资产审核记录。
// - 来源 source：快照 metadata 里的 { kind: 'trace'|'instance'|'manual', ref, actor }，approve 时写进
//   提交 trailer `Source: <kind>:<ref> (actor: <actor>)`；没有来源的历史快照视为 legacy，写 `Source: legacy:unknown`。
//
// 本文件同时承载「会到达界面」的中文错误文案：文案放在 electron/core（被 i18n 主错误字典扫描），
// CLI 适配层 import 后包成 UsageError（exit 2），因此文案进入 i18n 字典而不是散落在被排除的 CLI 目录里。
//
// 约定：actor 与 --by 使用同一套 `human[:name]|agent:<id>` 记法，才能做「自批」判定（actor === --by）。

export type ReviewSourceKind = 'trace' | 'instance' | 'manual'
export const REVIEW_SOURCE_KINDS: readonly ReviewSourceKind[] = ['trace', 'instance', 'manual']

export interface ReviewSource {
  kind: ReviewSourceKind
  ref: string
  actor: string
  // 自我进化 promote 的溯源扩展：candidate / trace / anchor 三项与 ref/actor 一起落在
  // .review.json 的 provenance 里（旧调用方不带这些字段，读取时按 undefined 处理）。
  candidate_id?: string
  trace_id?: string
  anchor_id?: string
}

export type ReviewerKind = 'human' | 'agent'

export interface Reviewer {
  kind: ReviewerKind
  /** 展示用名字：human 为 human:name 里的 name（裸 human 为空串）；agent 为 id */
  name: string
  /** 校验通过后的原样字符串，写进 `Reviewed-by:` trailer */
  raw: string
}

// 会进入 i18n 主错误字典的文案（变量名带 message，extract-electron-error-strings 会归到 ipc-error）。
export const reviewerRequiredMessage = '审核通过必须提供 --by <human[:name]|agent:<id>> 指定审批人身份'
export const reviewerInvalidMessage = '审批人身份格式非法（要求 human[:name] 或 agent:<id>）'
export const selfApproveRejectedMessage = '不能批准自己产生的变更（来源 actor 与审批人相同）；确需批准请显式加 --allow-self-approve'
export const legacySourceMessage = '该待审快照没有来源记录，按 legacy 处理并写入 Source: legacy:unknown'
export const selfApproveOverrideMessage = '本次通过使用了 --allow-self-approve（自批逃生口），提交信息已写入 Self-approved: true'

export function isReviewSourceKind(value: unknown): value is ReviewSourceKind {
  return typeof value === 'string' && (REVIEW_SOURCE_KINDS as readonly string[]).includes(value)
}

/**
 * 归一化来源对象：kind 必须是 trace|instance|manual，ref 与 actor 都必须是非空字符串。
 * 任何一项不满足都返回 null（调用方按 legacy 处理）。
 */
export function normalizeReviewSource(value: unknown): ReviewSource | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const obj = value as Record<string, unknown>
  if (!isReviewSourceKind(obj.kind)) return null
  const ref = typeof obj.ref === 'string' ? obj.ref.trim() : ''
  const actor = typeof obj.actor === 'string' ? obj.actor.trim() : ''
  if (!ref || !actor) return null
  const source: ReviewSource = { kind: obj.kind, ref, actor }
  const optional = ['candidate_id', 'trace_id', 'anchor_id'] as const
  for (const key of optional) {
    const value = typeof obj[key] === 'string' ? (obj[key] as string).trim() : ''
    if (value) source[key] = value
  }
  return source
}

// agent id：非空、以字母数字开头，允许 . _ : @ / -（覆盖 codex-2 / claude:sonnet 之类）
const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/

/**
 * 解析审批人身份：
 * - `human`            合法
 * - `human:<name>`     合法（name 去空白后非空，不允许控制字符或再出现冒号）
 * - `agent:<id>`       合法（id 非空且满足 AGENT_ID_RE）
 * 其余一律非法（返回 null）。
 */
export function parseReviewer(raw: string): Reviewer | null {
  const value = String(raw ?? '').trim()
  if (!value) return null
  if (value === 'human') return { kind: 'human', name: '', raw: value }
  if (value.startsWith('human:')) {
    const name = value.slice('human:'.length).trim()
    if (!name || name.includes(':') || /[\u0000-\u001f]/.test(name)) return null
    return { kind: 'human', name, raw: value }
  }
  if (value.startsWith('agent:')) {
    const id = value.slice('agent:'.length).trim()
    if (!id || !AGENT_ID_RE.test(id)) return null
    return { kind: 'agent', name: id, raw: value }
  }
  return null
}

/** 展示用来源串：`trace:cand-xxx (actor: agent:codex)`；无来源返回 null（由调用方显示 legacy）。 */
export function describeReviewSource(source: ReviewSource | null | undefined): string | null {
  if (!source) return null
  return `${source.kind}:${source.ref} (actor: ${source.actor})`
}

export interface ApprovalCommitInput {
  /** 审批人原样串（human / human:name / agent:id）；GUI 旧路径可能没有时省略 */
  by?: string
  /** 快照来源；null 表示 legacy */
  source: ReviewSource | null
  /** 是否走了 --allow-self-approve 自批逃生口 */
  selfApproved: boolean
}

/**
 * 在用户/默认提交信息后面追加审批 trailer（固定顺序，便于人工与脚本核对）：
 *   Reviewed-by: <by>          —— 有审批人时
 *   Source: <kind>:<ref> (actor: <actor>)  —— 有来源时
 *   Source: legacy:unknown     —— 无来源（legacy）时
 *   Self-approved: true        —— 自批逃生口时
 */
export function approvalCommitMessage(base: string, input: ApprovalCommitInput): string {
  const trailers: string[] = []
  if (input.by) trailers.push(`Reviewed-by: ${input.by}`)
  if (input.source) {
    trailers.push(`Source: ${input.source.kind}:${input.source.ref} (actor: ${input.source.actor})`)
  } else {
    trailers.push('Source: legacy:unknown')
  }
  if (input.selfApproved) trailers.push('Self-approved: true')
  const body = String(base ?? '').trim()
  return trailers.length > 0 ? `${body}\n\n${trailers.join('\n')}` : body
}
