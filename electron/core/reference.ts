import { parse as parseYaml } from 'yaml'
import { formatYamlScalar, patchFrontmatter, splitFrontmatter } from './frontmatter-patch'
import { type AssetKind, isAssetKind } from './review-paths'

export interface AssetReference {
  type: AssetKind
  name: string
  relation?: string
}

export interface ParsedAssetReference extends AssetReference {
  // 裸名字同时命中同名技能与工作流时，按设计仍优先技能，但必须显式标记歧义。
  ambiguous?: true
  alternatives?: AssetReference[]
}

export type ReferenceDiagnosticCode =
  | 'ambiguous-bare-reference'
  | 'invalid-flow-json'
  | 'invalid-reference-field'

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
  // 正文/节点表/flow.json 解析出、但 YAML 未声明的引用。
  missing: AssetReference[]
  // YAML 声明、但正文/节点表/flow.json 未出现的引用。
  extra: AssetReference[]
  diagnostics: ReferenceDiagnostic[]
  error?: string
}

export interface ReferenceRewriteInput {
  kind: AssetKind
  name: string
  content: string
  flowJson?: string | null
  knownSkills?: readonly string[]
  knownWorkflows?: readonly string[]
}

export interface ReferenceRewriteResult {
  content: string
  references: ParsedAssetReference[]
  validation: ReferenceValidation
  diagnostics: ReferenceDiagnostic[]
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
  missing: AssetReference[]
  extra: AssetReference[]
  error?: string
}

const refKey = (reference: Pick<AssetReference, 'type' | 'name'>): string => `${reference.type}/${reference.name}`

function cleanRelation(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const relation = value.trim()
  return relation || undefined
}

function validName(name: string): boolean {
  if (!name || name.startsWith('/') || name.includes('\\')) return false
  return !name.split('/').some((seg) => !seg || seg === '.' || seg === '..')
}

function normalizeLegacyPrefix(rawPath: string): string {
  if (rawPath.startsWith('.knowledges/')) return `knowledges/${rawPath.slice('.knowledges/'.length)}`
  if (rawPath.startsWith('.pi/agents/')) return `agents/${rawPath.slice('.pi/agents/'.length)}`
  if (rawPath.startsWith('.claude/skills/')) return `skills/${rawPath.slice('.claude/skills/'.length)}`
  if (rawPath.startsWith('.workflows/')) return `workflows/${rawPath.slice('.workflows/'.length)}`
  return rawPath
}

function referenceFromPath(rawPath: string): AssetReference | null {
  let value = String(rawPath ?? '').trim()
  if (!value || value.startsWith('/') || value.includes('\\')) return null
  value = value.replace(/^\.\//, '')
  value = normalizeLegacyPrefix(value)
  const hasTrailingSlash = value.endsWith('/')
  value = value.replace(/\/+$/, '')
  const segs = value.split('/')
  if (segs.length < 2 || !segs.every((seg) => !!seg && seg !== '.' && seg !== '..')) return null

  const kind = segs[0]
  // codebases 与库引用不在六类资产引用关系中；它们既没有声明 type，也没有可定位的资产名。
  if (!isAssetKind(kind)) return null
  if (hasTrailingSlash && segs.length !== 2) return null

  if (kind === 'skills' || kind === 'workflows') {
    const primary = kind === 'skills' ? 'SKILL.md' : 'WORKFLOW.md'
    if (segs.length !== 2 && !(segs.length === 3 && segs[2] === primary)) return null
    // PR #138 之前选择器曾写入 skills/x.md / workflows/x.md；按目录型资产名归一到 x。
    const name = segs[1].replace(/\.md$/i, '')
    return validName(name) ? { type: kind, name } : null
  }

  if (kind === 'knowledges') {
    if (!segs[segs.length - 1].toLowerCase().endsWith('.md')) return null
    const name = segs.slice(1).join('/').replace(/\.md$/i, '')
    return validName(name) ? { type: kind, name } : null
  }

  if (segs.length !== 2 || !segs[1].toLowerCase().endsWith('.md')) return null
  const name = segs[1].replace(/\.md$/i, '')
  return validName(name) ? { type: kind, name } : null
}

function bareNameReference(rawName: string, options: ReferenceNameIndex): ParsedAssetReference | null {
  const name = String(rawName ?? '').trim()
  if (!name || name.includes('/') || name.includes('\\') || /\.md$/i.test(name)) return null
  const isSkill = !!options.skills?.includes(name)
  const isWorkflow = !!options.workflows?.includes(name)
  if (!isSkill && !isWorkflow) return null
  // 设计口径：按名字先查技能、再查工作流；同名时技能胜出，但标记 ambiguous 供调用方报告。
  if (isSkill) {
    return {
      type: 'skills',
      name,
      ...(isWorkflow
        ? {
            ambiguous: true as const,
            alternatives: [
              { type: 'skills' as const, name },
              { type: 'workflows' as const, name },
            ],
          }
        : {}),
    }
  }
  return { type: 'workflows', name }
}

function parseWikiReference(raw: string, options: ReferenceNameIndex): ParsedAssetReference | null {
  const pathReference = referenceFromPath(raw)
  if (pathReference) return pathReference
  return bareNameReference(raw, options)
}

const WIKI_LINK_RE = /\[\[(?:`([^`\n]+)`|([^\]|\n]+?))(?:\|([^\]\n]*))?\]\]/g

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

function collectBodyReferences(body: string, options: ReferenceNameIndex): ParsedAssetReference[] {
  const out: ParsedAssetReference[] = []
  WIKI_LINK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  const searchable = stripFencedCode(body)
  while ((match = WIKI_LINK_RE.exec(searchable)) !== null) {
    const raw = (match[1] ?? match[2] ?? '').trim()
    // path 必须由反引号包住；无 backtick 的 [[...]] 只保留“裸技能/流程名”这一种存量语法。
    const parsed = match[1] !== undefined ? parseWikiReference(raw, options) : bareNameReference(raw, options)
    if (!parsed) continue
    const relation = cleanRelation(match[3])
    out.push(relation ? { ...parsed, relation } : parsed)
  }
  return out
}

function sectionBody(body: string, heading: string): string {
  const lines = body.split(/\r?\n/)
  const headingRe = new RegExp(`^##\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`)
  const start = lines.findIndex((line) => headingRe.test(line))
  if (start < 0) return ''
  const out: string[] = []
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break
    out.push(lines[i])
  }
  return out.join('\n')
}

function tableCells(line: string): string[] {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return []
  return trimmed.slice(1, -1).split('|').map((cell) => cell.trim())
}

function collectWorkflowTableReferences(body: string): ParsedAssetReference[] {
  const section = sectionBody(body, '节点')
  if (!section) return []
  const out: ParsedAssetReference[] = []
  for (const line of section.split(/\r?\n/)) {
    const cells = tableCells(line)
    if (cells.length < 2) continue
    if (cells[0] === '节点名称' || /^-+$/.test(cells[0])) continue
    const code = /`([^`\n]+)`/g
    let match: RegExpExecArray | null
    while ((match = code.exec(cells[1])) !== null) {
      const parsed = referenceFromPath(match[1].trim())
      if (parsed) out.push(parsed)
    }
  }
  return out
}

function collectFlowReferences(
  flowJson: string | null | undefined,
): { references: AssetReference[]; diagnostics: ReferenceDiagnostic[] } {
  if (flowJson === undefined || flowJson === null || flowJson.trim() === '') return { references: [], diagnostics: [] }
  try {
    const flow = JSON.parse(flowJson)
    const references: AssetReference[] = []
    for (const node of Array.isArray(flow?.nodes) ? flow.nodes : []) {
      const raw = node?.data?.nodeRefPath
      if (typeof raw !== 'string' || !raw.trim()) continue
      const parsed = referenceFromPath(raw.trim())
      if (parsed) references.push(parsed)
    }
    return { references, diagnostics: [] }
  } catch (e: any) {
    return {
      references: [],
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

/**
 * 解析一份资产主文档的正文出向引用。
 *
 * - 支持 [[`path`]] / [[`path`|relation]]；无 backtick 的 [[...]] 只接受存量裸技能/流程名；
 * - 裸名字按技能、工作流顺序解析，同名时技能胜出并标记 ambiguous；
 * - workflows 额外读取 WORKFLOW.md 的节点表与 meta-data/flow.json 的 nodeRefPath；
 * - 局部节点（workflows/<name>/nodes/*.md）不是六类资产，不会产生引用。
 */
export function parseAssetReferences(
  kind: AssetKind,
  content: string,
  options: ParseReferenceOptions = {},
): ParsedAssetReference[] {
  const nameIndex: ReferenceNameIndex = { skills: options.skills, workflows: options.workflows }
  const body = splitFrontmatter(String(content ?? '')).body
  const references = collectBodyReferences(body, nameIndex)
  if (kind === 'workflows') {
    references.push(...collectWorkflowTableReferences(body))
    references.push(...collectFlowReferences(options.flowJson).references)
  }
  return dedupeReferences(references)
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
    parsed = parseYaml(field)?.reference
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
 * 从正文重算引用并覆盖 frontmatter；最后再读取声明做一次 round-trip 校验。
 * flow.json 损坏等无法完整解析的情况返回 error，调用方可单项跳过。
 */
export function rewriteAssetReferences(input: ReferenceRewriteInput): ReferenceRewriteResult {
  const references = parseAssetReferences(input.kind, input.content, {
    name: input.name,
    flowJson: input.flowJson,
    skills: input.knownSkills,
    workflows: input.knownWorkflows,
  })
  const flowDiagnostics = input.kind === 'workflows'
    ? collectFlowReferences(input.flowJson).diagnostics
    : []
  const diagnostics: ReferenceDiagnostic[] = [
    ...flowDiagnostics,
    ...references
      .filter((reference) => reference.ambiguous)
      .map((reference) => ({
        code: 'ambiguous-bare-reference' as const,
        severity: 'warning' as const,
        message: `裸名字 ${reference.name} 同时命中技能与工作流，已按设计优先技能`,
        reference: { type: reference.type, name: reference.name },
        alternatives: reference.alternatives,
      })),
  ]
  if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
    return {
      content: input.content,
      references,
      validation: { valid: false, missing: [], extra: [], diagnostics },
      diagnostics,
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
}): ReferenceFilesRewriteResult {
  const primaryPath = primaryRelPathForFiles(input.kind, input.files)
  if (!primaryPath) {
    return {
      files: [...input.files],
      changed: false,
      primaryPath,
      references: [],
      diagnostics: [],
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
  })
  return {
    files: input.files.map((file) => file.relPath === primaryPath ? { ...file, content: rewritten.content } : file),
    changed: rewritten.content !== primary.content,
    primaryPath,
    references: rewritten.references,
    diagnostics: rewritten.diagnostics,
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
}): ReferenceValidation & { references: ParsedAssetReference[] } {
  const primaryPath = primaryRelPathForFiles(input.kind, input.files)
  if (!primaryPath) {
    return {
      valid: false,
      missing: [],
      extra: [],
      diagnostics: [],
      references: [],
      error: '没有可校验 reference 的主 Markdown',
    }
  }
  const primary = input.files.find((file) => file.relPath === primaryPath)!
  const flowJson = input.kind === 'workflows'
    ? input.files.find((file) => file.relPath === 'meta-data/flow.json')?.content
    : undefined
  const references = parseAssetReferences(input.kind, primary.content, {
    name: input.name,
    flowJson,
    skills: input.knownSkills,
    workflows: input.knownWorkflows,
  })
  const flowDiagnostics = input.kind === 'workflows'
    ? collectFlowReferences(flowJson).diagnostics
    : []
  const validation = validateAssetReferences(primary.content, references)
  const diagnostics = [...flowDiagnostics, ...validation.diagnostics]
  const fatal = diagnostics.find((diagnostic) => diagnostic.severity === 'error')
  return {
    ...validation,
    valid: validation.valid && !fatal,
    diagnostics,
    references,
    ...(fatal ? { error: fatal.message } : validation.error ? { error: validation.error } : {}),
  }
}
