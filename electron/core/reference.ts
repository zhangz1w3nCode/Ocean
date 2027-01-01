import { parseDocument } from 'yaml'
import { formatYamlScalar, patchFrontmatter, splitFrontmatter } from './frontmatter-patch'
import { ASSET_KINDS, type AssetKind, isAssetKind } from './review-paths'

export interface AssetReference {
  type: AssetKind
  name: string
  relation?: string
}

export interface ParsedAssetReference extends AssetReference {
  // 可解析引用永远是确定的 type+name；歧义裸名字进入 UnresolvedReferenceLink。
}

export type IgnoredReferenceReason = 'library' | 'codebase' | 'index' | 'local-workflow-node' | 'non-asset'

export interface IgnoredReferenceLink {
  raw: string
  reason: IgnoredReferenceReason
  relation?: string
}

export type UnresolvedReferenceReason =
  | 'ambiguous-bare-name'
  | 'unknown-bare-name'
  | 'invalid-path'
  | 'malformed-wikilink'

export interface UnresolvedReferenceLink {
  raw: string
  reason: UnresolvedReferenceReason
  relation?: string
  candidates?: AssetReference[]
}

export interface ReferenceParseReport {
  references: ParsedAssetReference[]
  ignored: IgnoredReferenceLink[]
  unresolved: UnresolvedReferenceLink[]
  diagnostics: ReferenceDiagnostic[]
}

export type ReferenceDiagnosticCode =
  | 'invalid-flow-json'
  | 'invalid-reference-field'
  | 'malformed-wikilink'

export interface ReferenceDiagnostic {
  code: ReferenceDiagnosticCode
  message: string
  severity: 'warning' | 'error'
  reference?: AssetReference
  alternatives?: AssetReference[]
}

export interface ReferenceNameIndex {
  skills?: readonly string[]
  workflows?: readonly string[]
}

export interface ParseReferenceOptions extends ReferenceNameIndex {
  // 工作流名用于识别/排除局部节点路径；其它 kind 可省略。
  name?: string
  // workflows/<name>/meta-data/flow.json 的原始内容。
  flowJson?: string | null
}

export interface ReferenceValidation {
  valid: boolean
  // 正文/flow.json 解析出、但 YAML 未声明的引用。
  missing: AssetReference[]
  // YAML 声明、但正文/flow.json 未出现的引用。
  extra: AssetReference[]
  diagnostics: ReferenceDiagnostic[]
  error?: string
}

// 按 `<type>/<name>` 键覆盖生成 reference 的 relation 标签。
// CLI 的 --reference <kind>:<name>:<label> 用它把 label 落到 YAML（参数只做校验与关系覆盖）。
export type ReferenceRelationOverrides = Readonly<Record<string, string>>

export interface ReferenceRewriteInput {
  kind: AssetKind
  name: string
  content: string
  flowJson?: string | null
  knownSkills?: readonly string[]
  knownWorkflows?: readonly string[]
  relationOverrides?: ReferenceRelationOverrides
}

export interface ReferenceRewriteResult {
  content: string
  references: ParsedAssetReference[]
  validation: ReferenceValidation
  diagnostics: ReferenceDiagnostic[]
  ignored: IgnoredReferenceLink[]
  unresolved: UnresolvedReferenceLink[]
  error?: string
}

export interface ReferenceFile {
  relPath: string
  content: string
}

export interface ReferenceFilesRewriteResult {
  files: ReferenceFile[]
  changed: boolean
  primaryPath: string | null
  references: ParsedAssetReference[]
  diagnostics: ReferenceDiagnostic[]
  ignored: IgnoredReferenceLink[]
  unresolved: UnresolvedReferenceLink[]
  missing: AssetReference[]
  extra: AssetReference[]
  error?: string
}

const refKey = (reference: Pick<AssetReference, 'type' | 'name'>): string => `${reference.type}/${reference.name}`

export const referenceKey = (reference: Pick<AssetReference, 'type' | 'name'>): string => refKey(reference)

/** 引用目标在 .ocean/ 下的规范主文档路径；用于图中 missing 节点。 */
export function referenceAssetPath(reference: Pick<AssetReference, 'type' | 'name'>): string {
  if (reference.type === 'skills') return `skills/${reference.name}/SKILL.md`
  if (reference.type === 'workflows') return `workflows/${reference.name}/WORKFLOW.md`
  if (reference.type === 'knowledges') return `knowledges/${reference.name}.md`
  return `${reference.type}/${reference.name}.md`
}

function cleanRelation(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const relation = value.trim()
  return relation || undefined
}

function validName(name: string): boolean {
  if (!name || name.startsWith('/') || name.includes('\\')) return false
  return !name.split('/').some((seg) => !seg || seg === '.' || seg === '..')
}

// 六类资产的磁盘目录都带前导点（.ocean/.<kind>/…）。正文路径式引用允许直接写
// `.kind/<name>`，统一归一到复数 kind 后再按 kind 解析；同时保留历史别名
// .pi/agents/ 与 .claude/skills/。之前只归一了 .knowledges/.workflows，导致
// .nodes/.resources/.agents/.skills 被当成未知 kind（non-asset）而静默丢弃。
const DOT_KIND_PREFIXES: ReadonlyArray<readonly [string, AssetKind]> =
  ASSET_KINDS.map((kind) => [`.${kind}/`, kind] as const)

// 真正的历史前缀只来自旧桌面端的 harness 目录；`.kind/` 是当前支持的路径简写，
// 不是 legacy。doctor 的旧前缀告警复用这一份清单，避免两处口径再次漂移。
export const LEGACY_ASSET_PREFIXES = ['.pi/', '.claude/'] as const

function normalizeLegacyPrefix(rawPath: string): string {
  for (const [prefix, kind] of DOT_KIND_PREFIXES) {
    if (rawPath.startsWith(prefix)) return `${kind}/${rawPath.slice(prefix.length)}`
  }
  if (rawPath.startsWith('.pi/agents/')) return `agents/${rawPath.slice('.pi/agents/'.length)}`
  if (rawPath.startsWith('.claude/skills/')) return `skills/${rawPath.slice('.claude/skills/'.length)}`
  return rawPath
}

type PathResolution =
  | { status: 'resolved'; reference: AssetReference }
  | { status: 'ignored'; reason: IgnoredReferenceReason }
  | { status: 'unresolved'; reason: UnresolvedReferenceReason; candidates?: AssetReference[] }

function resolveReferencePath(rawPath: string): PathResolution {
  let value = String(rawPath ?? '').trim()
  if (!value || value.startsWith('/') || value.includes('\\')) {
    return { status: 'unresolved', reason: 'invalid-path' }
  }
  value = value.replace(/^\.\//, '')
  value = normalizeLegacyPrefix(value)
  const hasTrailingSlash = value.endsWith('/')
  value = value.replace(/\/+$/, '')
  const segs = value.split('/')
  if (!segs.every((seg) => !!seg && seg !== '.' && seg !== '..')) {
    return { status: 'unresolved', reason: 'invalid-path' }
  }

  const kind = segs[0]
  if (kind === 'codebases') return { status: 'ignored', reason: 'codebase' }
  if (isAssetKind(kind) && segs.length === 1) return { status: 'ignored', reason: 'library' }
  // codebases 与库引用不在六类资产引用关系中；它们既没有声明 type，也没有可定位的资产名。
  if (!isAssetKind(kind)) return { status: 'ignored', reason: 'non-asset' }
  if (hasTrailingSlash && segs.length !== 2) return { status: 'ignored', reason: 'non-asset' }

  if (kind === 'skills' || kind === 'workflows') {
    const primary = kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md'
    if (segs.length !== 2 && !(segs.length === 3 && segs[2] === primary)) {
      return {
        status: 'ignored',
        reason: kind === 'workflows' && segs[2] === 'nodes' ? 'local-workflow-node' : 'non-asset',
      }
    }
    // PR #138 之前选择器曾写入 skills/x.md / workflows/x.md；按目录型资产名归一到 x。
    const name = segs[1].replace(/\.md$/i, '')
    return validName(name)
      ? { status: 'resolved', reference: { type: kind, name } }
      : { status: 'unresolved', reason: 'invalid-path' }
  }

  // 单文件资产（nodes/resources/agents/knowledges）：路径式 `.kind/<name>`，
  // 带不带 .md 都可。末尾 `/` 表示库级目录链接，不是单文件资产引用。
  if (hasTrailingSlash || segs.length < 2) return { status: 'ignored', reason: 'non-asset' }

  if (kind === 'knowledges') {
    // 知识允许 domain 子目录，按剩余段拼成相对路径（同样允许省略 .md）。
    const name = segs.slice(1).join('/').replace(/\.md$/i, '')
    if (name.toLowerCase() === 'index') return { status: 'ignored', reason: 'index' }
    return validName(name)
      ? { status: 'resolved', reference: { type: kind, name } }
      : { status: 'unresolved', reason: 'invalid-path' }
  }

  // nodes/resources/agents：单文件资产名不允许含 '/'。
  if (segs.length !== 2) return { status: 'ignored', reason: 'non-asset' }
  const name = segs[1].replace(/\.md$/i, '')
  return validName(name)
    ? { status: 'resolved', reference: { type: kind, name } }
    : { status: 'unresolved', reason: 'invalid-path' }
}

type BareResolution =
  | { status: 'resolved'; reference: AssetReference }
  | { status: 'unresolved'; reason: UnresolvedReferenceReason; candidates?: AssetReference[] }

function resolveBareName(rawName: string, options: ReferenceNameIndex): BareResolution {
  const name = String(rawName ?? '').trim()
  if (!name || name.includes('/') || name.includes('\\') || /\.md$/i.test(name)) {
    return { status: 'unresolved', reason: 'invalid-path' }
  }
  const isSkill = !!options.skills?.includes(name)
  const isWorkflow = !!options.workflows?.includes(name)
  if (!isSkill && !isWorkflow) return { status: 'unresolved', reason: 'unknown-bare-name' }
  if (isSkill && isWorkflow) {
    return {
      status: 'unresolved',
      reason: 'ambiguous-bare-name',
      candidates: [{ type: 'skills', name }, { type: 'workflows', name }],
    }
  }
  return { status: 'resolved', reference: { type: isSkill ? 'skills' : 'workflows', name } }
}

const WIKI_LINK_RE = /\[\[(?:`([^`\n]+)`|([^\]|\n]+?))(?:\|((?:[^\]\n]|\](?!\]))*))?\]\]/g

// 围栏代码块中的 [[...]] 是示例/代码，不是正文引用。只剔除 fenced block；
// 行内反引号必须保留，因为路径本身就写在 [[`path`]] 的反引号中。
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

function collectBodyReferences(body: string, options: ReferenceNameIndex): ReferenceParseReport {
  const report: ReferenceParseReport = { references: [], ignored: [], unresolved: [], diagnostics: [] }
  WIKI_LINK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  const searchable = stripFencedCode(body)
  const coveredStarts = new Set<number>()

  const addMalformed = (start: number, raw: string): void => {
    coveredStarts.add(start)
    report.unresolved.push({ raw: raw.trim(), reason: 'malformed-wikilink' })
    report.diagnostics.push({
      code: 'malformed-wikilink',
      severity: 'warning',
      message: `无法解析的 WikiLink，已进入 unresolved: ${raw.trim().slice(0, 120)}`,
    })
  }

  while ((match = WIKI_LINK_RE.exec(searchable)) !== null) {
    coveredStarts.add(match.index)
    const raw = (match[1] ?? match[2] ?? '').trim()
    const relation = cleanRelation(match[3])

    // relation 中出现连续 ]] 时，正则会先匹配一个较短的合法前缀；
    // 若闭合后同一行、下一个 [[ 之前仍出现 ]]，把整段判为 malformed，禁止静默截断。
    const nextOpen = searchable.indexOf('[[', match.index + match[0].length)
    const lineEnd = searchable.indexOf('\n', match.index + match[0].length)
    const boundary = Math.min(
      nextOpen >= 0 ? nextOpen : Number.POSITIVE_INFINITY,
      lineEnd >= 0 ? lineEnd : Number.POSITIVE_INFINITY,
    )
    const tail = searchable.slice(match.index + match[0].length, boundary)
    const extraClose = tail.indexOf(']]')
    if (extraClose >= 0) {
      const end = match.index + match[0].length + extraClose + 2
      addMalformed(match.index, searchable.slice(match.index, end))
      continue
    }

    // path 必须由反引号包住；无 backtick 的 [[...]] 只保留存量裸技能/流程名。
    const resolved = match[1] !== undefined ? resolveReferencePath(raw) : resolveBareName(raw, options)
    if (resolved.status === 'resolved') {
      report.references.push(relation ? { ...resolved.reference, relation } : resolved.reference)
    } else if (resolved.status === 'ignored') {
      report.ignored.push({ raw, reason: resolved.reason, ...(relation ? { relation } : {}) })
    } else {
      report.unresolved.push({
        raw,
        reason: resolved.reason,
        ...(relation ? { relation } : {}),
        ...(resolved.candidates ? { candidates: resolved.candidates } : {}),
      })
    }
  }

  // 补偿扫描：凡是未被合法/已诊断匹配覆盖的 [[ 都进入 unresolved，避免整条引用静默消失。
  const openRe = /\[\[/g
  while ((match = openRe.exec(searchable)) !== null) {
    if (coveredStarts.has(match.index)) continue
    const nextOpen = searchable.indexOf('[[', match.index + 2)
    const lineEnd = searchable.indexOf('\n', match.index + 2)
    const boundary = Math.min(
      nextOpen >= 0 ? nextOpen : Number.POSITIVE_INFINITY,
      lineEnd >= 0 ? lineEnd : Number.POSITIVE_INFINITY,
    )
    addMalformed(match.index, searchable.slice(match.index, boundary))
  }
  return report
}

function collectFlowReferences(
  flowJson: string | null | undefined,
): ReferenceParseReport {
  if (flowJson === undefined || flowJson === null || flowJson.trim() === '') {
    return { references: [], ignored: [], unresolved: [], diagnostics: [] }
  }
  try {
    const flow = JSON.parse(flowJson)
    const report: ReferenceParseReport = { references: [], ignored: [], unresolved: [], diagnostics: [] }
    for (const node of Array.isArray(flow?.nodes) ? flow.nodes : []) {
      const raw = node?.data?.nodeRefPath
      if (typeof raw !== 'string' || !raw.trim()) continue
      const value = raw.trim()
      // 局部节点即使历史数据里保留了 nodeRefPath，也不是全局节点资产；必须先按
      // type/isLocal 排除，否则 `.nodes/local.md` 归一后会生成 workflows/w -> nodes/local 伪边。
      if (node?.type === 'local' || node?.data?.isLocal === true) {
        report.ignored.push({ raw: value, reason: 'local-workflow-node' })
        continue
      }
      // 只有设计约定的 business 节点代表全局节点；process/decision/start/end 上的
      // nodeRefPath 是历史残留或流程文本，不进入引用图。
      if (node?.type !== 'business') {
        report.ignored.push({ raw: value, reason: 'non-asset' })
        continue
      }
      const resolved = resolveReferencePath(value)
      // 工作流只消费全局节点路径（nodes/<name>.md）；其它类型一律忽略。
      if (resolved.status === 'resolved' && resolved.reference.type === 'nodes') {
        report.references.push(resolved.reference)
      } else if (resolved.status === 'ignored') report.ignored.push({ raw: value, reason: resolved.reason })
      else if (resolved.status === 'resolved') report.ignored.push({ raw: value, reason: 'non-asset' })
      else report.unresolved.push({ raw: value, reason: resolved.reason })
    }
    return report
  } catch (e: any) {
    return {
      references: [],
      ignored: [],
      unresolved: [],
      diagnostics: [
        {
          code: 'invalid-flow-json',
          severity: 'error',
          message: `meta-data/flow.json 不是合法 JSON: ${e?.message ?? String(e)}`,
        },
      ],
    }
  }
}

function dedupeReferences(references: readonly ParsedAssetReference[]): ParsedAssetReference[] {
  const out: ParsedAssetReference[] = []
  const seen = new Set<string>()
  for (const reference of references) {
    const key = refKey(reference)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(reference)
  }
  return out
}

function dedupeIgnored(links: readonly IgnoredReferenceLink[]): IgnoredReferenceLink[] {
  const seen = new Set<string>()
  return links.filter((link) => {
    // relation 不参与展示；同一链接换 relation 不应产生两条完全相同的 warning。
    const key = `${link.reason}\0${link.raw}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function dedupeUnresolved(links: readonly UnresolvedReferenceLink[]): UnresolvedReferenceLink[] {
  const seen = new Set<string>()
  return links.filter((link) => {
    // 同上：CLI/doctor 的展示键是 raw+reason，relation 只是自由文本标签。
    const key = `${link.reason}\0${link.raw}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * 解析一份资产主文档的正文出向引用。
 *
 * - 支持 [[`path`]] / [[`path`|relation]]；无 backtick 的 [[...]] 只接受存量裸技能/流程名；
 * - 裸名字按技能、工作流顺序解析；同名歧义与未知裸名字进入 unresolved，不写入 reference；
 * - workflows 额外读取 meta-data/flow.json 中 nodeRefPath 指向全局节点（nodes/<name>.md）的条目；
 *   WORKFLOW.md 节点表、局部节点与流程文本不计入；
 */
export function parseAssetReferencesDetailed(
  kind: AssetKind,
  content: string,
  options: ParseReferenceOptions = {},
): ReferenceParseReport {
  const nameIndex: ReferenceNameIndex = { skills: options.skills, workflows: options.workflows }
  const body = splitFrontmatter(String(content ?? '')).body
  const report = collectBodyReferences(body, nameIndex)
  if (kind === 'workflows') {
    const flow = collectFlowReferences(options.flowJson)
    report.references.push(...flow.references)
    report.ignored.push(...flow.ignored)
    report.unresolved.push(...flow.unresolved)
    report.diagnostics.push(...flow.diagnostics)
  }
  return {
    references: dedupeReferences(report.references),
    ignored: dedupeIgnored(report.ignored),
    unresolved: dedupeUnresolved(report.unresolved),
    diagnostics: report.diagnostics,
  }
}

export function parseAssetReferences(
  kind: AssetKind,
  content: string,
  options: ParseReferenceOptions = {},
): ParsedAssetReference[] {
  return parseAssetReferencesDetailed(kind, content, options).references
}

function extractDeclaredField(raw: string): string | null {
  const parts = splitFrontmatter(raw)
  if (!parts.hasFrontmatter) return null
  const lines = parts.fields.split(/\r?\n/)
  const idx = lines.findIndex((line) => /^reference\s*:/.test(line))
  if (idx < 0) return null
  const block = [lines[idx]]
  for (let i = idx + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s/.test(line) || line.trim() === '') {
      block.push(line)
      continue
    }
    break
  }
  return block.join('\n')
}

function declaredFieldCount(content: string): number {
  const parts = splitFrontmatter(content)
  if (!parts.hasFrontmatter) return 0
  return parts.fields.split(/\r?\n/).filter((line) => /^reference\s*:/.test(line)).length
}

/** 主文档是否存在顶层 reference 字段；用于区分“旧快照未生成”与“已生成但内容不一致”。 */
export function hasDeclaredReferenceField(content: string): boolean {
  return declaredFieldCount(content) > 0
}

function stripReferenceFields(content: string): string {
  let next = content
  // patchFrontmatter 一次只删第一个同名字段；循环清掉历史坏数据中的重复 key。
  while (declaredFieldCount(next) > 0) {
    const stripped = patchFrontmatter(next, { reference: undefined })
    if (stripped === next) break
    next = stripped
  }
  return next
}

export function readDeclaredReferences(content: string): {
  references: AssetReference[]
  diagnostics: ReferenceDiagnostic[]
  error?: string
} {
  const field = extractDeclaredField(content)
  if (field === null) return { references: [], diagnostics: [] }
  const count = declaredFieldCount(content)
  if (count > 1) {
    const message = `reference 字段重复 ${count} 次，拒绝按首个字段猜测`
    return {
      references: [],
      diagnostics: [{ code: 'invalid-reference-field', severity: 'error', message }],
      error: message,
    }
  }
  let parsed: any
  try {
    const document = parseDocument(field)
    if (document.errors.length > 0) throw document.errors[0]
    parsed = (document.toJS() as any)?.reference
  } catch (e: any) {
    const message = `reference 字段不是合法 YAML: ${e?.message ?? String(e)}`
    return {
      references: [],
      diagnostics: [{ code: 'invalid-reference-field', severity: 'error', message }],
      error: message,
    }
  }
  if (parsed === undefined || parsed === null) return { references: [], diagnostics: [] }
  if (!Array.isArray(parsed)) {
    const message = 'reference 字段必须是数组'
    return {
      references: [],
      diagnostics: [{ code: 'invalid-reference-field', severity: 'error', message }],
      error: message,
    }
  }
  const references: AssetReference[] = []
  for (const item of parsed) {
    const type = typeof item?.type === 'string' ? item.type.trim() : ''
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    if (!isAssetKind(type) || !validName(name)) {
      const message = `reference 项缺少合法的 type/name: ${JSON.stringify(item)}`
      return {
        references: [],
        diagnostics: [{ code: 'invalid-reference-field', severity: 'error', message }],
        error: message,
      }
    }
    const relation = cleanRelation(item?.relation)
    references.push({ type: type as AssetKind, name, ...(relation ? { relation } : {}) })
  }
  return { references, diagnostics: [] }
}

/**
 * 只按 type+name 比较声明与实际；relation 是自由文本标签，不参与一致性判定。
 */
export function diffReferenceSets(
  actual: readonly AssetReference[],
  declared: readonly AssetReference[],
): { missing: AssetReference[]; extra: AssetReference[] } {
  const actualMap = new Map<string, AssetReference>()
  const declaredMap = new Map<string, AssetReference>()
  for (const ref of actual) if (!actualMap.has(refKey(ref))) actualMap.set(refKey(ref), ref)
  for (const ref of declared) if (!declaredMap.has(refKey(ref))) declaredMap.set(refKey(ref), ref)
  return {
    missing: [...actualMap.entries()].filter(([key]) => !declaredMap.has(key)).map(([, ref]) => ref),
    extra: [...declaredMap.entries()].filter(([key]) => !actualMap.has(key)).map(([, ref]) => ref),
  }
}

export function validateAssetReferences(content: string, actual: readonly AssetReference[]): ReferenceValidation {
  const declared = readDeclaredReferences(content)
  if (declared.error) {
    return {
      valid: false,
      missing: [...actual],
      extra: [],
      diagnostics: declared.diagnostics,
      error: declared.error,
    }
  }
  const diff = diffReferenceSets(actual, declared.references)
  return {
    valid: diff.missing.length === 0 && diff.extra.length === 0,
    missing: diff.missing,
    extra: diff.extra,
    diagnostics: declared.diagnostics,
    ...(diff.missing.length || diff.extra.length
      ? { error: `reference 声明与实际引用不一致（缺失 ${diff.missing.length}，多余 ${diff.extra.length}）` }
      : {}),
  }
}

function renderReferenceItem(reference: AssetReference): string {
  // 当前用 YAML flow mapping 渲染；普通标量里出现 , [ ] { } 时必须显式加引号，
  // 否则 relation/name 中的逗号会被 YAML 当成下一项。
  const flowScalar = (value: string): string =>
    /[,[\]{}]/.test(value) ? JSON.stringify(value) : formatYamlScalar(value)
  const fields = [
    `type: ${flowScalar(reference.type)}`,
    `name: ${flowScalar(reference.name)}`,
  ]
  if (reference.relation) fields.push(`relation: ${flowScalar(reference.relation)}`)
  return `{ ${fields.join(', ')} }`
}

/**
 * 覆盖主文档 frontmatter 的 reference 字段。
 *
 * - 有引用：写成一行 YAML flow sequence（JSON 兼容），不碰其它字段与正文；
 * - 无引用：删除 reference 字段；原本没有该字段时不改一个字节。
 */
export function renderReferenceFrontmatter(content: string, references: readonly AssetReference[]): string {
  const unique = dedupeReferences(references as readonly ParsedAssetReference[])
  const base = stripReferenceFields(content)
  if (unique.length === 0) {
    // patchFrontmatter 在无 frontmatter 时会为“写入字段”创建块；空引用且原本无块时应逐字节不改。
    return base
  }
  const raw = `[${unique.map(renderReferenceItem).join(', ')}]`
  return patchFrontmatter(base, { reference: { raw } })
}

/**
 * 只按 type/name 覆盖 relation；未命中的 override 忽略（集合校验由调用方负责）。
 * 空字符串表示清除 relation；未提供 label 的引用保持正文/flow 原样。
 */
function applyRelationOverrides(
  references: readonly ParsedAssetReference[],
  overrides: ReferenceRelationOverrides | undefined,
): ParsedAssetReference[] {
  if (!overrides) return [...references]
  return references.map((reference) => {
    const key = refKey(reference)
    if (!Object.prototype.hasOwnProperty.call(overrides, key)) return reference
    const relation = overrides[key]
    if (!relation) return { type: reference.type, name: reference.name }
    return { ...reference, relation }
  })
}

/**
 * 从正文重算引用并覆盖 frontmatter；最后再读取声明做一次 round-trip 校验。
 * flow.json 损坏等无法完整解析的情况返回 error，调用方可单项跳过。
 */
export function rewriteAssetReferences(input: ReferenceRewriteInput): ReferenceRewriteResult {
  const report = parseAssetReferencesDetailed(input.kind, input.content, {
    name: input.name,
    flowJson: input.flowJson,
    skills: input.knownSkills,
    workflows: input.knownWorkflows,
  })
  const references = applyRelationOverrides(report.references, input.relationOverrides)
  const diagnostics = report.diagnostics
  if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
    return {
      content: input.content,
      references,
      validation: { valid: false, missing: [], extra: [], diagnostics },
      diagnostics,
      ignored: report.ignored,
      unresolved: report.unresolved,
      error: diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message,
    }
  }
  const content = renderReferenceFrontmatter(input.content, references)
  const validation = validateAssetReferences(content, references)
  return {
    content,
    references,
    validation,
    diagnostics: [...diagnostics, ...validation.diagnostics],
    ignored: report.ignored,
    unresolved: report.unresolved,
    ...(validation.valid ? {} : { error: validation.error || 'reference 校验失败' }),
  }
}

function primaryRelPathForFiles(kind: AssetKind, files: readonly ReferenceFile[]): string | null {
  if (kind === 'skills') return files.find((file) => file.relPath === 'SKILL.md')?.relPath ?? null
  if (kind === 'workflows') return files.find((file) => file.relPath === 'WORKFLOW.md')?.relPath ?? null
  return files.find((file) => file.relPath.toLowerCase().endsWith('.md'))?.relPath ?? null
}

/** 对一条资产快照/编辑稿的主文档重算 reference，返回新文件数组（其余文件原样保留）。 */
export function rewriteReferenceFiles(input: {
  kind: AssetKind
  name: string
  files: readonly ReferenceFile[]
  knownSkills?: readonly string[]
  knownWorkflows?: readonly string[]
  relationOverrides?: ReferenceRelationOverrides
}): ReferenceFilesRewriteResult {
  const primaryPath = primaryRelPathForFiles(input.kind, input.files)
  if (!primaryPath) {
    return {
      files: [...input.files],
      changed: false,
      primaryPath,
      references: [],
      diagnostics: [],
      ignored: [],
      unresolved: [],
      missing: [],
      extra: [],
      error: '没有可生成 reference 的主 Markdown',
    }
  }
  const primary = input.files.find((file) => file.relPath === primaryPath)!
  const flowJson = input.kind === 'workflows'
    ? input.files.find((file) => file.relPath === 'meta-data/flow.json')?.content
    : undefined
  const rewritten = rewriteAssetReferences({
    kind: input.kind,
    name: input.name,
    content: primary.content,
    flowJson,
    knownSkills: input.knownSkills,
    knownWorkflows: input.knownWorkflows,
    relationOverrides: input.relationOverrides,
  })
  return {
    files: input.files.map((file) => file.relPath === primaryPath ? { ...file, content: rewritten.content } : file),
    changed: rewritten.content !== primary.content,
    primaryPath,
    references: rewritten.references,
    diagnostics: rewritten.diagnostics,
    ignored: rewritten.ignored,
    unresolved: rewritten.unresolved,
    missing: rewritten.validation.missing,
    extra: rewritten.validation.extra,
    ...(rewritten.error ? { error: rewritten.error } : {}),
  }
}

/** 校验一条资产快照/编辑稿内的声明是否与正文解析集合一致。 */
export function validateReferenceFiles(input: {
  kind: AssetKind
  name: string
  files: readonly ReferenceFile[]
  knownSkills?: readonly string[]
  knownWorkflows?: readonly string[]
}): ReferenceValidation & {
  references: ParsedAssetReference[]
  ignored: IgnoredReferenceLink[]
  unresolved: UnresolvedReferenceLink[]
} {
  const primaryPath = primaryRelPathForFiles(input.kind, input.files)
  if (!primaryPath) {
    return {
      valid: false,
      missing: [],
      extra: [],
      diagnostics: [],
      references: [],
      ignored: [],
      unresolved: [],
      error: '没有可校验 reference 的主 Markdown',
    }
  }
  const primary = input.files.find((file) => file.relPath === primaryPath)!
  const flowJson = input.kind === 'workflows'
    ? input.files.find((file) => file.relPath === 'meta-data/flow.json')?.content
    : undefined
  const report = parseAssetReferencesDetailed(input.kind, primary.content, {
    name: input.name,
    flowJson,
    skills: input.knownSkills,
    workflows: input.knownWorkflows,
  })
  const validation = validateAssetReferences(primary.content, report.references)
  const diagnostics = [...report.diagnostics, ...validation.diagnostics]
  const fatal = diagnostics.find((diagnostic) => diagnostic.severity === 'error')
  return {
    ...validation,
    valid: validation.valid && !fatal,
    diagnostics,
    references: report.references,
    ignored: report.ignored,
    unresolved: report.unresolved,
    ...(fatal ? { error: fatal.message } : validation.error ? { error: validation.error } : {}),
  }
}
