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

/** 默认提交信息提示词（{{diff}} 为变更内容占位符） */
export const DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT = `## 角色
你是一个严格遵守 Angular 提交规范的 Git 提交信息生成助手。

## 任务
阅读下面资产快照的变更内容，判断这次变更的性质，输出一条符合 Angular 规范的 Git 提交信息，作为该资产本次审核通过的提交说明。

## 输出要求
- 只输出一行提交信息，不要输出解释、不要使用 Markdown 代码块
- 格式：<type>(<asset-kind>): <简短描述>
- type 从 fix / feat / docs / refactor / chore 中选择最贴切的一个
- 描述用简洁的中文概括这次资产内容的具体变化
- 变更内容如下：

{{diff}}`

export const getDefaultReviewCommitMessagePrompt = (): string => DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT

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

/**
 * 用 LLM 生成审核通过的提交信息。失败或超时（20s）返回 null，由调用方回退到默认提交信息。
 * CLI 不调用此函数（默认 message 由 core 生成）。
 */
export const generateReviewCommitMessage = async (
  provider: LLMProvider,
  model: string,
  promptTemplate: string,
  files: ReviewFileDiff[],
): Promise<string | null> => {
  try {
    const diffText = buildFilesDiff(files)
    const prompt = applyPromptTemplate(promptTemplate || DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT, diffText)
    // 指定模型：覆盖 provider.defaultModel（generateWithLLM 内部以 defaultModel 调 API）
    const effectiveProvider: LLMProvider = model ? { ...provider, defaultModel: model } : provider
    const result = await Promise.race([
      generateWithLLM(effectiveProvider, prompt, diffText),
      new Promise<{ success: false; error: string }>((resolve) =>
        setTimeout(() => resolve({ success: false, error: 'timeout' }), REVIEW_COMMIT_MESSAGE_TIMEOUT_MS)),
    ])
    if (!result.success) return null
    return pickCommitMessage(result.content)
  } catch (error) {
    console.error('生成审核提交信息失败:', error)
    return null
  }
}