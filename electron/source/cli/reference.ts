// ocean reference CLI 侧适配层：查询命令优先读索引，索引不可用时回落线上 .ocean 全量扫描。
//
// 命令分工：
// - in / out / impact：纯查询，分别取入向（反向边）、出向（正向边）、反向传递闭包；
// - graph：输出完整引用图；json 就是 core 的 { nodes, edges }，dot/mermaid 只做格式转换；
// - doctor：自检声明==实际、悬空目标、同名歧义裸名/未知裸名、非法路径、畸形 [[、
//          unresolved、旧 harness 前缀、ignored 清单；有 error 级问题时退出码 1，否则 0。
//
// 另外向 create/update 提供 --reference 的 B+ 校验：目标集合（kind+name）必须与正文
// [[...]] 解析结果完全一致，label 只做标注、不参与一致性比较；校验本身不写盘、不改正文。
import {
  type AssetScan,
  type AssetScanIgnored,
  type AssetScanIssue,
  assetNameIndex,
  scanAssets,
} from '../../core/asset-scan'
import { splitFrontmatter } from '../../core/frontmatter-patch'
import { type ReferenceInitReport, referenceInit } from '../../core/reference-init'
import {
  type AssetReference,
  type ReferenceDiagnostic,
  type ReferenceRelationOverrides,
  LEGACY_ASSET_PREFIXES,
  parseAssetReferencesDetailed,
  referenceKey,
  validateAssetReferences,
} from '../../core/reference'
import {
  type ReferenceGraph,
  type ReferenceGraphNeighbor,
  type ReferenceGraphNode,
  type ReferenceSource,
  buildReferenceGraph,
  impact,
  readReferenceGraphConfig,
  readReferenceGraphDepth,
  referenceNeighbors,
  subgraphAround,
} from '../../core/reference-graph'
import {
  ASSET_KINDS,
  type AssetKind,
  normalizeAssetNameForKind,
} from '../../core/review-paths'
import { resolveCliUserDataDir } from '../../core/asset-index-config'
import {
  graph as indexGraph,
  hasIndexNode,
  impact as indexImpact,
  neighbors as indexNeighbors,
  resolveIndexQueryTarget,
} from '../../core/asset-index-reference'
import {
  type CliArgs,
  printDataTable,
  printJson,
  rawOut,
  UsageError,
} from './common'

// 保持既有 CLI 模块导出面不变（单测与其它调用方仍从本模块取 subgraphAround）。
export { subgraphAround } from '../../core/reference-graph'

// ---------------------------------------------------------------------------
// 公共文本
// ---------------------------------------------------------------------------

export const REFERENCE_SELECTOR_USAGE = 'ocean reference <in|out|impact> <kind>/<name>'
export const REFERENCE_FLAG_USAGE = '--reference <kind>:<name>[:<label>]'
export const INVALID_DEPTH_WARNING = '提示: --depth 必须是正整数，已回落为配置/默认深度'

// CLI 与生成模板共用这一份子命令清单；新增/删除子命令时测试会推动模板同步。
export const REFERENCE_SUBCOMMANDS = ['init', 'in', 'out', 'impact', 'graph', 'doctor'] as const

const KIND_ALIASES: Record<string, AssetKind> = {
  nodes: 'nodes',
  node: 'nodes',
  knowledges: 'knowledges',
  knowledge: 'knowledges',
  resources: 'resources',
  resource: 'resources',
  agents: 'agents',
  agent: 'agents',
  skills: 'skills',
  skill: 'skills',
  workflows: 'workflows',
  workflow: 'workflows',
}

export function toAssetKind(raw: string, usage: string): AssetKind {
  const key = String(raw ?? '').trim().toLowerCase()
  const kind = KIND_ALIASES[key]
  if (!kind) {
    throw new UsageError(
      `${usage}\n未知的资产类型 "${raw}"；可选: ${ASSET_KINDS.join(' | ')}（也接受对应单数形式）`,
    )
  }
  return kind
}

// ---------------------------------------------------------------------------
// 选择器 / --reference 解析
// ---------------------------------------------------------------------------

export interface ReferenceSelector {
  kind: AssetKind
  name: string
}

/** 解析 `<kind>/<name>`；name 允许含 `/`（知识 domain 子目录）。 */
export function parseReferenceSelector(value: string | undefined, usage = REFERENCE_SELECTOR_USAGE): ReferenceSelector {
  const raw = String(value ?? '').trim()
  if (!raw) throw new UsageError(`${usage}\n缺少 <kind>/<name> 参数`)
  const slash = raw.indexOf('/')
  if (slash <= 0 || slash === raw.length - 1) {
    throw new UsageError(`${usage}\n需要 <kind>/<name> 格式，实际收到 "${raw}"`)
  }
  const kind = toAssetKind(raw.slice(0, slash), usage)
  const name = normalizeAssetNameForKind(kind, raw.slice(slash + 1))
  if (!name) {
    throw new UsageError(`${usage}\n非法的资产名 "${raw.slice(slash + 1)}"`)
  }
  return { kind, name }
}

/**
 * 解析一条 `--reference kind:name[:label]`。
 * 只切前两个冒号：name 不允许含冒号，label 可取剩余全部（可含冒号）。
 */
export function parseReferenceFlag(value: string, usage = REFERENCE_FLAG_USAGE): AssetReference {
  const raw = String(value ?? '').trim()
  if (!raw) throw new UsageError(`${usage}\n--reference 缺少取值`)
  const first = raw.indexOf(':')
  if (first <= 0) throw new UsageError(`${usage}\n需要 <kind>:<name>[:<label>] 格式，实际收到 "${raw}"`)
  const kind = toAssetKind(raw.slice(0, first), usage)
  const rest = raw.slice(first + 1)
  const second = rest.indexOf(':')
  const nameRaw = second < 0 ? rest : rest.slice(0, second)
  const labelRaw = second < 0 ? '' : rest.slice(second + 1)
  const name = normalizeAssetNameForKind(kind, nameRaw)
  if (!name) throw new UsageError(`${usage}\n非法的引用目标名 "${nameRaw}"`)
  const relation = labelRaw.trim()
  return { type: kind, name, ...(relation ? { relation } : {}) }
}

/** 把 flagsMulti.reference 的每条取值解析成引用；undefined 表示未使用 --reference。 */
export function parseReferenceFlags(
  values: readonly string[] | undefined,
  usage = REFERENCE_FLAG_USAGE,
): AssetReference[] | undefined {
  if (values === undefined) return undefined
  return values.map((value) => parseReferenceFlag(value, usage))
}

// ---------------------------------------------------------------------------
// B+ 校验：目标集合（kind+name）必须与正文解析结果完全一致
// ---------------------------------------------------------------------------

export interface ReferenceSetMismatch {
  // 正文解析出、--reference 没有。
  missing: AssetReference[]
  // --reference 有、正文解析不出。
  extra: AssetReference[]
  // 正文没有任何可解析引用却传了 --reference。
  emptyBody: boolean
}

export function diffReferenceArgs(
  bodyReferences: readonly AssetReference[],
  provided: readonly AssetReference[],
): ReferenceSetMismatch {
  const body = new Map<string, AssetReference>()
  for (const ref of bodyReferences) {
    const key = referenceKey(ref)
    if (!body.has(key)) body.set(key, ref)
  }
  const supplied = new Map<string, AssetReference>()
  for (const ref of provided) {
    const key = referenceKey(ref)
    if (!supplied.has(key)) supplied.set(key, ref)
  }
  return {
    missing: [...body.entries()].filter(([key]) => !supplied.has(key)).map(([, ref]) => ref),
    extra: [...supplied.entries()].filter(([key]) => !body.has(key)).map(([, ref]) => ref),
    emptyBody: body.size === 0 && supplied.size > 0,
  }
}

const refLabel = (ref: AssetReference): string => referenceKey(ref)

/** 校验失败抛 UsageError（CLI exit 2）；label/relation 不参与比较。 */
export function assertReferenceArgsMatch(
  bodyReferences: readonly AssetReference[],
  provided: readonly AssetReference[],
): void {
  const diff = diffReferenceArgs(bodyReferences, provided)
  if (diff.missing.length === 0 && diff.extra.length === 0) return
  const lines = [`${REFERENCE_FLAG_USAGE} 与正文 [[...]] 引用不一致`]
  if (diff.emptyBody) lines.push('正文没有任何可解析引用，但传入了 --reference')
  if (diff.missing.length > 0) lines.push(`正文有、--reference 缺少: ${diff.missing.map(refLabel).join(', ')}`)
  if (diff.extra.length > 0) lines.push(`--reference 有、正文没有: ${diff.extra.map(refLabel).join(', ')}`)
  throw new UsageError(lines.join('\n'))
}

/** 从 --reference 里带 label 的项构造 relation 覆盖（按 type/name）。 */
export function relationOverridesFrom(provided: readonly AssetReference[]): ReferenceRelationOverrides | undefined {
  const overrides: Record<string, string> = {}
  for (const reference of provided) {
    if (!reference.relation) continue
    overrides[referenceKey(reference)] = reference.relation
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined
}

/**
 * create/update 入口的统一校验：用了 --reference 才扫描；未用则零开销、行为不变。
 * content 必须是本次将要写入的正文（update 的 --no-content 由调用方传当前正文）。
 * 返回 label 覆盖（按 type/name），由调用方透传给 saveAsset；无 label 时返回 undefined。
 */
export function validateReferenceArgs(input: {
  root: string
  kind: AssetKind
  name: string
  // 本次将要写入的正文；update 的 --no-content 传 null 并用 readContent 读当前正文。
  content: string | null
  readContent?: () => string
  flowJson?: string | null
  flagsMulti?: Record<string, string[]>
}): ReferenceRelationOverrides | undefined {
  const provided = parseReferenceFlags(input.flagsMulti?.reference)
  if (provided === undefined) return undefined
  const body = input.content ?? input.readContent?.()
  if (body === undefined) throw new UsageError('--reference 校验需要正文内容')
  const scan = scanAssets(input.root)
  const names = assetNameIndex(scan)
  const parsed = parseAssetReferencesDetailed(input.kind, body, {
    name: input.name,
    flowJson: input.flowJson,
    skills: names.skills,
    workflows: names.workflows,
  })
  assertReferenceArgsMatch(parsed.references, provided)
  return relationOverridesFrom(provided)
}

// ---------------------------------------------------------------------------
// graph 输出格式转换（dot / mermaid 只做格式转换，不改图）
// ---------------------------------------------------------------------------

const nodeId = (node: Pick<ReferenceGraphNode, 'kind' | 'name'>): string => `${node.kind}/${node.name}`

function dotQuote(value: string): string {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`
}

export function formatDot(graph: ReferenceGraph): string {
  const lines: string[] = ['digraph reference {', '  rankdir=LR;']
  for (const node of graph.nodes) {
    const attrs = [`label=${dotQuote(node.missing ? `${nodeId(node)} (missing)` : nodeId(node))}`]
    if (node.missing) attrs.push('style=dashed', 'color=red')
    lines.push(`  ${dotQuote(nodeId(node))} [${attrs.join(', ')}];`)
  }
  for (const edge of graph.edges) {
    const label = edge.relation ? ` [label=${dotQuote(edge.relation)}]` : ''
    lines.push(`  ${dotQuote(edge.from)} -> ${dotQuote(edge.to)}${label};`)
  }
  lines.push('}')
  return lines.join('\n')
}

function mermaidLabel(value: string): string {
  return String(value)
    .replace(/"/g, '#quot;')
    .replace(/</g, '#lt;')
    .replace(/>/g, '#gt;')
    .replace(/\r?\n/g, ' ')
}

export function formatMermaid(graph: ReferenceGraph): string {
  const ids = new Map<string, string>()
  graph.nodes.forEach((node, index) => ids.set(nodeId(node), `n${index}`))
  const lines: string[] = ['graph LR']
  for (const node of graph.nodes) {
    lines.push(`  ${ids.get(nodeId(node))}["${mermaidLabel(nodeId(node))}${node.missing ? ' (missing)' : ''}"]`)
  }
  for (const edge of graph.edges) {
    const from = ids.get(edge.from)
    const to = ids.get(edge.to)
    if (!from || !to) continue
    const label = edge.relation ? `|"${mermaidLabel(edge.relation)}"|` : ''
    lines.push(`  ${from} -->${label} ${to}`)
  }
  const missing = graph.nodes.filter((node) => node.missing)
  if (missing.length > 0) {
    lines.push('  classDef missing fill:#fee2e2,stroke:#dc2626,stroke-dasharray:4 2;')
    for (const node of missing) lines.push(`  class ${ids.get(nodeId(node))} missing;`)
  }
  return lines.join('\n')
}

export type GraphFormat = 'json' | 'dot' | 'mermaid'

export function parseGraphFormat(value: string | boolean | undefined): GraphFormat {
  if (value === undefined) return 'json'
  if (value === true) throw new UsageError('--format 缺少取值（json | dot | mermaid）')
  const format = String(value).trim().toLowerCase()
  if (format !== 'json' && format !== 'dot' && format !== 'mermaid') {
    throw new UsageError(`未知的 --format "${value}"；可选: json | dot | mermaid`)
  }
  return format
}

/** 正整数深度；缺省/非法都返回 undefined（调用方决定回落并提示）。 */
export function parseDepthFlag(value: string | boolean | undefined): number | undefined {
  if (value === undefined || value === true) return undefined
  const text = String(value).trim()
  if (!/^\d+$/.test(text)) return undefined
  const n = Number(text)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------

export interface DoctorSourceLink {
  from: ReferenceSource
  raw: string
  reason?: string
}

export interface DoctorDeclaredMismatch {
  from: ReferenceSource
  // 正文/flow 解析出、frontmatter 未声明。
  missing: AssetReference[]
  // frontmatter 声明、正文/flow 解析不出。
  extra: AssetReference[]
}

export interface DoctorInvalidDeclaration {
  from: ReferenceSource
  message: string
}

export interface DoctorDiagnostic {
  from: ReferenceSource
  diagnostic: ReferenceDiagnostic
}

export interface DoctorLegacyPrefix {
  from: ReferenceSource
  raw: string
  prefix: string
}

export interface DoctorReport {
  ok: boolean
  exitCode: 0 | 1
  root: string
  assetCount: number
  summary: { errors: number; warnings: number }
  declaredMismatches: DoctorDeclaredMismatch[]
  invalidDeclarations: DoctorInvalidDeclaration[]
  flowErrors: DoctorDiagnostic[]
  scanIssues: AssetScanIssue[]
  dangling: ReferenceGraphNode[]
  ambiguous: DoctorSourceLink[]
  malformed: DoctorSourceLink[]
  unresolved: DoctorSourceLink[]
  legacyPrefixes: DoctorLegacyPrefix[]
  ignored: DoctorSourceLink[]
  scanIgnored: AssetScanIgnored[]
  warnings: string[]
}

// 与解析器共用同一份 legacy 清单：`.kind/` 是支持的路径简写，不再作为旧前缀告警；
// 只有旧版桌面端写出的 .pi/agents、.claude/skills 才提示迁移。
export const LEGACY_PREFIXES = LEGACY_ASSET_PREFIXES

// 围栏代码块里的 [[...]] 是示例，不算使用；与 core 的解析口径保持一致（只剔块级围栏）。
function stripFencedCode(body: string): string {
  const out: string[] = []
  let fence: '`' | '~' | null = null
  for (const line of body.split(/\r?\n/)) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === null && marker) {
      fence = marker[0] as '`' | '~'
      continue
    }
    if (fence !== null && marker && marker[0] === fence && /^\s{0,3}(?:`{3,}|~{3,})\s*$/.test(line)) {
      fence = null
      continue
    }
    if (fence === null) out.push(line)
  }
  return out.join('\n')
}

export function findLegacyPrefixLinks(content: string): Array<{ raw: string; prefix: string }> {
  const body = stripFencedCode(splitFrontmatter(String(content ?? '')).body)
  const found: Array<{ raw: string; prefix: string }> = []
  const seen = new Set<string>()
  const re = /\[\[([^\]\n]*)\]\]/g
  let match: RegExpExecArray | null
  while ((match = re.exec(body)) !== null) {
    const inner = (match[1] ?? '').trim()
    const prefix = LEGACY_PREFIXES.find((candidate) => inner.includes(candidate))
    if (!prefix) continue
    const raw = match[0].trim()
    const key = `${raw}\0${prefix}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push({ raw, prefix })
  }
  return found
}

function sourceOf(asset: { kind: AssetKind; name: string; path: string }): ReferenceSource {
  return { kind: asset.kind, name: asset.name, path: asset.path }
}

/**
 * 纯计算 doctor 报告（不输出、不退出），便于单测直接断言 exitCode。
 * error 级：扫描读取失败、flow.json 损坏、reference 声明非法、声明与正文不一致、悬空目标
 *          （指向不存在资产 = 失效引用，必须让 doctor exit 1）。
 * warning 级：同名歧义裸名/未知裸名、非法路径、畸形 [[、unresolved、旧 harness 前缀、
 *            ignored、配置 warning。
 */
export function buildDoctorReport(root: string): DoctorReport {
  const scan: AssetScan = scanAssets(root)
  const graph = buildReferenceGraph(scan)
  const names = assetNameIndex(scan)
  const declaredMismatches: DoctorDeclaredMismatch[] = []
  const invalidDeclarations: DoctorInvalidDeclaration[] = []
  const flowErrors: DoctorDiagnostic[] = []
  const ambiguous: DoctorSourceLink[] = []
  const malformed: DoctorSourceLink[] = []
  const unresolved: DoctorSourceLink[] = []
  const legacyPrefixes: DoctorLegacyPrefix[] = []
  const ignored: DoctorSourceLink[] = []

  for (const asset of scan.assets) {
    const from = sourceOf(asset)
    const parsed = parseAssetReferencesDetailed(asset.kind, asset.content, {
      name: asset.name,
      flowJson: asset.flowJson,
      skills: names.skills,
      workflows: names.workflows,
    })
    for (const diagnostic of parsed.diagnostics) {
      if (diagnostic.code === 'invalid-flow-json') flowErrors.push({ from, diagnostic })
    }
    for (const link of parsed.ignored) ignored.push({ from, raw: link.raw, reason: link.reason })
    for (const link of parsed.unresolved) {
      if (link.reason === 'ambiguous-bare-name') ambiguous.push({ from, raw: link.raw, reason: link.reason })
      else if (link.reason === 'malformed-wikilink') malformed.push({ from, raw: link.raw, reason: link.reason })
      else unresolved.push({ from, raw: link.raw, reason: link.reason })
    }
    for (const legacy of findLegacyPrefixLinks(asset.content)) {
      legacyPrefixes.push({ from, raw: legacy.raw, prefix: legacy.prefix })
    }

    const declared = validateAssetReferences(asset.content, parsed.references)
    const declarationErrors = declared.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')
    if (declarationErrors.length > 0) {
      for (const diagnostic of declarationErrors) {
        invalidDeclarations.push({ from, message: diagnostic.message })
      }
    } else if (!declared.valid) {
      declaredMismatches.push({ from, missing: declared.missing, extra: declared.extra })
    }
  }

  const config = readReferenceGraphConfig(root)
  const dangling = graph.nodes.filter((node) => node.missing === true)
  const errors =
    scan.issues.length +
    flowErrors.length +
    invalidDeclarations.length +
    declaredMismatches.length +
    dangling.length
  const warnings =
    ambiguous.length +
    malformed.length +
    unresolved.length +
    legacyPrefixes.length +
    ignored.length +
    scan.ignored.length +
    (config.warning ? 1 : 0)

  return {
    ok: errors === 0,
    exitCode: errors === 0 ? 0 : 1,
    root: scan.root,
    assetCount: scan.assets.length,
    summary: { errors, warnings },
    declaredMismatches,
    invalidDeclarations,
    flowErrors,
    scanIssues: scan.issues,
    dangling,
    ambiguous,
    malformed,
    unresolved,
    legacyPrefixes,
    ignored,
    scanIgnored: scan.ignored,
    warnings: config.warning ? [config.warning] : [],
  }
}

// ---------------------------------------------------------------------------
// 文本输出
// ---------------------------------------------------------------------------

function section(title: string, headers: string[], rows: string[][], empty = '（无）'): void {
  rawOut('')
  rawOut(`[${title}]`)
  if (rows.length === 0) {
    rawOut(empty)
    return
  }
  printDataTable(headers, rows)
}

function printInitText(report: ReferenceInitReport): void {
  const { counts } = report
  // 有单项 failed 时不再笼统报 OK：标题如实写出失败条数，避免被误读成「全部成功」。
  const status = report.success ? (counts.failed > 0 ? `OK (${counts.failed} failed)` : 'OK') : 'FAILED'
  rawOut(`Reference Init  ${status}`)
  rawOut(
    `资产总数: ${report.total}  up-to-date: ${counts.upToDate}  queued: ${counts.queued}` +
      `  pending-exists: ${counts.pendingExists}  failed: ${counts.failed}`,
  )
  if (report.error) {
    rawOut(`错误: ${report.error}`)
    return
  }
  const pick = (action: ReferenceInitReport['results'][number]['action']) =>
    report.results.filter((item) => item.action === action)
  section('up-to-date（已一致，跳过）', ['类型', '名称'], pick('up-to-date').map((item) => [item.kind, item.name]))
  section(
    'queued（已写入待审快照）',
    ['类型', '名称', '时间戳'],
    pick('queued').map((item) => [item.kind, item.name, item.timestamp ?? '-']),
  )
  section(
    'pending-exists（已有待审，跳过）',
    ['类型', '名称', '提醒'],
    pick('pending-exists').map((item) => [item.kind, item.name, item.warning ?? '-']),
  )
  section(
    'failed（解析/读取失败）',
    ['类型', '名称', '原因'],
    pick('failed').map((item) => [item.kind, item.name, item.reason ?? '-']),
  )
}

function printDoctorText(report: DoctorReport): void {
  rawOut(`Reference Doctor  ${report.ok ? 'OK' : 'FAILED'}`)
  rawOut(`项目: ${report.root}`)
  rawOut(`资产: ${report.assetCount}  error: ${report.summary.errors}  warning: ${report.summary.warnings}`)

  section(
    '声明==实际（error）',
    ['来源', '正文有/声明缺', '声明有/正文缺'],
    report.declaredMismatches.map((item) => [
      `${item.from.kind}/${item.from.name}`,
      item.missing.map(refLabel).join(', ') || '-',
      item.extra.map(refLabel).join(', ') || '-',
    ]),
    '（一致）',
  )
  section(
    'reference 声明非法（error）',
    ['来源', '原因'],
    report.invalidDeclarations.map((item) => [`${item.from.kind}/${item.from.name}`, item.message]),
    '（无）',
  )
  section(
    'flow.json 解析失败（error）',
    ['来源', '原因'],
    report.flowErrors.map((item) => [`${item.from.kind}/${item.from.name}`, item.diagnostic.message]),
    '（无）',
  )
  section(
    '扫描读取失败（error）',
    ['路径', '原因'],
    report.scanIssues.map((issue) => [issue.path, issue.error]),
    '（无）',
  )
  section(
    '悬空目标（error）',
    ['类型', '名称', '规范路径'],
    report.dangling.map((node) => [node.kind, node.name, node.path]),
    '（无）',
  )
  section(
    '同名歧义裸名（warning）',
    ['来源', '原文'],
    report.ambiguous.map((link) => [`${link.from.kind}/${link.from.name}`, link.raw]),
    '（无）',
  )
  section(
    '畸形 [[（warning）',
    ['来源', '原文'],
    report.malformed.map((link) => [`${link.from.kind}/${link.from.name}`, link.raw]),
    '（无）',
  )
  section(
    '无法解析引用（warning）',
    ['来源', '原因', '原文'],
    report.unresolved.map((link) => [`${link.from.kind}/${link.from.name}`, link.reason || '-', link.raw]),
    '（无）',
  )
  section(
    '旧前缀使用（warning）',
    ['来源', '前缀', '原文'],
    report.legacyPrefixes.map((item) => [`${item.from.kind}/${item.from.name}`, item.prefix, item.raw]),
    '（无）',
  )
  section(
    'ignored 链接（warning）',
    ['来源', '原因', '原文'],
    report.ignored.map((link) => [`${link.from.kind}/${link.from.name}`, link.reason || '-', link.raw]),
    '（无）',
  )
  section(
    '扫描忽略文件（warning）',
    ['路径', '原因'],
    report.scanIgnored.map((item) => [item.path, item.reason]),
    '（无）',
  )
  section('配置 warning', ['提示'], report.warnings.map((warning) => [warning]), '（无）')
}

function printGraph(graph: ReferenceGraph, format: GraphFormat): void {
  if (format === 'dot') rawOut(formatDot(graph))
  else if (format === 'mermaid') rawOut(formatMermaid(graph))
  else printJson(graph)
}

// ---------------------------------------------------------------------------
// 命令入口
// ---------------------------------------------------------------------------

function findGraphNode(graph: ReferenceGraph, kind: AssetKind, name: string): ReferenceGraphNode | undefined {
  const key = `${kind}/${name}`
  return graph.nodes.find((node) => nodeId(node) === key)
}

function requireGraphNode(graph: ReferenceGraph, kind: AssetKind, name: string): ReferenceGraphNode {
  const node = findGraphNode(graph, kind, name)
  if (!node) {
    throw new Error(`未找到资产: ${kind}/${name}（.ocean 中不存在该设计文件，也没有引用指向它）`)
  }
  return node
}

// 索引/scan 两个来源都产出带 relation 的直接邻居，stdout 形状与旧 printInOut 完全一致。
function printNeighbors(nodes: ReferenceGraphNeighbor[], direction: 'in' | 'out', json: boolean): void {
  const rows = nodes.map((node) => ({
    kind: node.kind,
    name: node.name,
    path: node.path,
    ...(node.missing ? { missing: true as const } : {}),
    ...(node.relation ? { relation: node.relation } : {}),
  }))
  if (json) {
    printJson(rows)
    return
  }
  section(
    direction === 'in' ? '入向引用（哪些资产指向当前资产）' : '出向引用（当前资产指向哪些资产）',
    ['类型', '名称', '路径', '关系'],
    rows.map((row) => [row.kind, row.name, row.path, row.relation ?? '']),
  )
}

// 返回体/埋点：CLI stdout 保持既有裸数组契约，来源写到 stderr 便于验证断言。
function reportReferenceSource(source: 'index' | 'scan'): void {
  process.stderr.write(`source: ${source}\n`)
}

export function handleReference(root: string, args: CliArgs): void {
  const cmd = args.subcommand
  const json = args.flags.json === true

  // 子命令白名单由导出常量驱动，避免 CLI 分发与测试/模板各维护一份清单。
  if (cmd && !(REFERENCE_SUBCOMMANDS as readonly string[]).includes(cmd)) {
    throw new UsageError(`未知的 reference 子命令: ${cmd}\n运行 'ocean reference --help' 查看详细用法。`)
  }

  switch (cmd) {
    case 'init': {
      if (args.positional.length !== 0) throw new UsageError('ocean reference init 不接受位置参数')
      const report = referenceInit(root)
      // --json 下成功与失败返回同一个对象形状（schemaVersion / success / total / results / counts
      // / error?），机读方不用分 stdout 与 stderr 两套结构解析；退出码语义保持不变。
      if (json) {
        printJson(report)
        if (!report.success) process.exitCode = report.notManaged ? 2 : 1
        break
      }
      if (!report.success) {
        // 未托管是前置条件错误（exit 2）；仓库损坏/不可用是运行时错误（exit 1）。
        if (report.notManaged) throw new UsageError(report.error || '尚未开启资产托管')
        throw new Error(report.error || 'reference init 失败')
      }
      printInitText(report)
      break
    }

    case 'in':
    case 'out': {
      if (args.positional.length !== 1) {
        throw new UsageError(`ocean reference ${cmd} 需要且只接受一个 <kind>/<name> 参数`)
      }
      const { kind, name } = parseReferenceSelector(args.positional[0])
      const target = resolveIndexQueryTarget(root, resolveCliUserDataDir())
      let nodes: ReferenceGraphNeighbor[]
      let source: 'index' | 'scan'
      if (target.available && target.dbPath) {
        if (!hasIndexNode(target.dbPath, kind, name)) {
          throw new Error(`未找到资产: ${kind}/${name}（.ocean 中不存在该设计文件，也没有引用指向它）`)
        }
        nodes = indexNeighbors(target.dbPath, kind, name, cmd)
        source = 'index'
      } else {
        // 索引关闭/不可用：回落线上 scan，语义与旧实现一致。
        const graph = buildReferenceGraph(scanAssets(root))
        requireGraphNode(graph, kind, name)
        nodes = referenceNeighbors(graph, kind, name, cmd)
        source = 'scan'
      }
      reportReferenceSource(source)
      printNeighbors(nodes, cmd, json)
      break
    }

    case 'impact': {
      if (args.positional.length !== 1) {
        throw new UsageError('ocean reference impact 需要且只接受一个 <kind>/<name> 参数')
      }
      const { kind, name } = parseReferenceSelector(args.positional[0])
      const depth = parseDepthFlag(args.flags.depth)
      if (args.flags.depth !== undefined && depth === undefined) {
        process.stderr.write(INVALID_DEPTH_WARNING + '\n')
      }
      const target = resolveIndexQueryTarget(root, resolveCliUserDataDir())
      let nodes: Array<{ kind: AssetKind; name: string; path: string; depth?: number }>
      let source: 'index' | 'scan'
      if (target.available && target.dbPath) {
        if (!hasIndexNode(target.dbPath, kind, name)) {
          throw new Error(`未找到资产: ${kind}/${name}（.ocean 中不存在该设计文件，也没有引用指向它）`)
        }
        nodes = indexImpact(target.dbPath, kind, name, depth ?? readReferenceGraphDepth(root))
        source = 'index'
      } else {
        const graph = buildReferenceGraph(scanAssets(root))
        requireGraphNode(graph, kind, name)
        nodes = impact(graph, kind, name, depth)
        source = 'scan'
      }
      reportReferenceSource(source)
      if (json) {
        printJson(nodes)
      } else {
        section(
          '传递闭包影响面（反向边）',
          ['深度', '类型', '名称', '路径'],
          nodes.map((node) => [String(node.depth), node.kind, node.name, node.path]),
        )
      }
      break
    }

    case 'graph': {
      if (args.positional.length !== 0) throw new UsageError('ocean reference graph 不接受位置参数')
      const format = parseGraphFormat(args.flags.format)
      const center = args.flags.center
      let selector: ReferenceSelector | undefined
      let depth: number | undefined
      if (center === undefined) {
        if (args.flags.depth !== undefined) {
          throw new UsageError('--depth 需要与 --center 一起使用：ocean reference graph --center <kind>/<name> --depth <n>')
        }
      } else {
        if (center === true) throw new UsageError('--center 缺少 <kind>/<name> 取值')
        selector = parseReferenceSelector(String(center), 'ocean reference graph --center <kind>/<name>')
        depth = parseDepthFlag(args.flags.depth)
        if (args.flags.depth !== undefined && depth === undefined) {
          process.stderr.write(INVALID_DEPTH_WARNING + '\n')
        }
        depth ??= readReferenceGraphDepth(root)
      }

      const target = resolveIndexQueryTarget(root, resolveCliUserDataDir())
      let graph: ReferenceGraph
      let source: 'index' | 'scan'
      if (target.available && target.dbPath) {
        if (selector && !hasIndexNode(target.dbPath, selector.kind, selector.name)) {
          throw new Error(`未找到资产: ${selector.kind}/${selector.name}（.ocean 中不存在该设计文件，也没有引用指向它）`)
        }
        graph = indexGraph(target.dbPath, selector ? { center: selector, depth } : undefined)
        source = 'index'
      } else {
        // 索引关闭/不可用：回落线上 scan，语义与旧实现一致。
        const fullGraph = buildReferenceGraph(scanAssets(root))
        if (selector) {
          requireGraphNode(fullGraph, selector.kind, selector.name)
          graph = subgraphAround(fullGraph, selector.kind, selector.name, depth ?? 1)
        } else {
          graph = fullGraph
        }
        source = 'scan'
      }
      reportReferenceSource(source)
      printGraph(graph, format)
      break
    }

    case 'doctor': {
      if (args.positional.length !== 0) throw new UsageError('ocean reference doctor 不接受位置参数')
      const report = buildDoctorReport(root)
      if (json) printJson(report)
      else printDoctorText(report)
      // 有 error 级问题时 exit 1；不抛异常，保证 --json 也能正常输出结构化报告。
      if (report.exitCode !== 0) process.exitCode = report.exitCode
      break
    }

    default:
      if (!cmd) {
        rawOut(referenceHelp())
        return
      }
      throw new UsageError(`未知的 reference 子命令: ${cmd}\n运行 'ocean reference --help' 查看详细用法。`)
  }
}

export function referenceHelp(): string {
  return `ocean reference — 资产引用图查询与自检（索引优先；索引不可用时读线上 .ocean 全量扫描）

用法:
  ocean reference in <kind>/<name>                  哪些资产指向当前资产（入向 / 反向边）
  ocean reference out <kind>/<name>                 当前资产指向哪些资产（出向 / 正向边）
  ocean reference impact <kind>/<name> [--depth n]  传递闭包影响面（反向边；只看设计文件）
  ocean reference graph [--center <kind>/<name>] [--depth n] [--format json|dot|mermaid]
  ocean reference doctor [--json]                   自检；有 error 级问题 exit 1
  ocean reference init [--json]                      存量资产补 reference 并入审核队列（仅托管项目；幂等）

说明:
  <kind> 为 nodes|knowledges|resources|agents|skills|workflows（也接受单数）。
  impact 未给 --depth 时读 .ocean/setting/general.json 的 reference.graphDepth（默认 1）；
  非法 --depth 回落为配置/默认深度。
  in/out/impact/graph 优先查询资产索引；index.json 关闭、索引缺失或 schema 不符时回落扫描。
  实际数据源写到 stderr（source: index|scan）。
  graph 的 json 即 core 的 { nodes, edges }；dot/mermaid 只做格式转换。
  给了 --center 输出以它为中心、depth 层内的子图（无向：入边+出边），
  depth 缺省读 reference.graphDepth（默认 1）；不给 --center 输出完整图，
  此时单独传 --depth 是用法错误（exit 2）。

init（存量补齐）:
  ocean reference init [--json] 资产枚举 = 分支 HEAD 已跟踪 ∪ 磁盘新增，裸名解析用同一份名称索引。
  已托管到分支 HEAD 的资产以 HEAD 内容为底稿（dirty 删除的已跟踪主文档仍按 HEAD 处理），仅 HEAD
  不存在的新资产用磁盘内容；重写后的主文档（剥离 reviewStatus 等审核字段）与线上完全一致才跳过，
  否则写入待审快照并入队（与一次正常保存只加/更新 reference 等价）。已有 pending 的资产跳过且不覆盖；
  正文畸形、reference 字段非法、歧义/未知裸名、非法路径、名称首尾空白、归一化重名冲突、主文档非文本
  或 symlink 均按单项 failed（pending 时改为 pending-exists + 提醒），total = 处理数 + failed 数。
  --json 下成功与入口级失败返回同一个对象形状（schemaVersion/success/total/results/counts[/error]）。
  仅托管项目可用，未托管 exit 2 请先 ocean review init；连续执行幂等（第二次不新增队列条目）。

create/update 的 --reference:
  --reference <kind>:<name>[:<label>]（可重复）
  目标集合（kind+name）必须与正文 [[...]] 解析结果完全一致；
  label 覆盖落盘 relation（正文的 |旧 会被 --reference 的 :新 覆盖）。
  校验失败为用法错误（exit 2），不写盘、不改正文。`
}
