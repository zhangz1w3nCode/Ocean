import { describe, expect, it } from 'vitest'
import { DEFAULT_REVIEW_CONFIG } from './storage'
import { DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT } from './reviewPrompt'

describe('审核配置默认值', () => {
  it('默认配置自带提示词（不会把空串写进 review-git.json）', () => {
    expect(DEFAULT_REVIEW_CONFIG.llmCommitMessagePrompt).toBe(DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT)
    expect(DEFAULT_REVIEW_CONFIG.llmCommitMessagePrompt.trim().length).toBeGreaterThan(0)
    expect(DEFAULT_REVIEW_CONFIG.llmCommitMessagePrompt).toContain('{{diff}}')
    // 配置里不出现任何密钥字段
    expect(Object.keys(DEFAULT_REVIEW_CONFIG).sort()).toEqual(
      ['branch', 'initialCommit', 'llmCommitMessageEnabled', 'llmCommitMessagePrompt', 'llmModel', 'llmProviderId'],
    )
  })
})
