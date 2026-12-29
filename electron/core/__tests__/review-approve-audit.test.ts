import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'
import { initReviewGit, runGit } from '../review-git'
import { enqueue, readEntry } from '../review-queue'
import { approveEntry, listApproved } from '../review-actions'
import {
  legacySourceMessage,
  selfApproveOverrideMessage,
  selfApproveRejectedMessage,
} from '../review-approver'

function setup(seed?: (root: string) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-audit-'))
  fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
  seed?.(root)
  initReviewGit(root)
  return root
}

const nodeFile = (name: string) => [{ relPath: `${name}.md`, content: `---\nname: ${name}\n---\n新正文\n` }]

// 直接从托管仓库取最近一条提交正文（与 E2E 完全同一口径）
function commitBody(root: string): string {
  return execFileSync('git', ['-C', path.join(root, '.ocean'), 'log', '-1', '--format=%B'], { encoding: 'utf-8' })
}

describe('review approve 审计：审批人 + 来源', () => {
  it('正常带 source：提交含 Reviewed-by 与 Source（kind:ref + actor），资产写 approver', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '巡检',
      files: nodeFile('巡检'),
      provenance: { kind: 'trace', ref: 'trace-1', actor: 'agent:codex' },
    }).timestamp!

    const res = approveEntry(root, 'nodes', '巡检', ts, { by: 'human:alice' })
    expect(res.success).toBe(true)
    expect(res.approver).toBe('human:alice')
    expect(res.source).toEqual({ kind: 'trace', ref: 'trace-1', actor: 'agent:codex' })
    expect(res.legacySource).toBeUndefined()

    const body = commitBody(root)
    expect(body).toContain('Reviewed-by: human:alice')
    expect(body).toContain('Source: trace:trace-1 (actor: agent:codex)')
    expect(body).not.toContain('legacy:unknown')
    expect(body).not.toContain('Self-approved')

    const live = fs.readFileSync(path.join(root, '.ocean', 'nodes', '巡检.md'), 'utf-8')
    expect(live).toContain('reviewStatus: approved')
    expect(live).toContain('approver:')
    expect(live).toContain('human:alice')

    // listApproved 从提交正文解析审批人 / 来源
    const approved = listApproved(root)
    expect(approved).toHaveLength(1)
    expect(approved[0].approver).toBe('human:alice')
    expect(approved[0].source).toBe('trace:trace-1 (actor: agent:codex)')
  })

  it('legacy 快照（无 source）：允许通过 + 告警 + Source: legacy:unknown', () => {
    const root = setup()
    const ts = enqueue(root, { kind: 'nodes', name: '旧条目', files: nodeFile('旧条目') }).timestamp!
    const res = approveEntry(root, 'nodes', '旧条目', ts, { by: 'human:bob' })
    expect(res.success).toBe(true)
    expect(res.legacySource).toBe(true)
    expect(res.warnings).toContain(legacySourceMessage)
    const body = commitBody(root)
    expect(body).toContain('Source: legacy:unknown')
    expect(body).toContain('Reviewed-by: human:bob')
  })

  it('自批：source.actor == --by 时拒绝（exit 1 语义，success=false），线上与队列不动', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '自批',
      files: nodeFile('自批'),
      provenance: { kind: 'trace', ref: 'trace-2', actor: 'agent:codex' },
    }).timestamp!
    const before = String(runGit(root, ['rev-list', '--count', 'HEAD']).stdout).trim()

    const res = approveEntry(root, 'nodes', '自批', ts, { by: 'agent:codex' })
    expect(res.success).toBe(false)
    expect(res.error).toBe(selfApproveRejectedMessage)
    // 快照仍在，提交数不变（零副作用）
    expect(readEntry(root, 'nodes', '自批', ts)).not.toBeNull()
    expect(String(runGit(root, ['rev-list', '--count', 'HEAD']).stdout).trim()).toBe(before)
    expect(fs.existsSync(path.join(root, '.ocean', 'nodes', '自批.md'))).toBe(false)
  })

  it('自批逃生口：--allow-self-approve 通过，提交含 Self-approved: true 且告警', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '放行',
      files: nodeFile('放行'),
      provenance: { kind: 'trace', ref: 'trace-3', actor: 'agent:codex' },
    }).timestamp!
    const res = approveEntry(root, 'nodes', '放行', ts, { by: 'agent:codex', allowSelfApprove: true })
    expect(res.success).toBe(true)
    expect(res.selfApproved).toBe(true)
    expect(res.warnings).toContain(selfApproveOverrideMessage)
    const body = commitBody(root)
    expect(body).toContain('Self-approved: true')
    expect(body).toContain('Source: trace:trace-3 (actor: agent:codex)')
  })

  it('不同 actor 不是自批：agent 审批人可批准 human 产生的变更', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '跨身份',
      files: nodeFile('跨身份'),
      provenance: { kind: 'instance', ref: 'inst-9', actor: 'human:alice' },
    }).timestamp!
    const res = approveEntry(root, 'nodes', '跨身份', ts, { by: 'agent:codex' })
    expect(res.success).toBe(true)
    expect(res.selfApproved).toBeUndefined()
    expect(commitBody(root)).toContain('Source: instance:inst-9 (actor: human:alice)')
  })

  it('兼容 .review.json 直接用 source 对象表示来源（历史/试验格式）', () => {
    const root = setup()
    const ts = enqueue(root, { kind: 'nodes', name: '兼容来源', files: nodeFile('兼容来源') }).timestamp!
    const metaPath = path.join(root, '.ocean', 'reviewQueue', 'nodes', '兼容来源', ts, '.review.json')
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
    delete meta.provenance
    meta.source = { kind: 'instance', ref: 'inst-legacy', actor: 'human:carol' }
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8')

    const entry = readEntry(root, 'nodes', '兼容来源', ts)
    expect(entry?.provenance).toEqual({ kind: 'instance', ref: 'inst-legacy', actor: 'human:carol' })
    const res = approveEntry(root, 'nodes', '兼容来源', ts, { by: 'human:dave' })
    expect(res.success).toBe(true)
    expect(commitBody(root)).toContain('Source: instance:inst-legacy (actor: human:carol)')
  })

  // 「自批」当前口径：source.actor 与 --by 都 trim 首尾空白后做逐字（区分大小写）比较，
  // 不做任何大小写归一、也不剥 agent 的 @host 后缀。下面三条把这个口径钉死。

  it('自批口径：大小写不同不算自批（trim 后逐字比较、区分大小写）human:Alice vs human:alice', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '大小写来源',
      files: nodeFile('大小写来源'),
      provenance: { kind: 'trace', ref: 'run-case', actor: 'human:Alice' },
    }).timestamp!
    const res = approveEntry(root, 'nodes', '大小写来源', ts, { by: 'human:alice' })
    expect(res.success).toBe(true)
    expect(res.selfApproved).toBeUndefined()
    expect(commitBody(root)).toContain('Source: trace:run-case (actor: human:Alice)')
    expect(commitBody(root)).toContain('Reviewed-by: human:alice')
  })

    it("自批口径：source.actor 与 --by 的首尾空格都 trim，'  human:bob  ' 与 human:bob 视为自批", () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '空白身份',
      files: nodeFile('空白身份'),
      provenance: { kind: 'trace', ref: 'run-ws', actor: 'human:bob' },
    }).timestamp!
    // 直接在快照里写入带首尾空格的 actor，验证读取/比较前的 trim（绕过 enqueue 的归一）
    const metaFile = path.join(root, '.ocean', 'reviewQueue', 'nodes', '空白身份', ts, '.review.json')
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8'))
    meta.provenance.actor = '  human:bob  '
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2), 'utf-8')

    const res = approveEntry(root, 'nodes', '空白身份', ts, { by: '  human:bob  ' })
    expect(res.success).toBe(false)
    expect(res.error).toBe(selfApproveRejectedMessage)
    // 零副作用：线上资产未生成
    expect(fs.existsSync(path.join(root, '.ocean', 'nodes', '空白身份.md'))).toBe(false)
  })

  it('自批口径：agent:codex 与 agent:codex@host 不算自批（不剥 @host 后缀、逐字比较）', () => {
    const root = setup()
    const ts = enqueue(root, {
      kind: 'nodes',
      name: '主机后缀',
      files: nodeFile('主机后缀'),
      provenance: { kind: 'trace', ref: 'run-host', actor: 'agent:codex' },
    }).timestamp!
    const res = approveEntry(root, 'nodes', '主机后缀', ts, { by: 'agent:codex@host' })
    expect(res.success).toBe(true)
    expect(res.selfApproved).toBeUndefined()
    expect(commitBody(root)).toContain('Source: trace:run-host (actor: agent:codex)')
    expect(commitBody(root)).toContain('Reviewed-by: agent:codex@host')
  })
})
