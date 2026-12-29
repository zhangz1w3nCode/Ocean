import * as fs from 'node:fs'
import * as path from 'node:path'
import { isAssetKind, normalizeAssetNameForKind, type AssetKind } from './review-paths'

// 资产后验强度账本（ExpeL 式规则强度计数的最小切片）。
// 账本是 append-only 的文件日志，不是资产字段，也不进数据库：
// - 资产文件（.ocean/{nodes,knowledges,...}）保持原样，强度只存在于外部账本；
// - 账本按事件追加，历史不可改写，聚合结果由事件重放得到；
// - 事件里的 delta 是写入时按当次配置计算出的实际增量，后续修改配置不会追溯改写历史。

export const STRENGTH_EVENT_NAMES = ['create', 'agree', 'edit', 'disagree'] as const
export type StrengthEventName = typeof STRENGTH_EVENT_NAMES[number]

export type StrengthStatus = 'active' | 'retired' | 'unknown'

export interface StrengthConfig {
  create: number
  agree: number
  edit: number
  disagree: number
  // 列表满时 agree / disagree 的惩罚值（ExpeL list_full 分支的 -3）。
  listFullPenalty: number
  // 触发 list_full 的活跃条目上限。
  maxEntries: number
}

export interface EvalConfig {
  strength: StrengthConfig
  // score <= retireThreshold 时给出 retired 退役建议。
  retireThreshold: number
}

export interface StrengthAssetRef {
  kind: AssetKind
  name: string
}

export interface StrengthEvent {
  id: string
  asset: StrengthAssetRef
  assetCommit: string
  event: StrengthEventName
  delta: number
  ts: string
  actor: string
  note: string
}

export interface AssetStrengthSummary {
  kind: AssetKind
  name: string
  key: string
  score: number
  eventCount: number
  status: StrengthStatus
  lastTs: string
}

export interface RecordStrengthInput {
  asset: StrengthAssetRef
  event: StrengthEventName
  assetCommit?: string
  actor?: string
  note?: string
  id?: string
}

export interface RecordStrengthResult {
  recorded: boolean
  duplicate: boolean
  event: StrengthEvent
  asset: AssetStrengthSummary
  warnings: string[]
}

export interface StrengthListResult {
  assets: AssetStrengthSummary[]
  warnings: string[]
  config: EvalConfig
}

export interface StrengthShowResult {
  asset: AssetStrengthSummary
  events: StrengthEvent[]
  warnings: string[]
  config: EvalConfig
}

// 分值规则的唯一默认来源。命令层与聚合层都读这里，不在别处散落第二套常量。
export const DEFAULT_EVAL_CONFIG: Readonly<EvalConfig> = Object.freeze({
  strength: Object.freeze({
    create: 2,
    agree: 1,
    edit: 1,
    disagree: -1,
    listFullPenalty: -3,
    maxEntries: 50,
  }),
  retireThreshold: 0,
})

export const DEFAULT_ACTOR = 'human'

const ID_RE = /^[A-Za-z0-9._:-]{1,200}$/
const COMMIT_RE = /^[0-9a-f]{7,40}$/i

export function defaultEvalConfig(): EvalConfig {
  return {
    strength: { ...DEFAULT_EVAL_CONFIG.strength },
    retireThreshold: DEFAULT_EVAL_CONFIG.retireThreshold,
  }
}

export function evalConfigPath(root: string): string {
  return path.join(root, '.ocean', 'setting', 'eval.json')
}

export function strengthLedgerPath(root: string): string {
  return path.join(root, '.ocean', 'eval', 'strength.jsonl')
}

export function assetKey(asset: Pick<StrengthAssetRef, 'kind' | 'name'>): string {
  return `${asset.kind}/${asset.name}`
}

/**
 * 解析 `<kind>/<name>`。只有知识允许 name 里带 `/`（子目录），与资产扫描口径一致。
 */
export function parseAssetRef(value: string): StrengthAssetRef {
  const raw = String(value ?? '').trim()
  const slash = raw.indexOf('/')
  if (slash <= 0 || slash === raw.length - 1) {
    throw new Error(`资产必须是 <kind>/<name> 形式，例如 nodes/示例`)
  }
  const kind = raw.slice(0, slash)
  const name = raw.slice(slash + 1)
  if (!isAssetKind(kind)) {
    throw new Error(`未知资产类型: ${kind}`)
  }
  const normalized = normalizeAssetNameForKind(kind, name)
  if (!normalized || normalized !== name) {
    throw new Error(`非法资产名: ${name}`)
  }
  return { kind, name: normalized }
}

export function isStrengthEventName(value: unknown): value is StrengthEventName {
  return typeof value === 'string' && (STRENGTH_EVENT_NAMES as readonly string[]).includes(value)
}

export function normalizeActor(value: string | undefined): string {
  const actor = (value ?? DEFAULT_ACTOR).trim()
  if (actor === 'human') return actor
  if (/^agent:.+$/.test(actor)) return actor
  throw new Error(`actor 只能是 human 或 agent:<id>，收到: ${actor}`)
}

export function normalizeAssetCommit(value: string | undefined): string {
  const commit = (value ?? '').trim()
  if (!commit) return ''
  if (!COMMIT_RE.test(commit)) {
    throw new Error(`commit 必须是 7-40 位十六进制 SHA，收到: ${commit}`)
  }
  return commit.toLowerCase()
}

export function normalizeEventId(value: string | undefined): string {
  const id = (value ?? '').trim()
  if (!id) return ''
  if (!ID_RE.test(id)) {
    throw new Error(`id 只能包含字母、数字、点、下划线、冒号、连字符，且不超过 200 字符`)
  }
  return id
}

/**
 * 单条事件的增量规则。列表满时 agree / disagree 使用 listFullPenalty（默认 -3），
 * 其余事件仍按各自配置分值执行。规则只在这里计算。
 */
export function computeStrengthDelta(
  event: StrengthEventName,
  config: StrengthConfig,
  listFull: boolean,
): number {
  if (listFull && (event === 'agree' || event === 'disagree')) {
    return config.listFullPenalty
  }
  return config[event]
}

/**
 * 活跃条目数：score > 0 的资产数量。对齐 ExpeL 的 rules 列表（计数器 <= 0 即移除），
 * 因此退役资产不永久占满 maxEntries。
 */
export function activeEntryCount(events: readonly StrengthEvent[], config: EvalConfig): number {
  return summarizeStrength(events, config).filter((item) => item.score > 0).length
}

export function isStrengthListFull(events: readonly StrengthEvent[], config: EvalConfig): boolean {
  return activeEntryCount(events, config) >= config.strength.maxEntries
}

/**
 * 纯函数聚合：输入事件列表，输出每个资产的 score / 事件计数 / status。
 * 同一 id 只取第一次出现；score 是账本里已落盘 delta 的累加（append-only 语义）。
 */
export function summarizeStrength(
  events: readonly StrengthEvent[],
  config: EvalConfig,
): AssetStrengthSummary[] {
  const seen = new Set<string>()
  const grouped = new Map<string, AssetStrengthSummary>()
  for (const event of events) {
    if (seen.has(event.id)) continue
    seen.add(event.id)
    const key = assetKey(event.asset)
    const current = grouped.get(key)
    if (current) {
      current.score += event.delta
      current.eventCount += 1
      current.lastTs = event.ts
      continue
    }
    grouped.set(key, {
      kind: event.asset.kind,
      name: event.asset.name,
      key,
      score: event.delta,
      eventCount: 1,
      status: event.delta <= config.retireThreshold ? 'retired' : 'active',
      lastTs: event.ts,
    })
  }
  for (const item of grouped.values()) {
    item.status = item.score <= config.retireThreshold ? 'retired' : 'active'
  }
  return [...grouped.values()].sort((a, b) =>
    a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

export function findAssetStrength(
  events: readonly StrengthEvent[],
  config: EvalConfig,
  asset: StrengthAssetRef,
): AssetStrengthSummary {
  const key = assetKey(asset)
  return summarizeStrength(events, config).find((item) => item.key === key) ?? {
    kind: asset.kind,
    name: asset.name,
    key,
    score: 0,
    eventCount: 0,
    status: 'unknown',
    lastTs: '',
  }
}

/**
 * 纯函数构造事件：给定已有账本、配置与输入，计算 list_full 和 delta。
 * 时间与 id 可注入，便于单测稳定。
 */
export function buildStrengthEvent(
  input: RecordStrengthInput,
  config: EvalConfig,
  existingEvents: readonly StrengthEvent[],
  opts: { now?: Date; id?: string } = {},
): StrengthEvent {
  if (!isStrengthEventName(input.event)) throw new Error(`未知事件: ${input.event}`)
  if (!isAssetKind(input.asset.kind)) throw new Error(`未知资产类型: ${input.asset.kind}`)
  const name = normalizeAssetNameForKind(input.asset.kind, input.asset.name)
  if (!name || name !== input.asset.name) throw new Error(`非法资产名: ${input.asset.name}`)
  const id = normalizeEventId(input.id ?? opts.id) || generateEventId(opts.now ?? new Date())
  const listFull = isStrengthListFull(existingEvents, config)
  return {
    id,
    asset: { kind: input.asset.kind, name },
    assetCommit: normalizeAssetCommit(input.assetCommit),
    event: input.event,
    delta: computeStrengthDelta(input.event, config.strength, listFull),
    ts: (opts.now ?? new Date()).toISOString(),
    actor: normalizeActor(input.actor),
    note: input.note ?? '',
  }
}

let idCounter = 0
function generateEventId(now: Date): string {
  idCounter = (idCounter + 1) % 10000
  const suffix = idCounter.toString(36).padStart(3, '0')
  return `evt-${now.getTime().toString(36)}-${suffix}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 读取 `.ocean/setting/eval.json`；不存在或字段缺失时回落默认值。
 * 单项非法只回落该项并给 warning，不因为一个坏字段丢掉整份配置。
 */
export function readEvalConfig(root: string): { config: EvalConfig; warnings: string[]; source: 'default' | 'file' } {
  const config = defaultEvalConfig()
  const warnings: string[] = []
  const file = evalConfigPath(root)
  if (!fs.existsSync(file)) return { config, warnings, source: 'default' }
  let parsed: any
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch (e: any) {
    warnings.push(`eval.json 解析失败，已使用默认配置: ${e?.message ?? String(e)}`)
    return { config, warnings, source: 'default' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    warnings.push('eval.json 顶层必须是对象，已使用默认配置')
    return { config, warnings, source: 'default' }
  }

  const rawStrength = parsed.strength
  if (rawStrength !== undefined) {
    if (!rawStrength || typeof rawStrength !== 'object' || Array.isArray(rawStrength)) {
      warnings.push('eval.json 的 strength 必须是对象，已使用默认 strength 配置')
    } else {
      for (const key of ['create', 'agree', 'edit', 'disagree', 'listFullPenalty'] as const) {
        const value = rawStrength[key]
        if (value === undefined) continue
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          warnings.push(`eval.json 的 strength.${key} 必须是有限数字，已回落默认值`)
          continue
        }
        config.strength[key] = value
      }
      if (rawStrength.maxEntries !== undefined) {
        if (!Number.isInteger(rawStrength.maxEntries) || rawStrength.maxEntries <= 0) {
          warnings.push('eval.json 的 strength.maxEntries 必须是正整数，已回落默认值')
        } else {
          config.strength.maxEntries = rawStrength.maxEntries
        }
      }
    }
  }

  if (parsed.retireThreshold !== undefined) {
    if (typeof parsed.retireThreshold !== 'number' || !Number.isFinite(parsed.retireThreshold)) {
      warnings.push('eval.json 的 retireThreshold 必须是有限数字，已回落默认值')
    } else {
      config.retireThreshold = parsed.retireThreshold
    }
  }
  return { config, warnings, source: 'file' }
}

export function isStrengthEvent(value: unknown): value is StrengthEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const event = value as any
  if (typeof event.id !== 'string' || !ID_RE.test(event.id)) return false
  if (!event.asset || typeof event.asset !== 'object' || Array.isArray(event.asset)) return false
  if (!isAssetKind(event.asset.kind)) return false
  const name = normalizeAssetNameForKind(event.asset.kind, event.asset.name)
  if (!name || name !== event.asset.name) return false
  if (typeof event.assetCommit !== 'string') return false
  if (!isStrengthEventName(event.event)) return false
  if (typeof event.delta !== 'number' || !Number.isFinite(event.delta)) return false
  if (typeof event.ts !== 'string' || !event.ts) return false
  if (typeof event.actor !== 'string' || !event.actor) return false
  if (typeof event.note !== 'string') return false
  return true
}

/**
 * 读取账本。损坏行跳过并记录 warning；重复 id 只保留第一次出现并记录 warning。
 * 文件不存在等价于空账本。
 */
export function readStrengthLedger(root: string): { events: StrengthEvent[]; warnings: string[] } {
  const file = strengthLedgerPath(root)
  if (!fs.existsSync(file)) return { events: [], warnings: [] }
  const events: StrengthEvent[] = []
  const warnings: string[] = []
  const seen = new Set<string>()
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf-8')
  } catch (e: any) {
    throw new Error(`读取强度账本失败 ${file}: ${e?.message ?? String(e)}`)
  }
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (e: any) {
      warnings.push(`strength.jsonl 第 ${i + 1} 行不是合法 JSON，已跳过: ${e?.message ?? String(e)}`)
      continue
    }
    if (!isStrengthEvent(parsed)) {
      warnings.push(`strength.jsonl 第 ${i + 1} 行不是有效的强度事件，已跳过`)
      continue
    }
    if (seen.has(parsed.id)) {
      warnings.push(`strength.jsonl 第 ${i + 1} 行事件 id 重复（${parsed.id}），已跳过`)
      continue
    }
    seen.add(parsed.id)
    events.push(parsed)
  }
  return { events, warnings }
}

function appendLine(file: string, line: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let prefix = ''
  if (fs.existsSync(file)) {
    try {
      const stat = fs.statSync(file)
      if (stat.size > 0) {
        const fd = fs.openSync(file, 'r')
        try {
          const buf = Buffer.alloc(1)
          fs.readSync(fd, buf, 0, 1, stat.size - 1)
          if (buf[0] !== 0x0a) prefix = '\n'
        } finally {
          fs.closeSync(fd)
        }
      }
    } catch {
      // 读尾失败不阻断追加；最坏情况由读取侧的坏行容错兜底。
    }
  }
  fs.appendFileSync(file, prefix + line + '\n', 'utf-8')
}

/**
 * 追加一条强度事件。先读全账本做 id 幂等检查，再 append。
 * 同一 id 已存在时返回 recorded=false、duplicate=true，不写第二行。
 */
export function recordStrength(
  root: string,
  input: RecordStrengthInput,
  opts: { now?: Date } = {},
): RecordStrengthResult {
  const { config, warnings: configWarnings } = readEvalConfig(root)
  const ledger = readStrengthLedger(root)
  const warnings = [...configWarnings, ...ledger.warnings]
  const requestedId = normalizeEventId(input.id)
  if (requestedId) {
    const existing = ledger.events.find((event) => event.id === requestedId)
    if (existing) {
      return {
        recorded: false,
        duplicate: true,
        event: existing,
        asset: findAssetStrength(ledger.events, config, existing.asset),
        warnings,
      }
    }
  }
  const event = buildStrengthEvent(input, config, ledger.events, { now: opts.now })
  appendLine(strengthLedgerPath(root), JSON.stringify(event))
  const nextEvents = [...ledger.events, event]
  return {
    recorded: true,
    duplicate: false,
    event,
    asset: findAssetStrength(nextEvents, config, event.asset),
    warnings,
  }
}

export function listStrength(root: string): StrengthListResult {
  const { config, warnings: configWarnings } = readEvalConfig(root)
  const ledger = readStrengthLedger(root)
  return {
    assets: summarizeStrength(ledger.events, config),
    warnings: [...configWarnings, ...ledger.warnings],
    config,
  }
}

export function showStrength(root: string, asset: StrengthAssetRef): StrengthShowResult {
  const { config, warnings: configWarnings } = readEvalConfig(root)
  const ledger = readStrengthLedger(root)
  const events = ledger.events.filter((event) => assetKey(event.asset) === assetKey(asset))
  return {
    asset: findAssetStrength(ledger.events, config, asset),
    events,
    warnings: [...configWarnings, ...ledger.warnings],
    config,
  }
}

