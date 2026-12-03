/**
 * 资产 diff 的唯一实现（行级 unified diff + 审核字段剥离）。
 *
 * 两处共用这一份：
 * - CLI `ocean review diff` / `ocean review show --diff`：待审快照 vs 线上已通过版本
 * - 桌面端审核弹窗：react-diff-viewer 的 oldValue/newValue 也走 stripReviewFields
 *
 * **本文件必须保持无 node / electron 依赖**：渲染进程（src/components/review）直接 import 它，
 * 一旦引入 fs / child_process，浏览器构建会失败。与 electron/core/workflow-validate.ts 同一约定：
 * 取数（读文件）留在 review-actions.ts，这里只做纯文本计算。
 */
import { splitFrontmatter } from './frontmatter-patch'
import { setFrontmatterFields } from './review-frontmatter'

// 审核流程自己写入的三个字段：它们的 pending → approved 变化是噪声，不是待审内容
export const REVIEW_FIELDS = ['reviewStatus', 'reviewedAt', 'reviewReason'] as const

// 提示文案（stdout 之外单独一行，不混进 diff 正文）
export const REVIEW_FIELDS_NOTE = '已忽略审核字段（reviewStatus / reviewedAt / reviewReason）'

const REVIEW_FIELD_LINE_RE = new RegExp(`^(?:${REVIEW_FIELDS.join('|')})\\s*:`)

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

export interface LineDiffResult {
  diff: string
  adds: number
  dels: number
}

export interface DiffLabels {
  // 缺省 'a' / 'b'；调用方传 'a/<relPath>' / 'b/<relPath>' 才是标准呈现
  oldLabel?: string
  newLabel?: string
}

// 一行的比较键：正文 + 「末行缺换行」标记（`a\nb` 与 `a\nb\n` 是不同内容，git 也是这么判的）
interface DiffLine {
  text: string
  noEol: boolean
}

type OpKind = ' ' | '-' | '+'

interface Op {
  kind: OpKind
  text: string
  noEol: boolean
}

const NO_EOL_MARKER = '\\ No newline at end of file'

const sameLine = (x: DiffLine, y: DiffLine): boolean => x.text === y.text && x.noEol === y.noEol

// 行切分：CRLF 与 LF 视为同一行（审核关心内容，不关心行尾风格；否则一个 CRLF 文件会整篇标红），
// 但「最后一行没有换行」是真实差异，单独标记并在输出里补 `\ No newline at end of file`。
function splitLines(text: string): DiffLine[] {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n')
  if (normalized === '') return []
  const raw = normalized.split('\n')
  const endsWithNewline = raw[raw.length - 1] === ''
  if (endsWithNewline) raw.pop()
  const last = raw.length - 1
  return raw.map((t, i) => ({ text: t, noEol: !endsWithNewline && i === last }))
}

// 行级 LCS 编辑脚本（前端 buildUnifiedDiff 那份 DP 的可移植版本，改用 TypedArray 省内存）
function buildOps(a: DiffLine[], b: DiffLine[]): Op[] {
  const n = a.length
  const m = b.length
  const dp: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]
    const next = dp[i + 1]
    for (let j = m - 1; j >= 0; j--) {
      row[j] = sameLine(a[i], b[j]) ? next[j + 1] + 1 : Math.max(next[j], row[j + 1])
    }
  }

  const ops: Op[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (sameLine(a[i], b[j])) {
      ops.push({ kind: ' ', text: a[i].text, noEol: a[i].noEol })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: '-', text: a[i].text, noEol: a[i].noEol })
      i += 1
    } else {
      ops.push({ kind: '+', text: b[j].text, noEol: b[j].noEol })
      j += 1
    }
  }
  while (i < n) {
    ops.push({ kind: '-', text: a[i].text, noEol: a[i].noEol })
    i += 1
  }
  while (j < m) {
    ops.push({ kind: '+', text: b[j].text, noEol: b[j].noEol })
    j += 1
  }
  return ops
}

// 改动分组：两处改动之间的公共行数 <= 2*context 时并进同一个 hunk（与 GNU diff / git 一致）
function buildHunks(ops: Op[], context: number): Array<{ from: number; to: number }> {
  const groups: Array<{ start: number; end: number }> = []
  ops.forEach((op, idx) => {
    if (op.kind === ' ') return
    const last = groups[groups.length - 1]
    if (last && idx - last.end - 1 <= context * 2) last.end = idx
    else groups.push({ start: idx, end: idx })
  })
  return groups.map((group) => ({
    from: Math.max(0, group.start - context),
    to: Math.min(ops.length - 1, group.end + context),
  }))
}

/**
 * 行级 unified diff。
 *
 * - 完全相同的两段文本 → `diff: ''`、adds=dels=0（不输出只有文件头的空 diff）
 * - 输出 `--- <oldLabel>` / `+++ <newLabel>` / `@@ -start,count +start,count @@` 分块，默认 context 3
 * - count 一律显式给出（标准 diff 允许省略 `,1`，这里保留以便机读）
 * - 空区间按标准约定写「区间前一行」的行号：全文新增是 `-0,0`，全文删除是 `+0,0`
 */
export function diffLines(
  before: string,
  after: string,
  context = 3,
  labels?: DiffLabels,
): LineDiffResult {
  const ctx = Number.isFinite(context) ? Math.max(0, Math.trunc(context)) : 3
  const ops = buildOps(splitLines(before), splitLines(after))

  let adds = 0
  let dels = 0
  for (const op of ops) {
    if (op.kind === '+') adds += 1
    else if (op.kind === '-') dels += 1
  }
  if (adds === 0 && dels === 0) return { diff: '', adds: 0, dels: 0 }

  // 每个 op 之前已消费的旧/新行数，用于算 hunk 头
  const oldBefore = new Int32Array(ops.length)
  const newBefore = new Int32Array(ops.length)
  let oldSeen = 0
  let newSeen = 0
  ops.forEach((op, idx) => {
    oldBefore[idx] = oldSeen
    newBefore[idx] = newSeen
    if (op.kind !== '+') oldSeen += 1
    if (op.kind !== '-') newSeen += 1
  })

  const out: string[] = [`--- ${labels?.oldLabel ?? 'a'}`, `+++ ${labels?.newLabel ?? 'b'}`]
  for (const hunk of buildHunks(ops, ctx)) {
    let oldCount = 0
    let newCount = 0
    for (let idx = hunk.from; idx <= hunk.to; idx++) {
      if (ops[idx].kind !== '+') oldCount += 1
      if (ops[idx].kind !== '-') newCount += 1
    }
    const oldStart = oldCount > 0 ? oldBefore[hunk.from] + 1 : oldBefore[hunk.from]
    const newStart = newCount > 0 ? newBefore[hunk.from] + 1 : newBefore[hunk.from]
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    for (let idx = hunk.from; idx <= hunk.to; idx++) {
      const op = ops[idx]
      out.push(`${op.kind}${op.text}`)
      if (op.noEol) out.push(NO_EOL_MARKER)
    }
  }
  return { diff: `${out.join('\n')}\n`, adds, dels }
}

// 待比较的一个文件：before 为 null 表示该版本不存在（新建资产 / 新增文件 / 已通过版本里还没这个文件）
export interface DiffFileInput {
  relPath: string
  before: string | null
  after: string | null
  // 二进制文件不产 diff（内容不是文本，逐行比较没有意义）
  binary?: boolean
}

export interface DiffFileResult {
  relPath: string
  binary: boolean
  adds: number
  dels: number
  diff: string
}

export interface DiffFilesResult {
  files: DiffFileResult[]
  // 有条目被剥过审核字段时才出现；调用方单独一行输出（stderr / JSON 字段），不混进 diff 正文
  note?: string
}

/**
 * 逐文件 diff：只比较剥离审核字段后的文本，二进制文件只标记不比较。
 * 纯函数（不读文件），review-actions 与 review-git 各自取数后共用这里。
 */
export function diffReviewFiles(files: readonly DiffFileInput[], opts?: { context?: number }): DiffFilesResult {
  const context = opts?.context
  let strippedAny = false
  const out: DiffFileResult[] = files.map((file) => {
    if (file.binary) {
      return { relPath: file.relPath, binary: true, adds: 0, dels: 0, diff: '' }
    }
    const rawBefore = String(file.before ?? '')
    const rawAfter = String(file.after ?? '')
    const before = stripReviewFields(rawBefore)
    const after = stripReviewFields(rawAfter)
    if (before !== rawBefore || after !== rawAfter) strippedAny = true
    const res = diffLines(before, after, context, {
      oldLabel: `a/${file.relPath}`,
      newLabel: `b/${file.relPath}`,
    })
    return { relPath: file.relPath, binary: false, adds: res.adds, dels: res.dels, diff: res.diff }
  })
  return strippedAny ? { files: out, note: REVIEW_FIELDS_NOTE } : { files: out }
}

// `files` 里是否有可见正文差异（二进制文件不算「内容变化」，它有单独的提示行）
export const hasVisibleDiff = (files: readonly DiffFileResult[]): boolean =>
  files.some((file) => !file.binary && !!file.diff)