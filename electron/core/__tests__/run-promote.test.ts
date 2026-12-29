import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { initReviewGit } from '../review-git'
import { ingestTrace } from '../run-store'
import type { TraceEvent } from '../run-record'
import {
  type CandidateType,
  type Candidate,
  candidateId,
  readCandidate,
  writeCandidate,
} from '../run-candidate'
import {
  CANDIDATE_ASSET_KIND,
  checkStructureGate,
  promoteCandidate,
} from '../run-promote'
import { listQueue, readEntry } from '../review-queue'

const TRACE_ID = 'run-promote-1'
const ANCHOR_ID = 'anchor-promote-1'
const QUOTE = 'promote 必须复用现有审核队列入队'

let root: string

function events(): TraceEvent[] {
  return [{
    trace_id: TRACE_ID,
    harness: 'codex',
    harness_version: '1',
    project_root: root,
    seq: 1,
    ts: '2026-12-29T00:00:00.000Z',
    role: 'assistant',
    kind: 'message',
    tool: null,
    args_digest: null,
    status: 'ok',
    duration_ms: null,
    content: `结论：${QUOTE}，不直接 approve。`,
  }]
}

function makeCandidate(type: CandidateType, overrides: Partial<Candidate> = {}): Candidate {
  const id = candidateId(TRACE_ID, ANCHOR_ID, `prompt-${type}`)
  return {
    candidate_id: id,
    trace_id: TRACE_ID,
    anchor_id: ANCHOR_ID,
    type,
    claim: QUOTE,
    scope: 'ocean eval candidate promote 候选物化',
    evidence: { seq: 1, quote: QUOTE },
    model: { providerId: 'test', model: 'test-model', promptVersion: 'prompt-v1', temperature: 0 },
    status: 'proposed',
    ephemeral: false,
    ...overrides,
  }
}

async function seedRun(): Promise<void> {
  await ingestTrace(root, events())
}

function oceanSnapshot(): string[] {
  const base = path.join(root, '.ocean')
  const out: string[] = []
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return
    for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name === '.git') continue
      const full = path.join(dir, item.name)
      const rel = path.relative(base, full).split(path.sep).join('/')
      if (item.isDirectory()) {
        out.push(`${rel}/`)
        walk(full)
      } else {
        out.push(`${rel}:${fs.readFileSync(full, 'utf-8')}`)
      }
    }
  }
  walk(base)
  return out
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-promote-'))
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  expect(initReviewGit(root).success).toBe(true)
  await seedRun()
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('eval candidate promote：类型映射与物化', () => {
  it('四种可映射类型各自 promote 成功，落盘到审核队列且 frontmatter/正文正确', async () => {
    const cases: Array<{ type: CandidateType; kind: string; rel: string }> = [
      { type: 'knowledge', kind: 'knowledges', rel: 'k.md' },
      { type: 'resource', kind: 'resources', rel: 'r.md' },
      { type: 'skill', kind: 'skills', rel: 'SKILL.md' },
      { type: 'node', kind: 'nodes', rel: 'n.md' },
    ]
    for (const testCase of cases) {
      const candidate = makeCandidate(testCase.type)
      writeCandidate(root, candidate)
      const res = promoteCandidate(root, candidate.candidate_id, { name: testCase.rel.replace(/\.md$/, ''), actor: 'agent:codex' })
      expect(res.success, res.message).toBe(true)
      expect(res.reason).toBeUndefined()
      expect(res.kind).toBe(testCase.kind)
      expect(res.timestamp).toBeTruthy()

      const queueDir = path.join(root, '.ocean', 'reviewQueue', testCase.kind, res.name!, res.timestamp!)
      expect(fs.existsSync(queueDir)).toBe(true)
      expect(fs.existsSync(path.join(queueDir, testCase.rel))).toBe(true)
      // 只进队列，不直写线上
      expect(fs.existsSync(path.join(root, '.ocean', testCase.kind))).toBe(false)

      const content = fs.readFileSync(path.join(queueDir, testCase.rel), 'utf-8')
      expect(content).toContain('name: ')
      expect(content).toContain('description: ')
      expect(content).toContain(QUOTE)
      expect(content).toContain('reviewStatus: pending')

      const meta = JSON.parse(fs.readFileSync(path.join(queueDir, '.review.json'), 'utf-8'))
      expect(meta.provenance).toMatchObject({
        kind: 'trace',
        actor: 'agent:codex',
        candidate_id: candidate.candidate_id,
        trace_id: TRACE_ID,
        anchor_id: ANCHOR_ID,
      })
      expect(meta.provenance.ref).toContain(candidate.candidate_id)
      expect(meta.provenance.ref).toContain(TRACE_ID)

      const persisted = readCandidate(root, candidate.candidate_id)!
      expect(persisted.status).toBe('promoted')
      expect(persisted.promotedAt).toBe(res.promotedAt)
      expect(persisted.assetRef).toEqual({ kind: testCase.kind, name: res.name })
    }
  })

  it('知识 frontmatter 同时保留 summary（现有 UI 字段）与 S1 要求的 description', () => {
    const candidate = makeCandidate('knowledge')
    writeCandidate(root, candidate)
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'k2' })
    expect(res.success).toBe(true)
    const file = path.join(root, '.ocean', 'reviewQueue', 'knowledges', 'k2', res.timestamp!, 'k2.md')
    const content = fs.readFileSync(file, 'utf-8')
    expect(content).toContain(`description: ${QUOTE}`)
    expect(content).toContain(`summary: ${QUOTE}`)
  })
})

describe('eval candidate promote：拒绝路径', () => {
  it('rule / memory / undetermined → no_matching_asset_type，且不写任何文件', () => {
    for (const type of ['rule', 'memory', 'undetermined'] as CandidateType[]) {
      expect(CANDIDATE_ASSET_KIND[type]).toBeNull()
      const candidate = makeCandidate(type)
      writeCandidate(root, candidate)
      const before = oceanSnapshot()
      const res = promoteCandidate(root, candidate.candidate_id, { name: 'x' })
      expect(res.success).toBe(false)
      expect(res.reason).toBe('no_matching_asset_type')
      expect(res.message).toContain('rule 与 memory 需要等资产类型扩展落地')
      expect(oceanSnapshot()).toEqual(before)
      expect(readCandidate(root, candidate.candidate_id)!.status).toBe('proposed')
    }
  })

  it('非法名 → invalid_name，且不写任何文件', () => {
    const candidate = makeCandidate('node')
    writeCandidate(root, candidate)
    for (const bad of ['', '.hidden', 'a/b', 'a\\\\b', 'a..b', 'x'.repeat(101)]) {
      const before = oceanSnapshot()
      const res = promoteCandidate(root, candidate.candidate_id, { name: bad })
      expect(res.success).toBe(false)
      expect(res.reason).toBe('invalid_name')
      expect(oceanSnapshot()).toEqual(before)
    }
  })

  it('目标资产已存在 → asset_exists（不覆盖线上）', () => {
    fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'dup.md'), '---\nname: dup\ndescription: 已有\n---\n\n已有正文\n', 'utf-8')
    const candidate = makeCandidate('node')
    writeCandidate(root, candidate)
    const before = oceanSnapshot()
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'dup' })
    expect(res.success).toBe(false)
    expect(res.reason).toBe('asset_exists')
    expect(oceanSnapshot()).toEqual(before)
  })

  it('同名的待审快照也视为已存在，防止两条候选打进同一个资产名', () => {
    const first = makeCandidate('node')
    writeCandidate(root, first)
    expect(promoteCandidate(root, first.candidate_id, { name: 'same' }).success).toBe(true)

    const second = makeCandidate('node', { candidate_id: candidateId(TRACE_ID, ANCHOR_ID, 'prompt-second') })
    writeCandidate(root, second)
    const before = oceanSnapshot()
    const res = promoteCandidate(root, second.candidate_id, { name: 'same' })
    expect(res.reason).toBe('asset_exists')
    expect(oceanSnapshot()).toEqual(before)
  })

  it('缺 description（空 claim）→ missing_description，且不写任何文件', () => {
    const candidate = makeCandidate('node', { claim: '   ' })
    writeCandidate(root, candidate)
    const before = oceanSnapshot()
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'no-desc' })
    expect(res.success).toBe(false)
    expect(res.reason).toBe('missing_description')
    expect(oceanSnapshot()).toEqual(before)
  })

  it('坏引用 → broken_reference 并列出 blockedReferences', () => {
    const candidate = makeCandidate('node', { claim: '参见 [[`nodes/missing.md`]] 的说明' })
    writeCandidate(root, candidate)
    const before = oceanSnapshot()
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'broken-ref' })
    expect(res.success).toBe(false)
    expect(res.reason).toBe('broken_reference')
    expect(res.blockedReferences).toEqual([
      { raw: 'nodes/missing.md', reason: 'asset_not_found', type: 'nodes', name: 'missing' },
    ])
    expect(oceanSnapshot()).toEqual(before)
  })

  it('引用已存在资产 → 门禁通过（回归：不能把合法引用误杀）', () => {
    fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'exists.md'), '---\nname: exists\ndescription: 已有\n---\n\n正文\n', 'utf-8')
    const candidate = makeCandidate('node', { claim: '参见 [[`nodes/exists.md`|依赖]] 的说明' })
    writeCandidate(root, candidate)
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'with-ref' })
    expect(res.success, res.message).toBe(true)
  })

  it('evidence 找不到（trace 被清理）→ evidence_gone，且不写任何文件', () => {
    const candidate = makeCandidate('node')
    writeCandidate(root, candidate)
    fs.rmSync(path.join(root, '.ocean', 'traces', TRACE_ID), { recursive: true, force: true })
    const before = oceanSnapshot()
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'gone' })
    expect(res.success).toBe(false)
    expect(res.reason).toBe('evidence_gone')
    expect(oceanSnapshot()).toEqual(before)
  })

  it('evidence.quote 与 trace 事件不一致 → evidence_gone', () => {
    const candidate = makeCandidate('node', { evidence: { seq: 1, quote: '这句话不在事件里' } })
    writeCandidate(root, candidate)
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'mismatch' })
    expect(res.reason).toBe('evidence_gone')
  })

  it('重复 promote → already_promoted', () => {
    const candidate = makeCandidate('node')
    writeCandidate(root, candidate)
    expect(promoteCandidate(root, candidate.candidate_id, { name: 'once' }).success).toBe(true)
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'twice' })
    expect(res.success).toBe(false)
    expect(res.reason).toBe('already_promoted')
  })

  it('discarded 候选 → invalid_status（CLI 映射 exit 2）', () => {
    const candidate = makeCandidate('node', { status: 'discarded', discardReason: 'test' })
    writeCandidate(root, candidate)
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'discarded' })
    expect(res.reason).toBe('invalid_status')
    expect(res.message).toContain('discarded')
  })
})

describe('evolve promote：dry-run 与结构门禁', () => {
  it('--dry-run 返回路径/frontmatter/门禁，但不产生任何文件', () => {
    const candidate = makeCandidate('skill')
    writeCandidate(root, candidate)
    const before = oceanSnapshot()
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'dry-skill', dryRun: true })
    expect(res.success).toBe(true)
    expect(res.action).toBe('dry_run')
    expect(res.targetPath).toBe(path.join(root, '.ocean', 'skills', 'dry-skill'))
    expect(res.frontmatter).toMatchObject({ name: 'dry-skill' })
    expect(res.gates.every((gate) => gate.ok)).toBe(true)
    expect(oceanSnapshot()).toEqual(before)
  })

  it('checkStructureGate 直接校验空正文 → empty_body', () => {
    const res = checkStructureGate({
      kind: 'nodes',
      name: 'empty-body',
      content: '---\nname: empty-body\ndescription: 有描述\n---\n\n   \n',
      existing: new Set(),
      existingAssets: new Set(),
    })
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('empty_body')
  })

  it('入队结果能被 review list/readEntry 读回 pending（走的是现有队列）', () => {
    const candidate = makeCandidate('resource')
    writeCandidate(root, candidate)
    const res = promoteCandidate(root, candidate.candidate_id, { name: 'queued-resource' })
    expect(res.success).toBe(true)
    const pending = listQueue(root, 'pending')
    expect(pending.map((entry) => `${entry.kind}/${entry.name}`)).toContain('resources/queued-resource')
    const entry = readEntry(root, 'resources', 'queued-resource', res.timestamp!)
    expect(entry?.status).toBe('pending')
    expect(entry?.provenance?.candidate_id).toBe(candidate.candidate_id)
  })
})
