/**
 * 资产 diff 的唯一实现（行级 unified diff + 审核字段剥离 + 版本间资产差异）。
 *
 * 三处共用这一份：
 * - CLI `ocean review diff` / `ocean review show --diff`：待审快照 vs 线上已通过版本
 * - CLI `ocean diff`：同一资产在两个**已通过版本**（git ref）之间的差异
 * - 桌面端审核弹窗：react-diff-viewer 的 oldValue/newValue 也走 stripReviewFields
 *
 * 依赖边界（两个方向都不能破）：
 * - `review-text.ts`：纯文本（剥审核字段），**渲染进程** import 它，零 node 依赖；
 * - 本文件：main 进程侧（CLI / 桌面主进程），允许 import review-git / review-paths ——
 *   `assetVersionDiff` 必须读 git 历史。渲染进程**不要**再 import 本文件。
 * 审阅字段的提示文案与剥离规则仍只有 review-text.ts 一份，CLI 与弹窗不会走成两套。
 */
import {
  ASSET_KINDS,
  type AssetKind,
  decodeTextBuffer,
  isAssetKind,
  isBinaryPath,
  isDirKind,
  normalizeAssetNameForKind,
} from './review-paths'
import { isManaged, listGitTreePaths, readGitBlob, resolveCommitRef } from './review-git'
import { REVIEW_FIELDS_NOTE, stripReviewFields } from './review-text'

// 向后兼容：这三个符号原来定义在本文件，其他调用方（tests / 主进程）仍从这里取
export { REVIEW_FIELDS, REVIEW_FIELDS_NOTE, stripReviewFields } from './review-text'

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

export type ReviewFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'unchanged'

export interface ReviewDetailDiffFile extends DiffFileResult {
  status: ReviewFileStatus
  // 仅 renamed：被重命名前的路径。正文的 before/after 仍是旧/新内容。
  oldPath?: string
}

export interface ReviewDetailDiffResult {
  files: ReviewDetailDiffFile[]
  note?: string
}

/**
 * 审核详情的逐文件差异：在 diffReviewFiles 之上补文件状态与保守的重命名识别。
 *
 * 重命名只在「一个删除路径 + 一个新增路径」剥完审核字段后内容完全相同、且两侧都只有
 * 唯一候选时成立；内容相同但存在多个候选就降级为 D + A，不猜。这样统计与行级 diff 仍
 * 全部来自 diffReviewFiles，不会出现第二套 diff 算法。
 */
export function diffReviewDetailFiles(
  files: readonly DiffFileInput[],
  opts?: { context?: number },
): ReviewDetailDiffResult {
  const normalized = files.map((file, index) => ({ ...file, index }))
  const normalizedByPath = new Map(normalized.map((file) => [file.relPath, file]))
  const groups = new Map<string, { added: typeof normalized; deleted: typeof normalized }>()
  const groupFor = (key: string) => {
    let group = groups.get(key)
    if (!group) {
      group = { added: [], deleted: [] }
      groups.set(key, group)
    }
    return group
  }

  for (const file of normalized) {
    if (file.binary) continue
    if (file.before === null && file.after !== null) {
      groupFor(stripReviewFields(file.after)).added.push(file)
    } else if (file.before !== null && file.after === null) {
      groupFor(stripReviewFields(file.before)).deleted.push(file)
    }
  }

  const renamedDeleted = new Set<number>()
  const renamedByIndex = new Map<number, string>()
  for (const group of groups.values()) {
    if (group.added.length !== 1 || group.deleted.length !== 1) continue
    const added = group.added[0]
    const deleted = group.deleted[0]
    if (added.relPath === deleted.relPath) continue
    renamedDeleted.add(deleted.index)
    renamedByIndex.set(added.index, deleted.relPath)
  }

  const compared: Array<DiffFileInput & { sourceIndex: number }> = []
  for (const file of normalized) {
    if (renamedDeleted.has(file.index)) continue
    const oldPath = renamedByIndex.get(file.index)
    if (oldPath) {
      const oldFile = normalizedByPath.get(oldPath)
      compared.push({
        relPath: file.relPath,
        before: oldFile?.before ?? null,
        after: file.after,
        binary: file.binary,
        sourceIndex: file.index,
      })
    } else {
      compared.push({ ...file, sourceIndex: file.index })
    }
  }

  const diffed = diffReviewFiles(compared, opts)
  const out: ReviewDetailDiffFile[] = diffed.files.map((file, comparedIndex) => {
    // diffReviewFiles 与输入一一对应且保持顺序；这里不再按路径反查，避免 O(n²)。
    const source = compared[comparedIndex]
    const oldPath = renamedByIndex.get(source.sourceIndex)
    let status: ReviewFileStatus
    if (oldPath) {
      status = 'renamed'
    } else if (source?.before === null && source?.after !== null) {
      status = 'added'
    } else if (source?.before !== null && source?.after === null) {
      status = 'deleted'
    } else if (
      source &&
      !source.binary &&
      source.before !== null &&
      source.after !== null &&
      stripReviewFields(source.before) === stripReviewFields(source.after)
    ) {
      status = 'unchanged'
    } else {
      status = 'modified'
    }
    return { ...file, status, ...(oldPath ? { oldPath } : {}) }
  })

  return { files: out, ...(diffed.note ? { note: diffed.note } : {}) }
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

// ---------------------------------------------------------------------------
// 两个已通过版本之间的资产差异（CLI `ocean diff`）
//
// 与上面的 reviewEntryDiff 语义不同，不要互相替代：
// - reviewEntryDiff：**待审快照 vs 线上**（审核队列里那一条，还没被批准的内容）
// - assetVersionDiff：**两个已通过的版本之间**（读 git 历史，不看审核队列）
// ---------------------------------------------------------------------------

// 文件级状态：M 两侧都有、A 只在 to 侧、D 只在 from 侧
export type AssetVersionFileStatus = 'M' | 'A' | 'D'

export interface AssetVersionDiffFile {
  // 资产内相对路径（单文件资产即 <name>.md；知识带 domain 层级；目录型资产如 scripts/x.mjs）
  relPath: string
  status: AssetVersionFileStatus
  binary: boolean
  adds: number
  dels: number
  diff: string
}

export interface AssetVersionDiffResult {
  success: boolean
  error?: string
  // 解析后的完整 commit SHA（不是用户输入的 ref）：机读方不需要再自己 rev-parse
  from?: string
  to?: string
  files: AssetVersionDiffFile[]
  // 剥审核字段确实掩盖了差异时才有（与 review diff 同一份文案）：两侧逐字节相同时不出现
  note?: string
}

const versionDiffError = (error: string): AssetVersionDiffResult => ({ success: false, error, files: [] })

// 目录型资产的运行期目录（workflows 的 instance/）不是资产内容：
// 与审核快照 / 提交白名单同一条规则，出现在 diff 里只会是噪声。
const isRuntimeInstancePath = (assetPath: string, repoPath: string): boolean =>
  repoPath.startsWith(`${assetPath}/instance/`)

const sameBuffer = (a: Buffer | null, b: Buffer | null): boolean => {
  if (!a || !b) return a === b
  return a.length === b.length && a.equals(b)
}

// 一侧内容 → { binary, text }：已知二进制扩展名直接判二进制，其余「内容说了算」（与工作区同一把尺子）
function decodeVersionContent(
  relPath: string,
  buffer: Buffer | null,
): { binary: boolean; text: string | null } {
  if (!buffer) return { binary: false, text: null }
  if (isBinaryPath(relPath)) return { binary: true, text: null }
  const text = decodeTextBuffer(buffer)
  return text === null ? { binary: true, text: null } : { binary: false, text }
}

/**
 * 同一资产在 `fromRef` 与 `toRef` 两个提交之间的差异（逐文件 unified diff）。
 *
 * 语义边界：**只读 git 历史**，不读工作区、不看审核队列 —— 比较的是「两个已通过的版本」。
 *
 * 契约（与 reviewEntryDiff 一致的 { success } 形式）：
 * - 未开启资产托管、ref 非法、资产在两个版本里都不存在 → success=false + error，files 为空
 * - ref 一律先过 `rev-parse --verify <ref>^{commit}`，返回的 from/to 是完整 SHA
 * - 单文件资产看 `<kind>/<name>.md`；目录型资产看 `<kind>/<name>/**`（排除运行期 instance/）
 * - 一侧缺失 → A / D（缺失侧按空内容比较）；二进制只标记 binary，不产 diff
 * - 文本先剥审核字段再比较：只差 reviewStatus / reviewedAt / reviewReason 不算内容差异；
 *   note 只在「两侧原始内容不同且剥过审核字段」时给（`--from HEAD --to HEAD` 这种逐字节相同的比较不该提示）
 * - 两个版本内容相同的文件不出现在 files 里（与 git diff 一致：未改动的文件不列）
 */
export function assetVersionDiff(
  root: string,
  kind: AssetKind,
  name: string,
  fromRef: string,
  toRef: string = 'HEAD',
  opts?: { context?: number },
): AssetVersionDiffResult {
  if (!isManaged(root)) {
    return versionDiffError('需开启资产托管后才有版本历史（先运行 ocean review init 开启托管）')
  }
  if (!isAssetKind(kind)) {
    return versionDiffError(`未知资产类型: ${kind}（可用：${ASSET_KINDS.join(' | ')}）`)
  }
  const norm = normalizeAssetNameForKind(kind, name)
  if (!norm) return versionDiffError(`非法资产名: ${name}`)

  const from = resolveCommitRef(root, fromRef)
  if (!from.sha) {
    return versionDiffError(`非法的 --from 引用: ${fromRef}（${from.error}；可用短 SHA / HEAD / HEAD~2 / tag）`)
  }
  const toLabel = String(toRef ?? '').trim() || 'HEAD'
  const to = resolveCommitRef(root, toLabel)
  if (!to.sha) {
    return versionDiffError(`非法的 --to 引用: ${toLabel}（${to.error}；可用短 SHA / HEAD / HEAD~2 / tag）`)
  }

  const dirKind = isDirKind(kind)
  const assetPath = dirKind ? `${kind}/${norm}` : `${kind}/${norm}.md`
  // 仓库相对路径 → 资产内相对路径（单文件资产去掉 `<kind>/`，目录型去掉 `<kind>/<name>/`）
  const relOf = (repoPath: string): string =>
    dirKind ? repoPath.slice(assetPath.length + 1) : repoPath.slice(kind.length + 1)

  const fromTree = listGitTreePaths(root, from.sha, assetPath)
  if (!fromTree.paths) return versionDiffError(`读取 ${fromRef} 的资产目录树失败: ${fromTree.error}`)
  const toTree = listGitTreePaths(root, to.sha, assetPath)
  if (!toTree.paths) return versionDiffError(`读取 ${toLabel} 的资产目录树失败: ${toTree.error}`)

  const collect = (paths: readonly string[]): Map<string, string> => {
    const map = new Map<string, string>()
    for (const repoPath of paths) {
      if (dirKind && isRuntimeInstancePath(assetPath, repoPath)) continue
      map.set(relOf(repoPath), repoPath)
    }
    return map
  }
  const fromFiles = collect(fromTree.paths)
  const toFiles = collect(toTree.paths)
  if (fromFiles.size === 0 && toFiles.size === 0) {
    return versionDiffError(
      `资产 ${kind}/${norm} 在 ${fromRef} 与 ${toLabel} 两个版本里都不存在（可用 ocean review list --status approved 查看已通过资产）`,
    )
  }

  const relPaths = Array.from(new Set([...fromFiles.keys(), ...toFiles.keys()])).sort()
  const inputs: DiffFileInput[] = []
  const statusOf = new Map<string, AssetVersionFileStatus>()
  const rawChanged = new Map<string, boolean>()
  // 「审核字段确实掩盖过差异」：两个版本逐字节相同（例如 --from HEAD --to HEAD）时不该给这句提示，
  // 否则用户会以为真的藏了东西。只有原始内容不同、且被剥过审核字段时才提示。
  let strippedMaskedDifference = false

  for (const relPath of relPaths) {
    const fromRepoPath = fromFiles.get(relPath)
    const toRepoPath = toFiles.get(relPath)
    const status: AssetVersionFileStatus =
      fromRepoPath === undefined ? 'A' : toRepoPath === undefined ? 'D' : 'M'

    let fromBuffer: Buffer | null = null
    if (fromRepoPath !== undefined) {
      const blob = readGitBlob(root, from.sha, fromRepoPath)
      // 读取失败不能当成「文件不存在」：那会把两侧都读空（diff 显示无变化），谎报结果
      if (blob.error) return versionDiffError(blob.error)
      fromBuffer = blob.buffer ?? Buffer.alloc(0)
    }
    let toBuffer: Buffer | null = null
    if (toRepoPath !== undefined) {
      const blob = readGitBlob(root, to.sha, toRepoPath)
      if (blob.error) return versionDiffError(blob.error)
      toBuffer = blob.buffer ?? Buffer.alloc(0)
    }

    const before = decodeVersionContent(relPath, fromBuffer)
    const after = decodeVersionContent(relPath, toBuffer)
    const binary = before.binary || after.binary
    // 二进制没有行级 diff 可比，只能按字节判断「改没改」
    if (binary) rawChanged.set(relPath, !sameBuffer(fromBuffer, toBuffer))
    if (!binary && before.text !== after.text) {
      const hadReviewField =
        (before.text !== null && stripReviewFields(before.text) !== before.text) ||
        (after.text !== null && stripReviewFields(after.text) !== after.text)
      if (hadReviewField) strippedMaskedDifference = true
    }
    statusOf.set(relPath, status)
    inputs.push({ relPath, before: before.text, after: after.text, binary })
  }

  // 剥审核字段 + 逐文件 unified diff 复用同一份实现
  const res = diffReviewFiles(inputs, opts)
  const files: AssetVersionDiffFile[] = []
  for (const file of res.files) {
    const status = statusOf.get(file.relPath) ?? 'M'
    // 两个版本内容相同（含「只差审核字段」）的文件不列：没有内容差异就不该有分节
    const changed =
      status !== 'M' || file.diff !== '' || (file.binary && rawChanged.get(file.relPath) === true)
    if (!changed) continue
    files.push({
      relPath: file.relPath,
      status,
      binary: file.binary,
      adds: file.adds,
      dels: file.dels,
      diff: file.diff,
    })
  }

  return {
    success: true,
    from: from.sha,
    to: to.sha,
    files,
    ...(strippedMaskedDifference ? { note: REVIEW_FIELDS_NOTE } : {}),
  }
}
