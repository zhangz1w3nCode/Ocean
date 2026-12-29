// 评测定义（PR9）：<root>/.ocean/eval/tasks/<name>.md。
//
// 一个定义 = YAML frontmatter（机器可读的抽取范围）+ 正文（人读：这个评测想验证什么）。
// 这里只负责定义文件的解析/校验/序列化，以及按定义逐 trace 跑抽取并落批次；
// 真正的抽取仍复用 run-extract.ts，批次写入复用 run-batch.ts，绝不重复实现。
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as YAML from 'yaml'
import { renderBodyBlock, splitFrontmatter } from './frontmatter-patch'
import { sha256 } from './run-record'
import { buildBatch, stableStringify, writeBatch, type BatchRecord } from './run-batch'
import type { ExtractModelClient } from './run-extract'
import { extractTrace } from './run-extract'
import { readExtractConfig, type ExtractConfig } from './run-extract-config'
import { ModelSelectError } from './llm-model-select'
import { metaPath } from './run-store'

/** 名称允许字母、数字、中文、下划线、连字符；长度以字符计 <= 64。 */
export const EVAL_TASK_NAME_RE = /^[A-Za-z0-9\u4e00-\u9fff_-]{1,64}$/

export class EvalTaskValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvalTaskValidationError'
  }
}

export class EvalTaskConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvalTaskConflictError'
  }
}

export interface EvalTaskDefinition {
  name: string
  traces: string[]
  windowBefore?: number
  windowAfter?: number
  maxCandidatesPerRun?: number
  limit?: number
  model?: string
  author: string
  createdAt: string
  updatedAt: string
  body: string
  /** 原文件全文；show 文本模式逐字节输出它。 */
  raw: string
}

export interface EvalTaskSummary {
  name: string
  traceCount: number
  updatedAt: string
}

/** 对外 JSON（不含 raw）。 */
export type EvalTaskPublic = Omit<EvalTaskDefinition, 'raw'>

export function evalTasksDir(root: string): string {
  return path.join(root, '.ocean', 'eval', 'tasks')
}

export function evalTaskPath(root: string, name: string): string {
  if (!isValidEvalTaskName(name)) throw new EvalTaskValidationError(`非法的评测定义名: ${name}`)
  return path.join(evalTasksDir(root), `${name}.md`)
}

export function isValidEvalTaskName(name: string): boolean {
  return typeof name === 'string' && Array.from(name).length <= 64 && EVAL_TASK_NAME_RE.test(name)
}

function parseMarkdown(raw: string): { frontmatter: Record<string, unknown>; body: string } | null {
  const parts = splitFrontmatter(raw)
  if (!parts.hasFrontmatter) return null
  let parsed: unknown
  try {
    parsed = YAML.parse(parts.fields)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return { frontmatter: parsed as Record<string, unknown>, body: parts.body }
}

function optionalInt(value: unknown, key: string, min: number): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new EvalTaskValidationError(`${key} 需要 >= ${min} 的整数`)
  }
  return value
}

function normalizeTraces(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new EvalTaskValidationError('traces 必须是非空数组（至少 1 个 trace id）')
  }
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw new EvalTaskValidationError('traces 里每个元素都必须是字符串 trace id')
    const id = item.trim()
    if (id === '') throw new EvalTaskValidationError('traces 里不能有空 trace id')
    if (!out.includes(id)) out.push(id)
  }
  if (out.length === 0) throw new EvalTaskValidationError('traces 至少需要 1 个 trace id')
  return out
}

/** 解析并校验定义；expectedName 传入时还要求 frontmatter.name 与文件名一致。 */
export function parseEvalTask(raw: string, expectedName?: string): EvalTaskDefinition {
  const parsed = parseMarkdown(raw)
  if (!parsed) throw new EvalTaskValidationError('缺少合法的 YAML frontmatter')
  const fm = parsed.frontmatter
  const name = typeof fm.name === 'string' ? fm.name.trim() : ''
  if (!isValidEvalTaskName(name)) {
    throw new EvalTaskValidationError('name 非法（只允许字母、数字、中文、下划线与连字符，且 <= 64 字符）')
  }
  if (expectedName !== undefined && name !== expectedName) {
    throw new EvalTaskValidationError(`frontmatter.name (${name}) 与文件名 (${expectedName}) 不一致`)
  }
  const traces = normalizeTraces(fm.traces)
  const windowBefore = optionalInt(fm.windowBefore, 'windowBefore', 0)
  const windowAfter = optionalInt(fm.windowAfter, 'windowAfter', 0)
  const maxCandidatesPerRun = optionalInt(fm.maxCandidatesPerRun, 'maxCandidatesPerRun', 1)
  const limit = optionalInt(fm.limit, 'limit', 1)
  const modelRaw = typeof fm.model === 'string' ? fm.model.trim() : ''
  if (fm.model !== undefined && fm.model !== null && typeof fm.model !== 'string') {
    throw new EvalTaskValidationError('model 必须是字符串（provider/model 或裸模型名）')
  }
  const author = typeof fm.author === 'string' ? fm.author.trim() : ''
  const createdAt = typeof fm.createdAt === 'string' ? fm.createdAt : ''
  const updatedAt = typeof fm.updatedAt === 'string' ? fm.updatedAt : ''
  return {
    name,
    traces,
    windowBefore,
    windowAfter,
    maxCandidatesPerRun,
    limit,
    model: modelRaw || undefined,
    author,
    createdAt,
    updatedAt,
    body: parsed.body,
    raw,
  }
}

export function readEvalTask(root: string, name: string): EvalTaskDefinition | null {
  let file: string
  try {
    file = evalTaskPath(root, name)
  } catch {
    return null
  }
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf-8')
  } catch {
    return null
  }
  return parseEvalTask(raw, name)
}

export function listEvalTasks(root: string): EvalTaskDefinition[] {
  const dir = evalTasksDir(root)
  if (!fs.existsSync(dir)) return []
  const tasks: EvalTaskDefinition[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    if (!entry.name.endsWith('.md')) continue
    const name = entry.name.slice(0, -'.md'.length)
    if (!isValidEvalTaskName(name)) continue
    try {
      const task = readEvalTask(root, name)
      if (task) tasks.push(task)
    } catch {
      // 单个坏定义不阻断 list；show 会给出具体错误。
    }
  }
  tasks.sort((a, b) => {
    const byUpdated = String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))
    return byUpdated !== 0 ? byUpdated : a.name.localeCompare(b.name)
  })
  return tasks
}

/** 在 name 与正文里做大小写不敏感的子串匹配。 */
export function searchEvalTasks(root: string, keyword: string): EvalTaskDefinition[] {
  const needle = String(keyword ?? '').toLowerCase()
  return listEvalTasks(root).filter((task) =>
    task.name.toLowerCase().includes(needle) || task.body.toLowerCase().includes(needle))
}

/** 规范化 frontmatter（固定字段、稳定键序），用于 taskHash。 */
export function evalTaskFrontmatter(task: EvalTaskDefinition): Record<string, unknown> {
  const fm: Record<string, unknown> = { name: task.name, traces: task.traces }
  if (task.windowBefore !== undefined) fm.windowBefore = task.windowBefore
  if (task.windowAfter !== undefined) fm.windowAfter = task.windowAfter
  if (task.maxCandidatesPerRun !== undefined) fm.maxCandidatesPerRun = task.maxCandidatesPerRun
  if (task.limit !== undefined) fm.limit = task.limit
  if (task.model !== undefined) fm.model = task.model
  fm.author = task.author
  fm.createdAt = task.createdAt
  fm.updatedAt = task.updatedAt
  return fm
}

/** sha256(规范化 frontmatter JSON) 前 12 位。 */
export function evalTaskHash(task: EvalTaskDefinition): string {
  return sha256(stableStringify(evalTaskFrontmatter(task))).slice(0, 12)
}

function serializeEvalTask(frontmatter: Record<string, unknown>, body: string): string {
  const doc = new YAML.Document(frontmatter)
  YAML.visit(doc, { Seq(_key: any, node: any) { node.flow = true; return undefined } })
  const yamlText = String(doc)
  return `---\n${yamlText}---\n\n${renderBodyBlock(String(body ?? ''))}`
}

export const DEFAULT_EVAL_TASK_BODY = '这个评测想验证什么：\n\n待补充：编辑本文件，说明希望这个评测验证的行为或回归点。'

/** 当前用户名 → human:<user>；拿不到时退回 human。 */
export function currentUserName(): string {
  let name = ''
  try {
    name = os.userInfo().username
  } catch {
    name = ''
  }
  if (!name) name = process.env.USER || process.env.USERNAME || ''
  name = name.trim().replace(/:/g, '').replace(/[\u0000-\u001f]/g, '')
  return name ? `human:${name}` : 'human'
}

export interface CreateEvalTaskOptions {
  traces: string[]
  window?: number
  limit?: number
  model?: string
  author?: string
  body?: string
  now?: string
}

function assertPositiveInt(value: number | undefined, key: string, min: number): void {
  if (value === undefined) return
  if (!Number.isInteger(value) || value < min) throw new EvalTaskValidationError(`${key} 需要 >= ${min} 的整数`)
}

/**
 * 已初始化的 .ocean 仓库带着旧版 .gitignore（没有 eval/tasks 白名单）。
 * 创建定义时补一行，保证定义能被 git 看到；文件不存在或不可写时静默跳过。
 */
function ensureEvalTasksWhitelisted(root: string): void {
  const file = path.join(root, '.ocean', '.gitignore')
  if (!fs.existsSync(file)) return
  let content = ''
  try {
    content = fs.readFileSync(file, 'utf-8')
  } catch {
    return
  }
  if (/^!eval\/tasks\/\*\*[ \t]*$/m.test(content)) return
  const prefix = content === '' || content.endsWith('\n') ? '' : '\n'
  try {
    fs.appendFileSync(file, `${prefix}!eval/tasks/**\n`)
  } catch {
    // 白名单补写失败不应阻断定义创建；用户仍可手动修正 .gitignore。
  }
}

/** 新建定义；同名已存在抛 EvalTaskConflictError，绝不覆盖。 */
export function createEvalTask(root: string, name: string, options: CreateEvalTaskOptions): EvalTaskDefinition {
  if (!isValidEvalTaskName(name)) {
    throw new EvalTaskValidationError('name 非法（只允许字母、数字、中文、下划线与连字符，且 <= 64 字符）')
  }
  const traces = normalizeTraces(options.traces)
  assertPositiveInt(options.window, 'window', 0)
  assertPositiveInt(options.limit, 'limit', 1)
  const modelRaw = typeof options.model === 'string' ? options.model.trim() : ''
  const now = options.now || new Date().toISOString()
  const frontmatter: Record<string, unknown> = { name, traces }
  if (options.window !== undefined) {
    frontmatter.windowBefore = options.window
    frontmatter.windowAfter = options.window
  }
  if (options.limit !== undefined) frontmatter.limit = options.limit
  if (modelRaw) frontmatter.model = modelRaw
  frontmatter.author = options.author || currentUserName()
  frontmatter.createdAt = now
  frontmatter.updatedAt = now

  const file = evalTaskPath(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  ensureEvalTasksWhitelisted(root)
  const content = serializeEvalTask(frontmatter, options.body ?? DEFAULT_EVAL_TASK_BODY)
  let fd: number
  try {
    fd = fs.openSync(file, 'wx')
  } catch (error: any) {
    if (error?.code === 'EEXIST') throw new EvalTaskConflictError(`评测定义已存在: ${name}`)
    throw error
  }
  try {
    fs.writeFileSync(fd, content, 'utf-8')
  } finally {
    fs.closeSync(fd)
  }
  return parseEvalTask(content, name)
}

export function evalTaskPublic(task: EvalTaskDefinition): EvalTaskPublic {
  return {
    name: task.name,
    traces: task.traces,
    windowBefore: task.windowBefore,
    windowAfter: task.windowAfter,
    maxCandidatesPerRun: task.maxCandidatesPerRun,
    limit: task.limit,
    model: task.model,
    author: task.author,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    body: task.body,
  }
}

export function evalTaskSummary(task: EvalTaskDefinition): EvalTaskSummary {
  return { name: task.name, traceCount: task.traces.length, updatedAt: task.updatedAt }
}

// ---------------------------------------------------------------------------
// run：按定义逐 trace 抽取并落批次
// ---------------------------------------------------------------------------

export interface EvalRunSkip {
  trace_id: string
  reason: string
}

export interface EvalRunBatchSummary {
  trace_id: string
  batch_id: string
  proposed: number
  discarded: number
  tokens: number
}

export interface EvalRunResult {
  eval: string
  taskHash: string
  batches: EvalRunBatchSummary[]
  skipped: EvalRunSkip[]
}

export interface EvalRunDryRunEntry {
  trace_id: string
  anchors: number
  totalAnchors: number
  model: string
  modelSource: string
}

export interface EvalRunDryRunResult {
  eval: string
  taskHash: string
  dryRun: true
  planned: EvalRunDryRunEntry[]
  skipped: EvalRunSkip[]
}

export interface RunEvalTaskOptions {
  dryRun?: boolean
  limit?: number
  /** 注入模型客户端（单测用）；不传时由 extractTrace 走真实 provider。 */
  client?: ExtractModelClient
}

/** 任务字段覆盖抽取设置：未写就继承 .ocean/setting/extract.json。 */
export function effectiveExtractConfig(root: string, task: EvalTaskDefinition): ExtractConfig {
  const base = readExtractConfig(root)
  return {
    ...base,
    ...(task.windowBefore !== undefined ? { windowBefore: task.windowBefore } : {}),
    ...(task.windowAfter !== undefined ? { windowAfter: task.windowAfter } : {}),
    ...(task.maxCandidatesPerRun !== undefined ? { maxCandidatesPerRun: task.maxCandidatesPerRun } : {}),
  }
}

function splitModelSpec(spec: string | undefined): { taskProviderId?: string; taskModel?: string } {
  const value = (spec ?? '').trim()
  if (value === '') return {}
  const slash = value.indexOf('/')
  if (slash < 0) return { taskModel: value }
  return {
    taskProviderId: value.slice(0, slash).trim(),
    taskModel: value.slice(slash + 1).trim(),
  }
}

function batchWithEval(batch: BatchRecord, task: EvalTaskDefinition, taskHash: string): BatchRecord {
  return { ...batch, eval: task.name, taskHash }
}

export async function runEvalTask(
  root: string,
  name: string,
  options: RunEvalTaskOptions = {},
): Promise<EvalRunResult | EvalRunDryRunResult> {
  const task = readEvalTask(root, name)
  if (!task) throw new EvalTaskValidationError(`评测定义不存在: ${name}`)
  const taskHash = evalTaskHash(task)
  const config = effectiveExtractConfig(root, task)
  const dryRun = options.dryRun === true
  const limit = options.limit ?? task.limit
  const modelSpec = splitModelSpec(task.model)

  const skipped: EvalRunSkip[] = []
  const batches: EvalRunBatchSummary[] = []
  const planned: EvalRunDryRunEntry[] = []

  for (const traceId of task.traces) {
    if (!fs.existsSync(metaPath(root, traceId))) {
      skipped.push({ trace_id: traceId, reason: 'trace 不存在' })
      continue
    }
    const startedAt = new Date().toISOString()
    const startedMs = Date.now()
    try {
      const result = await extractTrace(root, traceId, {
        dryRun,
        limit,
        taskProviderId: modelSpec.taskProviderId,
        taskModel: modelSpec.taskModel,
        configOverride: {
          windowBefore: config.windowBefore,
          windowAfter: config.windowAfter,
          maxCandidatesPerRun: config.maxCandidatesPerRun,
        },
        client: options.client,
      })
      if (dryRun) {
        planned.push({
          trace_id: traceId,
          anchors: result.selectedAnchors,
          totalAnchors: result.totalAnchors,
          model: result.model,
          modelSource: result.modelSource,
        })
        continue
      }
      if (!result.enabled) {
        skipped.push({ trace_id: traceId, reason: '抽取已在 .ocean/setting/extract.json 中禁用' })
        continue
      }
      const finishedAt = new Date().toISOString()
      const durationMs = Date.now() - startedMs
      const batch = batchWithEval(
        buildBatch(result, config as unknown as Record<string, unknown>, { startedAt, finishedAt, durationMs }),
        task,
        taskHash,
      )
      const outcome = writeBatch(root, batch)
      if (!outcome.written) {
        skipped.push({ trace_id: traceId, reason: `批次已存在: ${batch.batch_id}` })
        continue
      }
      batches.push({
        trace_id: traceId,
        batch_id: batch.batch_id,
        proposed: batch.results.proposed,
        discarded: batch.results.discarded.length,
        tokens: batch.totals.totalTokens,
      })
    } catch (error: any) {
      // 模型选择错误是全局配置问题，直接向上抛，由 CLI 映射为 exit 2。
      if (error instanceof ModelSelectError) throw error
      skipped.push({ trace_id: traceId, reason: error?.message ? String(error.message) : String(error) })
    }
  }

  if (dryRun) return { eval: task.name, taskHash, dryRun: true, planned, skipped }
  return { eval: task.name, taskHash, batches, skipped }
}
