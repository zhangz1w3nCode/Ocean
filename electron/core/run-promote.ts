// 自我进化链路第 5 步：candidate → 资产草稿 → 审核队列入队（promote）。
//
// 约束（PR5）：
// - 只读 .ocean/candidates/<id>.json，候选必须 status=proposed；
// - 类型映射只覆盖 Ocean 现有四类可承载资产（knowledge/resource/skill/node）；
//   rule / memory / undetermined 没有对应资产类型，拒绝物化；
// - S1 结构门禁全部通过后才写队列快照：任一失败不产生任何文件；
// - 资产内容由候选 claim/scope 生成，队列 provenance 记录 candidate/trace/anchor/actor；
// - 入队复用 core/asset-write.saveAsset（内部走 review-queue.enqueue），不直接 approve，
//   也不自建队列；
// - 物化成功后把候选状态改为 promoted（promotedAt / assetRef），失败则回滚队列快照。
import * as fs from 'node:fs'
import * as path from 'node:path'
import { type SaveAssetResult, assetExistsLive, reviewManagedState, saveAsset } from './asset-write'
import { scanAssets } from './asset-scan'
import { formatYamlScalar, splitFrontmatter } from './frontmatter-patch'
import { parseAssetReferencesDetailed, referenceAssetPath, type UnresolvedReferenceLink } from './reference'
import { type Reviewer, parseReviewer } from './review-approver'
import type { AssetKind } from './review-paths'
import { isDirKind, liveAssetPath, normalizeAssetNameForKind } from './review-paths'
import { listPendingAssetKeys, removeEntry } from './review-queue'
import { readFrontmatterField } from './review-frontmatter'
import { type CandidateType, type Candidate, readCandidate, writeCandidate } from './run-candidate'
import { readEventsTolerant } from './run-store'

/** 候选类型 → 现有六类资产。null = Ocean 还没有对应资产类型。 */
export const CANDIDATE_ASSET_KIND: Record<CandidateType, AssetKind | null> = {
  knowledge: 'knowledges',
  resource: 'resources',
  skill: 'skills',
  node: 'nodes',
  rule: null,
  memory: null,
  undetermined: null,
}

/** 名称长度上限：与工作流名称校验一致（100）。 */
export const PROMOTE_NAME_MAX = 100

export type PromoteReason =
  | 'candidate_not_found'
  | 'invalid_status'
  | 'already_promoted'
  | 'no_matching_asset_type'
  | 'invalid_name'
  | 'asset_exists'
  | 'missing_description'
  | 'empty_body'
  | 'broken_reference'
  | 'evidence_gone'
  | 'review_not_managed'
  | 'invalid_actor'
  | 'write_failed'

export interface PromoteGate {
  id: 'status' | 'asset_type' | 'name' | 'asset_exists' | 'frontmatter' | 'body' | 'references' | 'evidence' | 'review_managed' | 'actor' | 'write'
  ok: boolean
  detail: string
}

export interface BlockedReference {
  raw: string
  reason: string
  type?: string
  name?: string
}

export interface PromoteOptions {
  name?: string
  dryRun?: boolean
  /** human / human:<name> / agent:<id>；缺省 human。 */
  actor?: string
}

export interface PromoteResult {
  success: boolean
  action: 'promoted' | 'dry_run' | 'rejected'
  candidate_id: string
  trace_id?: string
  anchor_id?: string
  type?: CandidateType
  status?: string
  kind: AssetKind | null
  name?: string
  dry_run: boolean
  reason?: PromoteReason
  message?: string
  targetPath?: string
  queuePath?: string
  timestamp?: string
  frontmatter?: Record<string, string>
  body?: string
  gates: PromoteGate[]
  blockedReferences?: BlockedReference[]
  assetRef?: { kind: AssetKind; name: string }
  promotedAt?: string
  provenance?: Record<string, string>
}

/** 目标名合法性（S1）：非空、不含 / \ ..、不以 . 开头、长度上限。 */
export function validateTargetName(kind: AssetKind, name: string): { ok: boolean; message?: string } {
  const raw = String(name ?? '')
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, message: '目标名为空' }
  if (trimmed.includes('/') || trimmed.includes('\\')) return { ok: false, message: '目标名不能包含 / 或 \\' }
  if (trimmed.includes('..')) return { ok: false, message: '目标名不能包含 ..' }
  if (trimmed.startsWith('.')) return { ok: false, message: '目标名不能以 . 开头' }
  if (/[\u0000-\u001f]/.test(trimmed)) return { ok: false, message: '目标名不能包含控制字符' }
  if (Array.from(trimmed).length > PROMOTE_NAME_MAX) {
    return { ok: false, message: `目标名过长（上限 ${PROMOTE_NAME_MAX} 字符）` }
  }
  const normalized = normalizeAssetNameForKind(kind, trimmed)
  if (!normalized) return { ok: false, message: '目标名不符合该资产类型的命名规则' }
  return { ok: true }
}

/** 默认名：claim 的前若干字符做 slug，追加 candidate_id 尾段保证稳定且不撞名。 */
export function defaultAssetName(candidate: Candidate): string {
  const base = String(candidate.claim ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[\\/]/g, '-')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
  const suffix = candidate.candidate_id.replace(/^cand-/, '').slice(-8) || 'candidate'
  const head = Array.from(base).slice(0, 48).join('').replace(/[.-]+$/g, '') || 'candidate'
  return `${head}-${suffix}`
}

function singleLine(text: string): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

/** 正文：claim + 适用范围 + 来源。来源跟着资产走，审核通过后仍可回溯到 candidate/trace。 */
export function buildAssetBody(candidate: Candidate): string {
  const claim = String(candidate.claim ?? '').trim()
  const scope = String(candidate.scope ?? '').trim() || '未限定'
  const quote = singleLine(candidate.evidence?.quote ?? '')
  const lines = [
    claim,
    '',
    '## 适用范围',
    '',
    scope,
    '',
    '## 来源',
    '',
    `- candidate_id: ${candidate.candidate_id}`,
    `- trace_id: ${candidate.trace_id}`,
    `- anchor_id: ${candidate.anchor_id}`,
    `- evidence_seq: ${candidate.evidence?.seq == null ? '' : String(candidate.evidence.seq)}`,
    `- evidence_quote: ${quote}`,
  ]
  return lines.join('\n').trim()
}

function yamlField(key: string, value: string): string {
  return `${key}: ${formatYamlScalar(value)}`
}

/** 资产文件内容：frontmatter 按现有同类资产习惯，正文走 buildAssetBody。 */
export function buildAssetContent(
  kind: AssetKind,
  name: string,
  candidate: Candidate,
  now: Date = new Date(),
): { content: string; frontmatter: Record<string, string>; body: string } {
  const description = singleLine(candidate.claim)
  const body = buildAssetBody(candidate)
  const frontmatter: Record<string, string> = { name, description }
  if (kind === 'knowledges') {
    // 知识库 UI/检索读取 summary（历史 description 已迁移为 summary）；两者同值，
    // 既满足 S1 的 description 必填，也不破坏既有展示口径。
    frontmatter.summary = description
  } else if (kind === 'resources') {
    frontmatter.id = `${name}-${now.getTime()}`
    frontmatter.type = 'rule'
  } else if (kind === 'nodes') {
    frontmatter.type = 'business'
  }
  const fields = Object.entries(frontmatter).map(([key, value]) => yamlField(key, value)).join('\n')
  // SKILL.md 的分隔串与 buildSkillMarkdown 一致（单换行），其余资产用空行
  const separator = kind === 'skills' ? '\n' : '\n\n'
  const content = `---\n${fields}\n---${separator}${body}\n`
  return { content, frontmatter, body }
}

export interface StructureGateInput {
  kind: AssetKind
  name: string
  content: string
  /** 已存在资产的 `${kind}/${name}` 键（线上 + 待审快照）。 */
  existing: ReadonlySet<string>
  /** 全部已存在资产的 ${kind}/${name} 键，用于解析引用。 */
  existingAssets: ReadonlySet<string>
  knownSkills?: readonly string[]
  knownWorkflows?: readonly string[]
}

export interface StructureGateResult {
  ok: boolean
  reason?: PromoteReason
  message?: string
  gates: PromoteGate[]
  blockedReferences?: BlockedReference[]
}

/**
 * S1 结构门禁（纯函数，不写盘）：
 * 名称 → 重名 → frontmatter（name/description）→ 正文 → 引用可解析。
 * 各项独立记录，便于 --dry-run 展示；第一次失败即返回（reason 是最先失败的项）。
 */
export function checkStructureGate(input: StructureGateInput): StructureGateResult {
  const gates: PromoteGate[] = []
  const fail = (id: PromoteGate['id'], reason: PromoteReason, message: string): StructureGateResult => {
    gates.push({ id, ok: false, detail: message })
    return { ok: false, reason, message, gates }
  }

  const nameCheck = validateTargetName(input.kind, input.name)
  if (!nameCheck.ok) return fail('name', 'invalid_name', nameCheck.message || '目标名非法')
  gates.push({ id: 'name', ok: true, detail: `名称合法: ${input.name}` })

  if (input.existing.has(`${input.kind}/${input.name}`)) {
    return fail('asset_exists', 'asset_exists', `资产已存在，拒绝覆盖: ${input.kind}/${input.name}`)
  }
  gates.push({ id: 'asset_exists', ok: true, detail: '目标资产不存在' })

  const fmName = String(readFrontmatterField(input.content, 'name') ?? '').trim()
  const fmDescription = String(readFrontmatterField(input.content, 'description') ?? '').trim()
  if (!fmName || !fmDescription) {
    const missing = [!fmName ? 'name' : '', !fmDescription ? 'description' : ''].filter(Boolean).join('、')
    return fail('frontmatter', 'missing_description', `frontmatter 必填字段为空: ${missing}`)
  }
  gates.push({ id: 'frontmatter', ok: true, detail: 'frontmatter name/description 非空' })

  const body = splitFrontmatter(input.content).body.trim()
  if (!body) return fail('body', 'empty_body', '正文为空')
  gates.push({ id: 'body', ok: true, detail: `正文非空（${Array.from(body).length} 字符）` })

  const parsed = parseAssetReferencesDetailed(input.kind, input.content, {
    skills: input.knownSkills,
    workflows: input.knownWorkflows,
  })
  const blocked: BlockedReference[] = parsed.unresolved.map((link: UnresolvedReferenceLink) => ({
    raw: link.raw,
    reason: link.reason,
  }))
  for (const reference of parsed.references) {
    const key = `${reference.type}/${reference.name}`
    if (!input.existingAssets.has(key)) {
      blocked.push({ raw: referenceAssetPath(reference), reason: 'asset_not_found', type: reference.type, name: reference.name })
    }
  }
  if (blocked.length > 0) {
    const detail = blocked.map((item) => `${item.raw} (${item.reason})`).join(', ')
    gates.push({ id: 'references', ok: false, detail })
    return { ok: false, reason: 'broken_reference', message: `引用无法解析: ${detail}`, gates, blockedReferences: blocked }
  }
  gates.push({ id: 'references', ok: true, detail: '正文引用全部可解析' })
  return { ok: true, gates }
}

/** evidence.quote 必须仍能在对应 trace 的事件里找到（trace 被清理 = 无据可查）。 */
export function checkEvidence(root: string, candidate: Candidate): PromoteGate {
  const quote = String(candidate.evidence?.quote ?? '').trim()
  if (!quote) return { id: 'evidence', ok: false, detail: '候选没有 evidence.quote' }
  const { events } = readEventsTolerant(root, candidate.trace_id)
  if (events.length === 0) {
    return { id: 'evidence', ok: false, detail: `trace 事件已不存在: ${candidate.trace_id}` }
  }
  const seq = candidate.evidence?.seq
  if (typeof seq === 'number' && Number.isInteger(seq) && seq > 0) {
    const event = events.find((item) => item.seq === seq)
    if (!event) return { id: 'evidence', ok: false, detail: `trace ${candidate.trace_id} 缺少 seq=${seq} 的事件` }
    if (!String(event.content ?? '').includes(quote)) {
      return { id: 'evidence', ok: false, detail: `seq=${seq} 的事件里找不到 evidence.quote` }
    }
    return { id: 'evidence', ok: true, detail: `seq=${seq} 事件包含 evidence.quote` }
  }
  const found = events.find((item) => String(item.content ?? '').includes(quote))
  if (!found) return { id: 'evidence', ok: false, detail: 'trace 事件里找不到 evidence.quote' }
  return { id: 'evidence', ok: true, detail: `seq=${found.seq} 事件包含 evidence.quote` }
}

function normalizeActor(raw: string | undefined): Reviewer | { error: string } {
  const value = (raw ?? 'human').trim() || 'human'
  const reviewer = parseReviewer(value)
  if (!reviewer) return { error: `actor 身份格式非法（要求 human[:name] 或 agent:<id>）: ${value}` }
  return reviewer
}

function pendingKeys(root: string): Set<string> {
  return listPendingAssetKeys(root)
}

/**
 * promote 主流程。所有门禁先于任何写入；dry-run 不创建目录、不写队列、不改候选。
 */
export function promoteCandidate(root: string, candidateId: string, opts: PromoteOptions = {}): PromoteResult {
  const dryRun = opts.dryRun === true
  const base: PromoteResult = {
    success: false,
    action: dryRun ? 'dry_run' : 'rejected',
    candidate_id: candidateId,
    kind: null,
    dry_run: dryRun,
    gates: [],
  }
  const candidate = readCandidate(root, candidateId)
  if (!candidate) {
    return { ...base, reason: 'candidate_not_found', message: `候选不存在或无法解析: ${candidateId}` }
  }
  const withCandidate: PromoteResult = {
    ...base,
    trace_id: candidate.trace_id,
    anchor_id: candidate.anchor_id,
    type: candidate.type,
    status: candidate.status,
  }
  if (candidate.status === 'promoted') {
    return { ...withCandidate, reason: 'already_promoted', message: '该候选已经 promote 过（status=promoted），不能重复物化' }
  }
  if (candidate.status !== 'proposed') {
    return {
      ...withCandidate,
      reason: 'invalid_status',
      message: `候选当前状态为 ${candidate.status}，只有 status=proposed 才能 promote`,
    }
  }

  const kind = CANDIDATE_ASSET_KIND[candidate.type] ?? null
  if (!kind) {
    return {
      ...withCandidate,
      reason: 'no_matching_asset_type',
      message: `候选类型 ${candidate.type} 没有对应的 Ocean 资产类型；rule 与 memory 需要等资产类型扩展落地`,
    }
  }
  const gates: PromoteGate[] = [{ id: 'status', ok: true, detail: 'status=proposed' }, { id: 'asset_type', ok: true, detail: `${candidate.type} → ${kind}` }]

  const actor = normalizeActor(opts.actor)
  if ('error' in actor) {
    return { ...withCandidate, kind, reason: 'invalid_actor', message: actor.error, gates }
  }

  // 显式传了 --name（哪怕是空串）就按用户输入校验；只有完全没传才走默认名
  const requested = opts.name !== undefined ? String(opts.name).trim() : defaultAssetName(candidate)
  gates.push({ id: 'actor', ok: true, detail: `actor=${actor.raw}` })

  const managed = reviewManagedState(root)
  if (managed.state !== 'managed') {
    const detail = managed.state === 'error'
      ? `资产托管仓库不可用: ${managed.error}`
      : '尚未开启资产托管（先运行 ocean review init）'
    return { ...withCandidate, kind, reason: 'review_not_managed', message: detail, gates }
  }
  gates.push({ id: 'review_managed', ok: true, detail: '审核托管已开启' })

  const nameCheck = validateTargetName(kind, requested)
  if (!nameCheck.ok) {
    gates.push({ id: 'name', ok: false, detail: nameCheck.message || '目标名非法' })
    return { ...withCandidate, kind, name: requested, reason: 'invalid_name', message: nameCheck.message || '目标名非法', gates }
  }

  const { content, frontmatter, body } = buildAssetContent(kind, requested, candidate)
  const assets = scanAssets(root).assets
  const existingAssets = new Set(assets.map((asset) => `${asset.kind}/${asset.name}`))
  const existing = pendingKeys(root)
  for (const key of existingAssets) existing.add(key)
  if (assetExistsLive(root, kind, requested)) existing.add(`${kind}/${requested}`)

  const structure = checkStructureGate({
    kind,
    name: requested,
    content,
    existing,
    existingAssets,
    knownSkills: assets.filter((asset) => asset.kind === 'skills').map((asset) => asset.name),
    knownWorkflows: assets.filter((asset) => asset.kind === 'workflows').map((asset) => asset.name),
  })
  gates.push(...structure.gates)
  if (!structure.ok) {
    return {
      ...withCandidate,
      kind,
      name: requested,
      reason: structure.reason,
      message: structure.message,
      gates,
      blockedReferences: structure.blockedReferences,
      frontmatter,
      body,
      targetPath: liveAssetPath(root, kind, requested),
    }
  }

  const evidence = checkEvidence(root, candidate)
  gates.push(evidence)
  if (!evidence.ok) {
    return {
      ...withCandidate,
      kind,
      name: requested,
      reason: 'evidence_gone',
      message: evidence.detail,
      gates,
      frontmatter,
      body,
      targetPath: liveAssetPath(root, kind, requested),
    }
  }

  const provenance = {
    kind: 'trace' as const,
    // ref 同时带 candidate 与 trace，approve 的 Source trailer 因此能指回两者
    ref: `${candidate.candidate_id}@${candidate.trace_id}`,
    actor: actor.raw,
    candidate_id: candidate.candidate_id,
    trace_id: candidate.trace_id,
    anchor_id: candidate.anchor_id,
  }
  const relPath = isDirKind(kind) ? (kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md') : `${requested}.md`

  if (dryRun) {
    return {
      ...withCandidate,
      success: true,
      action: 'dry_run',
      kind,
      name: requested,
      gates,
      frontmatter,
      body,
      targetPath: liveAssetPath(root, kind, requested),
      queuePath: path.join(root, '.ocean', 'reviewQueue', kind, requested, '<写入时生成的时间戳>'),
      provenance,
    }
  }

  const saved: SaveAssetResult = saveAsset(root, {
    kind,
    name: requested,
    files: [{ relPath, content }],
    source: 'create',
    provenance,
  })
  if (!saved.success) {
    return {
      ...withCandidate,
      kind,
      name: requested,
      reason: 'write_failed',
      message: saved.error || '写入审核队列失败',
      gates: [...gates, { id: 'write', ok: false, detail: saved.error || '写入审核队列失败' }],
      frontmatter,
      body,
      targetPath: liveAssetPath(root, kind, requested),
    }
  }
  if (!saved.queued || !saved.timestamp) {
    return {
      ...withCandidate,
      kind,
      name: requested,
      reason: 'write_failed',
      message: saved.unchanged ? '与线上资产无差异，未入队' : '资产没有进入审核队列',
      gates,
      frontmatter,
      body,
      targetPath: liveAssetPath(root, kind, requested),
    }
  }

  const promotedAt = new Date().toISOString()
  const updated: Candidate = {
    ...candidate,
    status: 'promoted',
    promotedAt,
    assetRef: { kind, name: requested },
  }
  try {
    writeCandidate(root, updated)
  } catch (e: any) {
    // 候选状态没写成功 → 回滚队列快照，避免留下「候选仍 proposed、队列却有待审」的半成品
    removeEntry(root, kind, requested, saved.timestamp)
    return {
      ...withCandidate,
      kind,
      name: requested,
      reason: 'write_failed',
      message: `候选状态更新失败，已回滚队列快照: ${e?.message ?? String(e)}`,
      gates,
      frontmatter,
      body,
      targetPath: liveAssetPath(root, kind, requested),
    }
  }

  return {
    ...withCandidate,
    success: true,
    action: 'promoted',
    kind,
    name: requested,
    gates,
    frontmatter,
    body,
    targetPath: liveAssetPath(root, kind, requested),
    queuePath: path.join(root, '.ocean', 'reviewQueue', kind, requested, saved.timestamp),
    timestamp: saved.timestamp,
    assetRef: { kind, name: requested },
    promotedAt,
    provenance,
  }
}
