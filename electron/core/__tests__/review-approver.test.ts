import { describe, expect, it } from 'vitest'
import {
  approvalCommitMessage,
  describeReviewSource,
  normalizeReviewSource,
  parseReviewer,
} from '../review-approver'

describe('review-approver: 审批人身份解析', () => {
  it('接受 human / human:<name> / agent:<id>', () => {
    expect(parseReviewer('human')).toMatchObject({ kind: 'human', name: '', raw: 'human' })
    expect(parseReviewer('human:alice')).toMatchObject({ kind: 'human', name: 'alice', raw: 'human:alice' })
    expect(parseReviewer('human:张三')).toMatchObject({ kind: 'human', name: '张三' })
    expect(parseReviewer('agent:codex')).toMatchObject({ kind: 'agent', name: 'codex' })
    expect(parseReviewer('agent:codex-2.1')).toMatchObject({ kind: 'agent', name: 'codex-2.1' })
  })

  it('拒绝非法格式', () => {
    for (const bad of ['', '   ', 'bob', 'human:', 'human:   ', 'human:a:b', 'agent:', 'agent:bad id', 'Agent:x', 'robot:1']) {
      expect(parseReviewer(bad), `should reject: ${JSON.stringify(bad)}`).toBeNull()
    }
  })
})

describe('review-approver: 来源归一化', () => {
  it('接受 trace/instance/manual，ref 与 actor 必须非空', () => {
    expect(normalizeReviewSource({ kind: 'trace', ref: 'r1', actor: 'agent:codex' })).toEqual({
      kind: 'trace', ref: 'r1', actor: 'agent:codex',
    })
    expect(normalizeReviewSource({ kind: 'instance', ref: 'inst-1', actor: 'human:alice' })).not.toBeNull()
    expect(normalizeReviewSource({ kind: 'manual', ref: 'm1', actor: 'human' })).not.toBeNull()
  })

  it('缺 ref / actor、未知 kind、非对象都视为 legacy（null）', () => {
    expect(normalizeReviewSource(null)).toBeNull()
    expect(normalizeReviewSource('trace')).toBeNull()
    expect(normalizeReviewSource({ kind: 'trace', ref: '', actor: 'a' })).toBeNull()
    expect(normalizeReviewSource({ kind: 'trace', ref: 'r1', actor: '' })).toBeNull()
    expect(normalizeReviewSource({ kind: 'other', ref: 'r1', actor: 'a' })).toBeNull()
  })

  it('不做向后兼容：旧的 kind=run 一律视为 legacy（null）', () => {
    expect(normalizeReviewSource({ kind: 'run', ref: 'r1', actor: 'agent:codex' })).toBeNull()
  })

  it('describeReviewSource 展示 kind:ref + actor', () => {
    expect(describeReviewSource({ kind: 'trace', ref: 'r1', actor: 'agent:codex' })).toBe('trace:r1 (actor: agent:codex)')
    expect(describeReviewSource(null)).toBeNull()
  })
})

describe('review-approver: 提交信息 trailer', () => {
  it('有来源：Reviewed-by + Source(kind:ref + actor) 同行', () => {
    const msg = approvalCommitMessage('chore(nodes): n 1', {
      by: 'human:alice',
      source: { kind: 'trace', ref: 'r1', actor: 'agent:codex' },
      selfApproved: false,
    })
    expect(msg).toBe('chore(nodes): n 1\n\nReviewed-by: human:alice\nSource: trace:r1 (actor: agent:codex)')
  })

  it('无来源：写 Source: legacy:unknown', () => {
    const msg = approvalCommitMessage('chore(nodes): n 1', { by: 'human', source: null, selfApproved: false })
    expect(msg).toContain('Reviewed-by: human')
    expect(msg).toContain('Source: legacy:unknown')
  })

  it('自批逃生口：追加 Self-approved: true（顺序在最后）', () => {
    const msg = approvalCommitMessage('chore(nodes): n 1', {
      by: 'agent:codex',
      source: { kind: 'trace', ref: 'r1', actor: 'agent:codex' },
      selfApproved: true,
    })
    const lines = msg.split('\n')
    expect(lines[lines.length - 1]).toBe('Self-approved: true')
    expect(msg).toContain('Reviewed-by: agent:codex')
    expect(msg).toContain('Source: trace:r1 (actor: agent:codex)')
  })

  it('GUI 旧路径无审批人：不写 Reviewed-by，但仍写 legacy 来源', () => {
    const msg = approvalCommitMessage('chore(nodes): n 1', { source: null, selfApproved: false })
    expect(msg).not.toContain('Reviewed-by:')
    expect(msg).toContain('Source: legacy:unknown')
  })
})
