/**
 * 资产审核的提交信息工具（原 knowledgeGit.ts 迁移而来）
 *
 * - buildUnifiedDiff：简化的 LCS 行级算法产出「线上 → 待审」的统一 diff 文本
 * - buildFilesDiff：把多文件快照拼成交给 LLM 的 diff 文本
 * - applyPromptTemplate / pickCommitMessage：提示词填充与响应清洗（纯函数，便于单测）
 * - generateReviewCommitMessage：开关开启时调用配置的 LLM 生成提交信息
 */
import type { LLMProvider, ReviewFileDiff } from '../types'
import { generateWithLLM } from '../services/llmService'

export { DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT, getDefaultReviewCommitMessagePrompt } from './reviewPrompt'
import { DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT } from './reviewPrompt'
import type { AssetKind } from '../types'

// 剥离 YAML 头，仅对正文做 diff（与审核弹窗保持一致）
export const stripFrontmatter = (raw: string): string => {
  const match = /^---\n[\s\S]*?\n---\n?/.exec(raw)
  return match ? raw.slice(match[0].length) : raw
}

// 简化的行级 LCS diff，输出 unified diff 风格的文本
export const buildUnifiedDiff = (
  oldText: string,
  newText: string,
  oldLabel = 'live',
  newLabel = 'pending',
): string => {
  const a = oldText.length ? oldText.split('\n') : []
  const b = newText.length ? newText.split('\n') : []
  const n = a.length
  const m = b.length

  // 最长公共子序列长度表
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const lines: string[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push(`  ${a[i]}`)
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push(`- ${a[i]}`)
      i++
    } else {
      lines.push(`+ ${b[j]}`)
      j++
    }
  }
  while (i < n) {
    lines.push(`- ${a[i]}`)
    i++
  }
  while (j < m) {
    lines.push(`+ ${b[j]}`)
    j++
  }

  return `--- ${oldLabel}\n+++ ${newLabel}\n${lines.join('\n')}`
}

/**
 * 多文件快照的 diff 文本：新建资产（liveContent 为 null）的旧内容按空文本处理。
 * 只看正文（剥离 frontmatter），避免 reviewStatus/reviewedAt 这类审核字段淹没内容变化。
 */
export function buildFilesDiff(files: ReviewFileDiff[]): string {
  return files
    .map((file) => buildUnifiedDiff(
      stripFrontmatter(file.liveContent ?? ''),
      stripFrontmatter(file.snapshotContent),
      `${file.path}（线上）`,
      `${file.path}（待审）`,
    ))
    .join('\n\n')
}

/** 提示词填充：无 {{diff}} 占位符时把 diff 追加到末尾（与旧知识实现一致） */
export function applyPromptTemplate(template: string, diff: string): string {
  return template.includes('{{diff}}')
    ? template.replace('{{diff}}', diff)
    : `${template}\n\n${diff}`
}

/** 取 LLM 响应的第一行非空内容，去掉可能包裹的代码块标记；无内容返回 null */
export function pickCommitMessage(content: string | null | undefined): string | null {
  if (!content) return null
  const cleaned = content
    .replace(/^```[a-zA-Z]*\n?/, '')
    .replace(/```\s*$/, '')
    .trim()
  const firstLine = cleaned.split('\n').map((l) => l.trim()).find((l) => l.length > 0)
  return firstLine || null
}

// 生成超时上限：超时按失败处理，回退默认提交信息
export const REVIEW_COMMIT_MESSAGE_TIMEOUT_MS = 20000

// Angular 允许的 type（LLM 给出别的值时回退 chore）
const COMMIT_TYPES = ['feat', 'fix', 'docs', 'refactor', 'chore', 'test', 'perf', 'style', 'build', 'ci'] as const

/**
 * 规范化提交信息的 scope：必须使用资产的英文 kind（如 nodes），不能是中文标签。
 * 无法解析成 `<type>(<scope>): <desc>` 时，整体降级为 `chore(<kind>): <text>`。
 */
export function normalizeCommitScope(message: string, kind: AssetKind): string {
  const text = String(message || '').trim()
  if (!text) return `chore(${kind}): 内容变更`
  const match = /^([a-zA-Z]+)\s*\(([^)]*)\)\s*:\s*(.+)$/.exec(text)
  if (!match) return `chore(${kind}): ${text}`
  const type = COMMIT_TYPES.includes(match[1].toLowerCase() as typeof COMMIT_TYPES[number])
    ? match[1].toLowerCase()
    : 'chore'
  const desc = match[3].trim() || '内容变更'
  return `${type}(${kind}): ${desc}`
}

// 把资产类型写进提示词（{{kind}} 占位符替换 + 末尾明确要求英文 scope）
export function applyAssetKindToPrompt(prompt: string, kind: AssetKind): string {
  const withKind = prompt.includes('{{kind}}') ? prompt.replace(/\{\{kind\}\}/g, kind) : prompt
  return `${withKind}\n\n（资产类型：${kind}。提交信息的 scope 必须写成 ${kind}，不要写成中文。）`
}

/**
 * 用 LLM 生成审核通过的提交信息。失败或超时（20s）返回 null，由调用方回退到默认提交信息。
 * CLI 不调用此函数（默认 message 由 core 生成）。
 */
export const generateReviewCommitMessage = async (
  provider: LLMProvider,
  model: string,
  promptTemplate: string,
  files: ReviewFileDiff[],
  kind?: AssetKind,
): Promise<string | null> => {
  try {
    const diffText = buildFilesDiff(files)
    const basePrompt = applyPromptTemplate(promptTemplate || DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT, diffText)
    const prompt = kind ? applyAssetKindToPrompt(basePrompt, kind) : basePrompt
    // 指定模型：覆盖 provider.defaultModel（generateWithLLM 内部以 defaultModel 调 API）
    const effectiveProvider: LLMProvider = model ? { ...provider, defaultModel: model } : provider
    const result = await Promise.race([
      generateWithLLM(effectiveProvider, prompt, diffText),
      new Promise<{ success: false; error: string }>((resolve) =>
        setTimeout(() => resolve({ success: false, error: 'timeout' }), REVIEW_COMMIT_MESSAGE_TIMEOUT_MS)),
    ])
    if (!result.success) return null
    const picked = pickCommitMessage(result.content)
    if (!picked) return null
    // scope 固定成英文 kind（模型可能给出中文标签）
    return kind ? normalizeCommitScope(picked, kind) : picked
  } catch (error) {
    console.error('生成审核提交信息失败:', error)
    return null
  }
}