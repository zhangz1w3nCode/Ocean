// Run candidate 落盘与查询（自我进化链路第 3 步：anchor → candidate）。
//
// 目录：<project>/.ocean/candidates/<candidate_id>.json
// 设计约束：
// - 一条候选一个 JSON 文件，tmp + rename 原子替换，不写数据库、不碰其它 .ocean 资产。
// - candidate_id 由 run_id + anchor_id + promptVersion 的哈希决定：同一输入重跑稳定覆写，
//   prompt 版本变化则生成新文件，保留旧版本便于对比。
// - 读取全部容错：坏文件跳过；单个候选损坏不会让 candidates 列表失败。
import * as fs from 'node:fs'
import * as path from 'node:path'
import { sha256 } from './run-record'
import { atomicWrite } from './run-store'

export const CANDIDATE_TYPES = [
  'rule',
  'knowledge',
  'skill',
  'resource',
  'node',
  'memory',
  'undetermined',
] as const
export type CandidateType = (typeof CANDIDATE_TYPES)[number]

export const CANDIDATE_STATUSES = ['proposed', 'discarded', 'promoted'] as const
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number]

/** 模型只填这些事实字段；类型由 run-extract 的固定规则计算。 */
export interface CandidateFlags {
  imperative: boolean
  has_reproduction: boolean
  has_steps: boolean
  has_tool_list: boolean
  has_io_contract: boolean
  is_task_state: boolean
  is_role_definition: boolean
}

/** 一致性守卫对 flag 的改写记录（目前仅 imperative 矛盾会触发）。 */
export interface FlagAdjustment {
  flag: keyof CandidateFlags
  from: boolean
  to: boolean
  reason: string
}

export interface RunCandidate {
  candidate_id: string
  run_id: string
  anchor_id: string
  type: CandidateType
  claim: string
  scope: string
  evidence: {
    /** 命中 evidence_quote 的事件 seq；discarded 且无法命中时为 null */
    seq: number | null
    quote: string
  }
  model: {
    providerId: string
    model: string
    /** prompt 模板 + 输出格式约束的哈希前 12 位 */
    promptVersion: string
    temperature: number
  }
  status: CandidateStatus
  discardReason?: string
  /** promote 成功后的物化时间（ISO 字符串）。 */
  promotedAt?: string
  /** promote 成功后的目标资产引用；kind 是六类资产目录之一。 */
  assetRef?: { kind: string; name: string }
  /**
   * 是否为「一次性观测」：抽取出口的价值过滤判定为不可复用资产（例如 verification
   * 锚点上只描述本次测试计数/耗时的 claim）。ephemeral=true 的候选一律
   * status=discarded、discardReason=ephemeral_observation，默认不出现在 candidates 列表。
   */
  ephemeral: boolean
  /**
   * 参与类型判定的 flags（一致性守卫生效后的有效值）。
   * - imperative 与 claim 矛盾时已降为 false，原值见 flagAdjustments；
   * - 原始六个类型 flag 全真/全假的退化情况由 lowConfidenceReason 标记并强制 undetermined。
   */
  flags?: CandidateFlags
  confidence?: number
  /** 基于模型原始六个类型 flag 判定的退化原因（all_flags_true / all_flags_false）。 */
  lowConfidenceReason?: string
  /** 一致性守卫对 flags 的改写记录；无改写时省略。 */
  flagAdjustments?: FlagAdjustment[]
  /** 必填字段不满足时，类型降级为 undetermined，这里保留原判定。 */
  typeDowngradedFrom?: CandidateType
  typeDowngradeReason?: string
}

const CANDIDATE_ID_RE = /^cand-[a-f0-9]{16}$/

export function candidatesDir(root: string): string {
  return path.join(root, '.ocean', 'candidates')
}

export function candidateId(runId: string, anchorId: string, promptVersion: string): string {
  return `cand-${sha256(JSON.stringify([runId, anchorId, promptVersion])).slice(0, 16)}`
}

export function candidatePath(root: string, id: string): string {
  if (!CANDIDATE_ID_RE.test(id)) throw new Error(`非法的 candidate_id: ${id}`)
  return path.join(candidatesDir(root), `${id}.json`)
}

/** 原子写入一条候选（覆盖同 candidate_id 的旧文件）。 */
export function writeCandidate(root: string, candidate: RunCandidate): string {
  const file = candidatePath(root, candidate.candidate_id)
  atomicWrite(file, JSON.stringify(candidate, null, 2) + '\n')
  return file
}

export function readCandidate(root: string, id: string): RunCandidate | null {
  const file = candidatePath(root, id)
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (typeof parsed.candidate_id !== 'string' || typeof parsed.run_id !== 'string') return null
    return parsed as RunCandidate
  } catch {
    return null
  }
}

export interface CandidateListOptions {
  /** 按 run 过滤。 */
  runId?: string
  /** 默认只显示 status=proposed；为 true 时同时显示 discarded（含 ephemeral）。 */
  includeDiscarded?: boolean
  /** 默认隐藏 ephemeral=true；为 true 时显示（即使 status=discarded）。 */
  includeEphemeral?: boolean
}

/**
 * candidates 列表的可见性口径（默认只显示 status=proposed）：
 * - 默认：status=proposed 且 ephemeral=false；
 * - --include-discarded：额外显示 status=discarded（ephemeral 也属于 discarded，一并显示）；
 * - --include-ephemeral：额外显示 ephemeral=true（即使它是 discarded），但不连带其它 discarded。
 */
export function isCandidateVisible(
  candidate: RunCandidate,
  options: Pick<CandidateListOptions, 'includeDiscarded' | 'includeEphemeral'> = {},
): boolean {
  const ephemeral = candidate.ephemeral === true
  const statusVisible = candidate.status === 'proposed'
    || (options.includeDiscarded === true && candidate.status === 'discarded')
    || (options.includeEphemeral === true && ephemeral)
  if (!statusVisible) return false
  if (ephemeral && options.includeEphemeral !== true && options.includeDiscarded !== true) return false
  return true
}

/** 列出候选；坏文件跳过，按 candidate_id 排序（稳定输出），并按可见性口径过滤。 */
export function listCandidates(root: string, filter: CandidateListOptions = {}): RunCandidate[] {
  const dir = candidatesDir(root)
  if (!fs.existsSync(dir)) return []
  const out: RunCandidate[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    if (!entry.name.endsWith('.json')) continue
    const id = entry.name.slice(0, -'.json'.length)
    if (!CANDIDATE_ID_RE.test(id)) continue
    let parsed: any
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(dir, entry.name), 'utf-8'))
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    if (typeof parsed.candidate_id !== 'string' || typeof parsed.run_id !== 'string') continue
    if (filter?.runId !== undefined && parsed.run_id !== filter.runId) continue
    const candidate = parsed as RunCandidate
    if (!isCandidateVisible(candidate, filter)) continue
    out.push(candidate)
  }
  return out.sort((a, b) => a.candidate_id.localeCompare(b.candidate_id))
}
