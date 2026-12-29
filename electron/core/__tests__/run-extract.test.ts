import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { buildAnchors, type RunAnchor } from '../run-anchor'
import {
  candidateId,
  candidatePath,
  candidatesDir,
  listCandidates,
  readCandidate,
  writeCandidate,
  type RunCandidate,
} from '../run-candidate'
import {
  DEFAULT_EXTRACT_CONFIG,
  extractConfigPath,
  normalizeExtractConfig,
  readExtractConfig,
} from '../run-extract-config'
import {
  EXTRACT_PROMPT_VERSION,
  applyFlagConsistency,
  buildExtractPayload,
  decideCandidateType,
  emptyExtractFacts,
  estimateInputTokens,
  extractRun,
  findEvidenceSeq,
  hasImperativeWording,
  isEphemeralObservation,
  parseExtractFacts,
  renderExtractPrompt,
  resolveCandidateType,
  truncateEventContent,
  type ExtractModelClient,
  type ExtractModelRequest,
} from '../run-extract'
import type { RunEvent } from '../run-record'
import { ingestRun, writeRunAnchors } from '../run-store'

const RUN_ID = 'run-extract-fixture'

function event(seq: number, overrides: Partial<RunEvent> = {}): RunEvent {
  return {
    run_id: RUN_ID,
    harness: 'codex',
    harness_version: 'test',
    project_root: '/tmp/ocean-extract',
    seq,
    ts: `2026-12-29T00:00:${String(seq).padStart(2, '0')}.000Z`,
    role: null,
    kind: 'message',
    tool: null,
    args_digest: null,
    status: 'ok',
    duration_ms: null,
    content: '',
    ...overrides,
  }
}

const BASE_EVENTS: RunEvent[] = [
  event(1, { role: 'user', content: '构建失败了，帮我看看' }),
  event(2, { role: 'assistant', content: '我来运行构建命令' }),
  event(3, { kind: 'tool_call', role: 'assistant', tool: 'exec_command', content: 'pnpm build' }),
  event(4, {
    kind: 'tool_result',
    role: 'tool',
    tool: 'exec_command',
    status: 'failed',
    content: "ENOENT: no such file or directory, open 'package.json'",
  }),
  event(5, { role: 'assistant', content: '目录里没有 package.json，需要先确认项目根目录' }),
  event(6, { role: 'user', content: '那就先检查目录结构' }),
]

let root: string

function writeConfig(overrides: Record<string, unknown> = {}): void {
  const file = extractConfigPath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    enabled: true,
    providerId: 'fake-provider',
    model: 'fake-model',
    temperature: 0,
    maxTokens: 512,
    windowBefore: 3,
    windowAfter: 3,
    maxCandidatesPerRun: 5,
    ...overrides,
  }, null, 2))
}

async function setup(): Promise<RunAnchor[]> {
  await ingestRun(root, BASE_EVENTS)
  const anchors = buildAnchors(RUN_ID, BASE_EVENTS)
  writeRunAnchors(root, RUN_ID, anchors)
  writeConfig()
  return anchors
}

function fakeClient(
  handler: (request: ExtractModelRequest, call: number) => Promise<{ content: string; usage?: any }>,
): ExtractModelClient & { calls: ExtractModelRequest[] } {
  const calls: ExtractModelRequest[] = []
  return {
    calls,
    async complete(request) {
      calls.push(request)
      return handler(request, calls.length)
    },
  }
}

const validRule = {
  claim: '构建前必须确认 package.json 位于项目根目录',
  scope: 'repo',
  evidence_quote: "ENOENT: no such file or directory, open 'package.json'",
  flags: {
    imperative: true,
    has_reproduction: false,
    has_steps: false,
    has_tool_list: false,
    has_io_contract: false,
    is_task_state: false,
    is_role_definition: false,
  },
  confidence: 0.9,
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-run-extract-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('extract 配置', () => {
  it('文件不存在时用默认值：enabled=true、window 3/3、maxCandidatesPerRun=5', () => {
    expect(readExtractConfig(root)).toEqual(DEFAULT_EXTRACT_CONFIG)
  })

  it('非法 JSON 或字段类型错误回落默认值，合法字段保留', () => {
    const file = extractConfigPath(root)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{bad json')
    expect(readExtractConfig(root)).toEqual(DEFAULT_EXTRACT_CONFIG)

    fs.writeFileSync(file, JSON.stringify({
      enabled: false,
      providerId: 'p',
      model: 'm',
      temperature: 0.2,
      maxTokens: 0,
      windowBefore: -1,
      windowAfter: 4,
      maxCandidatesPerRun: 2.5,
    }))
    expect(readExtractConfig(root)).toEqual({
      ...DEFAULT_EXTRACT_CONFIG,
      enabled: false,
      providerId: 'p',
      model: 'm',
      temperature: 0.2,
      windowAfter: 4,
    })
  })

  it('normalizeExtractConfig 忽略未知字段', () => {
    expect(normalizeExtractConfig({ enabled: true, extra: 1 })).toEqual({ ...DEFAULT_EXTRACT_CONFIG, enabled: true })
  })
})

describe('类型判定（固定顺序，模型不参与）', () => {
  const flags = (overrides: Partial<Record<string, boolean>> = {}) => ({
    imperative: false,
    has_reproduction: false,
    has_steps: false,
    has_tool_list: false,
    has_io_contract: false,
    is_task_state: false,
    is_role_definition: false,
    ...overrides,
  })

  it('imperative 优先级最高', () => {
    expect(decideCandidateType(flags({ imperative: true, has_reproduction: true, has_steps: true, has_tool_list: true, has_io_contract: true, is_task_state: true }))).toBe('rule')
  })

  it('顺序：knowledge → skill/resource → node → memory → undetermined', () => {
    expect(decideCandidateType(flags({ has_reproduction: true, has_steps: true }))).toBe('knowledge')
    expect(decideCandidateType(flags({ has_steps: true, has_tool_list: true, has_io_contract: true }))).toBe('skill')
    expect(decideCandidateType(flags({ has_steps: true, has_io_contract: true }))).toBe('resource')
    expect(decideCandidateType(flags({ has_io_contract: true, is_task_state: true }))).toBe('node')
    expect(decideCandidateType(flags({ is_task_state: true }))).toBe('memory')
    expect(decideCandidateType(flags({ is_role_definition: true }))).toBe('undetermined')
    expect(decideCandidateType(flags())).toBe('undetermined')
  })

  it('knowledge 缺 scope 降级 undetermined；rule 缺反例证据降级 undetermined', async () => {
    const anchors = await setup()
    const toolAnchor = anchors.find((anchor) => anchor.kind === 'tool_failure')!
    const knowledge = emptyExtractFacts()
    knowledge.flags.has_reproduction = true
    expect(resolveCandidateType(knowledge, 4, toolAnchor)).toMatchObject({
      type: 'undetermined', downgradedFrom: 'knowledge', downgradeReason: 'missing_scope',
    })

    const rule = emptyExtractFacts()
    rule.claim = '构建前必须确认 package.json 位于项目根目录'
    rule.flags.imperative = true
    rule.scope = 'repo'
    // 验证锚不是反例锚：即使 evidence 命中，也降级
    const decisionAnchor: RunAnchor = { ...toolAnchor, kind: 'decision', evidenceSeqs: [5] }
    expect(resolveCandidateType(rule, 5, decisionAnchor)).toMatchObject({
      type: 'undetermined', downgradedFrom: 'rule', downgradeReason: 'missing_counterexample_evidence',
    })
    // tool_failure 锚 + 引用锚点 evidenceSeq：rule 成立
    expect(resolveCandidateType(rule, 4, toolAnchor).type).toBe('rule')
  })
})

describe('一致性守卫（代码侧，不依赖 prompt）', () => {
  const flags = (overrides: Partial<Record<string, boolean>> = {}) => ({
    imperative: false,
    has_reproduction: false,
    has_steps: false,
    has_tool_list: false,
    has_io_contract: false,
    is_task_state: false,
    is_role_definition: false,
    ...overrides,
  })

  it('六个类型 flag 全 true → 低置信 undetermined，记 lowConfidenceReason', async () => {
    const allTrue = flags({ imperative: true, has_reproduction: true, has_steps: true, has_tool_list: true, has_io_contract: true, is_task_state: true })
    const consistency = applyFlagConsistency('必须遵守的规则', allTrue)
    expect(consistency.lowConfidenceReason).toBe('all_flags_true')
    expect(consistency.flagAdjustments).toEqual([])

    const anchors = await setup()
    const client = fakeClient(async () => ({
      content: JSON.stringify({
        claim: '工具 exec_command 失败，输出包含 zsh:1: == not found 错误',
        scope: 'zsh',
        evidence_quote: "ENOENT: no such file or directory, open 'package.json'",
        flags: allTrue,
        confidence: 0.9,
      }),
    }))
    const result = await extractRun(root, RUN_ID, { client, anchorId: anchors[0].anchor_id })
    const candidate = result.candidates[0]
    expect(candidate.status).toBe('proposed')
    expect(candidate.type).toBe('undetermined')
    expect(candidate.lowConfidenceReason).toBe('all_flags_true')
    // 原始六个 flag 全真即记低置信；imperative 同时因 claim 无祈使词被纠偏
    expect(candidate.flags?.imperative).toBe(false)
    expect(candidate.flagAdjustments?.[0]).toMatchObject({ flag: 'imperative', from: true, to: false })
  })

  it('六个类型 flag 全 false → 低置信 undetermined，记 lowConfidenceReason', async () => {
    const allFalse = flags()
    const consistency = applyFlagConsistency('设计在 2026-12-04 冻结，但 description 与评论冲突', allFalse)
    expect(consistency.lowConfidenceReason).toBe('all_flags_false')

    const anchors = await setup()
    const client = fakeClient(async () => ({
      content: JSON.stringify({
        claim: '设计在 2026-12-04 冻结，但 description 与评论冲突',
        scope: '',
        evidence_quote: "ENOENT: no such file or directory, open 'package.json'",
        flags: allFalse,
        confidence: 0.4,
      }),
    }))
    const result = await extractRun(root, RUN_ID, { client, anchorId: anchors[0].anchor_id })
    const candidate = result.candidates[0]
    expect(candidate.type).toBe('undetermined')
    expect(candidate.lowConfidenceReason).toBe('all_flags_false')
    expect(candidate.flags).toEqual(allFalse)
  })

  it('claim 无祈使词却 imperative=true → 降为 false 并记录，不判 rule', async () => {
    const contradict = flags({ imperative: true })
    expect(hasImperativeWording('工具执行失败了')).toBe(false)
    const consistency = applyFlagConsistency('工具执行失败了', contradict)
    expect(consistency.lowConfidenceReason).toBeNull()
    expect(consistency.flags.imperative).toBe(false)
    expect(consistency.flagAdjustments).toEqual([
      { flag: 'imperative', from: true, to: false, reason: 'imperative_without_imperative_wording' },
    ])

    const anchors = await setup()
    const toolAnchor = anchors.find((anchor) => anchor.kind === 'tool_failure')!
    const client = fakeClient(async () => ({
      content: JSON.stringify({
        claim: '工具 exec_command 失败，输出包含 ENOENT 错误',
        scope: 'repo',
        evidence_quote: "ENOENT: no such file or directory, open 'package.json'",
        flags: contradict,
        confidence: 0.8,
      }),
    }))
    const result = await extractRun(root, RUN_ID, { client, anchorId: toolAnchor.anchor_id })
    const candidate = result.candidates[0]
    expect(candidate.type).not.toBe('rule')
    expect(candidate.flags?.imperative).toBe(false)
    expect(candidate.flagAdjustments?.[0]).toMatchObject({ flag: 'imperative', from: true, to: false })
  })

  it('claim 含祈使词时保留 imperative=true（不误伤真规则）', () => {
    expect(hasImperativeWording('构建前必须先确认 package.json')).toBe(true)
    expect(hasImperativeWording('never call this twice')).toBe(true)
    const consistency = applyFlagConsistency('构建前必须先确认 package.json', flags({ imperative: true }))
    expect(consistency.flags.imperative).toBe(true)
    expect(consistency.flagAdjustments).toEqual([])
  })
})

describe('few-shot 不影响解析路径', () => {
  it('prompt 含多条判例，但 parseExtractFacts 仍只解析单条模型响应', async () => {
    const anchors = await setup()
    const anchor = anchors[0]
    const payload = buildExtractPayload(anchor, BASE_EVENTS, { windowBefore: 3, windowAfter: 3 })
    const prompt = renderExtractPrompt(payload)
    expect(prompt).toContain('判例（few-shot）')
    // 四条判例各有一个 "claim":，prompt 里会出现多个 JSON，但解析只针对模型响应
    expect((prompt.match(/"claim":/g) || []).length).toBeGreaterThanOrEqual(4)
    const parsed = parseExtractFacts(JSON.stringify(validRule))
    expect(parsed.claim).toBe(validRule.claim)
    expect(parsed.flags).toEqual(validRule.flags)
  })

  it('promptVersion 是 12 位十六进制（模板变更即换版本）', () => {
    expect(EXTRACT_PROMPT_VERSION).toMatch(/^[a-f0-9]{12}$/)
  })
})

describe('模型输出解析与证据指针', () => {
  it('容忍 ```json 代码块', () => {
    expect(parseExtractFacts('```json\n' + JSON.stringify(validRule) + '\n```').claim).toBe(validRule.claim)
  })

  it('非 JSON 抛 ExtractJsonError；flags 缺失时全部按 false 处理', () => {
    expect(() => parseExtractFacts('模型拒绝输出')).toThrow(/invalid json/)
    const facts = parseExtractFacts(JSON.stringify({ claim: 'x', evidence_quote: 'y' }))
    expect(facts.flags).toEqual(emptyExtractFacts().flags)
    expect(decideCandidateType(facts.flags)).toBe('undetermined')
  })

  it('evidence_quote 必须逐字命中事件原文；优先锚点 evidenceSeqs', async () => {
    const anchors = await setup()
    const anchor = anchors.find((item) => item.kind === 'tool_failure')!
    const payload = buildExtractPayload(anchor, BASE_EVENTS, { windowBefore: 3, windowAfter: 3 })
    expect(findEvidenceSeq(anchor, BASE_EVENTS, "open 'package.json'")).toBe(4)
    expect(findEvidenceSeq(anchor, BASE_EVENTS, 'open package.json')).toBeNull()
    expect(payload.events.map((item) => item.seq)).toEqual([1, 2, 3, 4, 5, 6])
  })
})

describe('extractRun', () => {
  it('正常抽取：写 proposed 候选，类型由规则算，evidence.seq 命中', async () => {
    await setup()
    const client = fakeClient(async () => ({ content: JSON.stringify(validRule), usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } }))
    const result = await extractRun(root, RUN_ID, { client })

    expect(result.calls).toBe(1)
    expect(result.errors).toEqual([])
    expect(result.candidates).toHaveLength(1)
    const candidate = result.candidates[0]
    expect(candidate.type).toBe('rule')
    expect(candidate.status).toBe('proposed')
    expect(candidate.evidence.seq).toBe(4)
    expect(candidate.model.providerId).toBe('fake-provider')
    expect(candidate.model.model).toBe('fake-model')
    expect(candidate.model.promptVersion).toBe(EXTRACT_PROMPT_VERSION)
    expect(candidate.model.temperature).toBe(0)
    expect(result.usage).toEqual({ callsWithUsage: 1, inputTokens: 100, outputTokens: 20, totalTokens: 120 })

    const file = candidatePath(root, candidate.candidate_id)
    expect(fs.existsSync(file)).toBe(true)
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8'))
    expect(onDisk).toMatchObject({ candidate_id: candidate.candidate_id, run_id: RUN_ID, type: 'rule', status: 'proposed' })
  })

  it('evidence_quote 对不上事件原文：整条 discarded 且记录原因', async () => {
    await setup()
    const client = fakeClient(async () => ({
      content: JSON.stringify({ ...validRule, evidence_quote: 'package.json is definitely missing' }),
    }))
    const result = await extractRun(root, RUN_ID, { client })
    expect(result.candidates).toHaveLength(1)
    const candidate = result.candidates[0]
    expect(candidate.status).toBe('discarded')
    expect(candidate.discardReason).toBe('evidence_quote_not_in_window')
    expect(candidate.evidence).toEqual({ seq: null, quote: 'package.json is definitely missing' })
  })

  it('evidence_quote 命中窗口外事件：仍判 discarded（硬校验只看窗口）', async () => {
    const events = [
      ...BASE_EVENTS,
      event(7, { role: 'user', content: '顺便问下别的' }),
      event(8, { role: 'assistant', content: '窗口外的事件 A' }),
      event(9, { role: 'user', content: 'OUTSIDE_WINDOW_ONLY 这段文字不在锚点窗口里' }),
    ]
    await ingestRun(root, events)
    writeRunAnchors(root, RUN_ID, buildAnchors(RUN_ID, events))
    writeConfig()
    const client = fakeClient(async () => ({
      content: JSON.stringify({ ...validRule, evidence_quote: 'OUTSIDE_WINDOW_ONLY' }),
    }))
    const result = await extractRun(root, RUN_ID, { client })
    expect(result.candidates[0].status).toBe('discarded')
    expect(result.candidates[0].discardReason).toBe('evidence_quote_not_in_window')
  })

  it('flags 缺失或不满足必填字段：降级 undetermined 但仍为 proposed', async () => {
    await setup()
    const client = fakeClient(async () => ({
      content: JSON.stringify({
        claim: '项目使用 pnpm',
        scope: '',
        evidence_quote: "ENOENT: no such file or directory, open 'package.json'",
        flags: { has_reproduction: true },
        confidence: 0.5,
      }),
    }))
    const result = await extractRun(root, RUN_ID, { client })
    const candidate = result.candidates[0]
    expect(candidate.status).toBe('proposed')
    expect(candidate.type).toBe('undetermined')
    expect(candidate.typeDowngradedFrom).toBe('knowledge')
    expect(candidate.typeDowngradeReason).toBe('missing_scope')
  })

  it('模型返回非 JSON：discarded invalid_json，不抛异常', async () => {
    await setup()
    const client = fakeClient(async () => ({ content: '我认为这是一条规则，但我不输出 JSON。' }))
    const result = await extractRun(root, RUN_ID, { client })
    expect(result.errors).toEqual([])
    expect(result.candidates[0].status).toBe('discarded')
    expect(result.candidates[0].discardReason).toMatch(/^invalid json:/)
  })

  it('模型超时/报错：discarded model_error 并记入 errors，不中断批次', async () => {
    await setup()
    const client = fakeClient(async () => {
      throw new Error('请求超时（90000ms）')
    })
    const result = await extractRun(root, RUN_ID, { client })
    expect(result.calls).toBe(1)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0].anchor_id).toBe(result.candidates[0].anchor_id)
    expect(result.candidates[0].status).toBe('discarded')
    expect(result.candidates[0].discardReason).toMatch(/^model_error: 请求超时/)
    expect(readCandidate(root, result.candidates[0].candidate_id)).not.toBeNull()
  })

  it('--dry-run：只产出 payload 摘要，不调用客户端、不写候选', async () => {
    await setup()
    const client = fakeClient(async () => {
      throw new Error('dry-run 不应调用客户端')
    })
    const result = await extractRun(root, RUN_ID, { dryRun: true, client })
    expect(client.calls).toHaveLength(0)
    expect(result.calls).toBe(0)
    expect(result.payloads).toHaveLength(1)
    expect(result.payloads[0].eventSeqs).toEqual([1, 2, 3, 4, 5, 6])
    expect(result.payloads[0].promptChars).toBeGreaterThan(100)
    expect(result.candidates).toEqual([])
    expect(fs.existsSync(candidatesDir(root))).toBe(false)
  })

  it('--limit 与 maxCandidatesPerRun 取更小值；--anchor 过滤', async () => {
    const events = [
      ...BASE_EVENTS.slice(0, 4),
      event(5, { kind: 'tool_result', role: 'tool', tool: 'exec_command', status: 'failed', content: 'second failure EACCES' }),
      event(6, { role: 'assistant', content: '继续排查' }),
    ]
    await ingestRun(root, events)
    writeRunAnchors(root, RUN_ID, buildAnchors(RUN_ID, events))
    writeConfig({ maxCandidatesPerRun: 5 })
    const anchors = buildAnchors(RUN_ID, events).filter((anchor) => anchor.kind === 'tool_failure')
    expect(anchors.length).toBeGreaterThanOrEqual(2)

    const client = fakeClient(async () => ({ content: JSON.stringify(validRule) }))
    const limited = await extractRun(root, RUN_ID, { client, limit: 1 })
    expect(limited.calls).toBe(1)

    const target = anchors[1]
    const single = await extractRun(root, RUN_ID, { client, anchorId: target.anchor_id })
    expect(single.calls).toBe(1)
    expect(single.payloads[0].anchor_id).toBe(target.anchor_id)
  })

  it('没有锚点时明确报错，不发模型请求', async () => {
    await ingestRun(root, BASE_EVENTS)
    writeConfig()
    const client = fakeClient(async () => ({ content: JSON.stringify(validRule) }))
    await expect(extractRun(root, RUN_ID, { client })).rejects.toThrow(/还没有锚点/)
    expect(client.calls).toHaveLength(0)
  })

  it('enabled=false 时直接返回，不读锚点也不调用模型', async () => {
    await setup()
    writeConfig({ enabled: false })
    const client = fakeClient(async () => ({ content: JSON.stringify(validRule) }))
    const result = await extractRun(root, RUN_ID, { client })
    expect(result.enabled).toBe(false)
    expect(result.calls).toBe(0)
    expect(client.calls).toHaveLength(0)
  })
})

describe('瞬时观测价值过滤（verification 出口）', () => {
  const flags = (overrides: Partial<Record<string, boolean>> = {}) => ({
    imperative: false,
    has_reproduction: false,
    has_steps: false,
    has_tool_list: false,
    has_io_contract: false,
    is_task_state: false,
    is_role_definition: false,
    ...overrides,
  })

  async function setupVerification(): Promise<RunAnchor> {
    const events: RunEvent[] = [
      event(1, { role: 'user', content: '跑一下测试' }),
      event(2, { kind: 'tool_call', role: 'assistant', tool: 'exec_command', content: 'pnpm vitest run' }),
      event(3, {
        kind: 'test_result',
        role: 'tool',
        tool: 'exec_command',
        status: 'ok',
        content: 'Test Files  4 passed (4)\n      Tests  34 passed (34)',
      }),
    ]
    await ingestRun(root, events)
    const anchors = buildAnchors(RUN_ID, events)
    writeRunAnchors(root, RUN_ID, anchors)
    writeConfig()
    const anchor = anchors.find((item) => item.kind === 'verification')
    if (!anchor) throw new Error('fixture missing verification anchor')
    return anchor
  }

  it('isEphemeralObservation：只对 verification 生效，因果/条件反例保留', () => {
    expect(isEphemeralObservation('测试结果为 5 个失败、840 个通过、54 个跳过', 'verification')).toBe(true)
    expect(isEphemeralObservation('耗时 1.2s，退出码 1', 'verification')).toBe(true)
    expect(isEphemeralObservation('测试结果为 5 个失败、840 个通过', 'tool_failure')).toBe(false)
    expect(isEphemeralObservation('X 条件下这条测试必然失败，因为 Y', 'verification')).toBe(false)
    expect(isEphemeralObservation('如果 package.json 缺失，这条测试会失败', 'verification')).toBe(false)
  })

  it('verification + 纯计数 claim → ephemeral 丢弃，类型仍按原映射保留', async () => {
    const anchor = await setupVerification()
    const client = fakeClient(async () => ({
      content: JSON.stringify({
        claim: '测试结果为 4 个测试文件通过、34 个测试通过',
        scope: 'repo',
        evidence_quote: 'Tests  34 passed (34)',
        flags: flags({ is_task_state: true }),
        confidence: 0.9,
      }),
    }))
    const result = await extractRun(root, RUN_ID, { client, anchorId: anchor.anchor_id })
    expect(result.calls).toBe(1)
    expect(result.candidates[0]).toMatchObject({
      type: 'memory',
      status: 'discarded',
      discardReason: 'ephemeral_observation',
      ephemeral: true,
    })
    expect(readCandidate(root, result.candidates[0].candidate_id)).toMatchObject({
      ephemeral: true,
      status: 'discarded',
      discardReason: 'ephemeral_observation',
    })
  })

  it('verification + 含「因为」的 claim → 保留 proposed，类型按原映射', async () => {
    const anchor = await setupVerification()
    const client = fakeClient(async () => ({
      content: JSON.stringify({
        claim: '测试结果为 1 个失败，原因是 package.json 缺失导致构建入口无法解析',
        scope: 'vitest',
        evidence_quote: 'Tests  34 passed (34)',
        flags: flags({ has_reproduction: true }),
        confidence: 0.9,
      }),
    }))
    const result = await extractRun(root, RUN_ID, { client, anchorId: anchor.anchor_id })
    expect(result.candidates[0]).toMatchObject({
      type: 'knowledge',
      status: 'proposed',
      ephemeral: false,
    })
    expect(result.candidates[0].discardReason).toBeUndefined()
  })

  it('非 verification 锚点的计数类 claim → 不误杀', async () => {
    const anchors = await setup()
    const toolAnchor = anchors.find((anchor) => anchor.kind === 'tool_failure')!
    const client = fakeClient(async () => ({
      content: JSON.stringify({
        claim: '工具输出包含 34 个通过、1 个失败',
        scope: 'exec_command',
        evidence_quote: "ENOENT: no such file or directory, open 'package.json'",
        flags: flags({ is_task_state: true }),
        confidence: 0.8,
      }),
    }))
    const result = await extractRun(root, RUN_ID, { client, anchorId: toolAnchor.anchor_id })
    expect(result.candidates[0]).toMatchObject({
      type: 'memory',
      status: 'proposed',
      ephemeral: false,
    })
  })
})

describe('候选存储', () => {
  it('candidate_id 稳定、非法 id 拒绝、按 run 过滤、坏文件跳过', async () => {
    const id1 = candidateId('run-a', 'anchor-a', EXTRACT_PROMPT_VERSION)
    expect(id1).toBe(candidateId('run-a', 'anchor-a', EXTRACT_PROMPT_VERSION))
    expect(id1).toMatch(/^cand-[a-f0-9]{16}$/)
    expect(() => candidatePath(root, '../escape')).toThrow(/非法的 candidate_id/)

    const candidate: RunCandidate = {
      candidate_id: id1,
      run_id: 'run-a',
      anchor_id: 'anchor-a',
      type: 'knowledge',
      claim: 'c',
      scope: 's',
      evidence: { seq: 1, quote: 'q' },
      model: { providerId: 'p', model: 'm', promptVersion: EXTRACT_PROMPT_VERSION, temperature: 0 },
      status: 'proposed',
      ephemeral: false,
    }
    writeCandidate(root, candidate)
    writeCandidate(root, { ...candidate, candidate_id: candidateId('run-b', 'anchor-b', EXTRACT_PROMPT_VERSION), run_id: 'run-b' })
    fs.writeFileSync(path.join(candidatesDir(root), 'cand-ffffffffffffffff.json'), '{broken')

    expect(listCandidates(root)).toHaveLength(2)
    expect(listCandidates(root, { runId: 'run-a' })).toEqual([candidate])
    expect(readCandidate(root, id1)).toEqual(candidate)
    expect(readCandidate(root, 'cand-0000000000000000')).toBeNull()
  })
})


describe('输入预算护栏', () => {
  const budgetAnchor = (overrides: Partial<RunAnchor> = {}): RunAnchor => ({
    anchor_id: 'anchor-budget',
    run_id: RUN_ID,
    kind: 'tool_failure',
    startSeq: 5,
    endSeq: 5,
    evidenceSeqs: [5],
    ruleId: 'test.v1',
    confidence: 'rule',
    detail: 'budget window',
    ...overrides,
  })

  it('配置默认值：8000/6000/2000/12000/8000；旧配置缺字段回落默认', () => {
    expect(DEFAULT_EXTRACT_CONFIG).toMatchObject({
      maxEventChars: 8000,
      headChars: 6000,
      tailChars: 2000,
      maxWindowChars: 12000,
      maxInputTokensEstimate: 8000,
    })
    expect(normalizeExtractConfig({
      maxEventChars: 4000,
      headChars: 3000,
      tailChars: 500,
      maxWindowChars: 6000,
      maxInputTokensEstimate: 2000,
    })).toMatchObject({
      maxEventChars: 4000,
      headChars: 3000,
      tailChars: 500,
      maxWindowChars: 6000,
      maxInputTokensEstimate: 2000,
    })
    expect(normalizeExtractConfig({
      maxEventChars: 0,
      headChars: -1,
      tailChars: 'x',
      maxWindowChars: 1.5,
      maxInputTokensEstimate: null,
    })).toMatchObject({
      maxEventChars: 8000,
      headChars: 6000,
      tailChars: 2000,
      maxWindowChars: 12000,
      maxInputTokensEstimate: 8000,
    })
    // 旧配置（无预算字段）与默认一致
    expect(normalizeExtractConfig({ enabled: true, windowBefore: 3, windowAfter: 3 })).toMatchObject({
      maxEventChars: 8000,
      maxWindowChars: 12000,
      maxInputTokensEstimate: 8000,
    })
  })

  it('超大单条事件：保留头尾、中间有 truncated 标记、长度不超过 maxEventChars', () => {
    const head = 'H'.repeat(6000)
    const tail = 'T'.repeat(2000)
    const raw = head + 'middle-'.repeat(40000) + tail
    const out = truncateEventContent(raw, { maxEventChars: 8000, headChars: 6000, tailChars: 2000 })
    expect(out.contentTruncated).toBe(true)
    expect(out.originalChars).toBe(raw.length)
    expect(out.content.length).toBeLessThanOrEqual(8000)
    expect(out.content.startsWith(head)).toBe(true)
    expect(out.content.endsWith('T'.repeat(200))).toBe(true)
    const match = out.content.match(/…\[truncated (\d+) chars\]…/)
    expect(match).not.toBeNull()
    const keptOriginal = out.content.length - match![0].length
    expect(Number(match![1])).toBe(raw.length - keptOriginal)
  })

  it('未超限事件原样返回，不截断', () => {
    const out = truncateEventContent('short content', { maxEventChars: 8000, headChars: 6000, tailChars: 2000 })
    expect(out).toEqual({ content: 'short content', contentTruncated: false, originalChars: 13 })
  })

  it('窗口超预算：先丢 tool_result ok，再丢最老 assistant，绝不丢 user/failed，droppedSeqs 正确', () => {
    const events = [
      event(2, { role: 'user', content: 'U'.repeat(3000) }),
      event(3, { kind: 'tool_result', role: 'tool', tool: 'bash', status: 'ok', content: 'R'.repeat(3000) }),
      event(4, { role: 'assistant', kind: 'message', content: 'A'.repeat(3000) }),
      event(5, { kind: 'tool_result', role: 'tool', tool: 'bash', status: 'failed', content: 'F'.repeat(3000) }),
      event(6, { kind: 'tool_result', role: 'tool', tool: 'bash', status: 'ok', content: 'S'.repeat(1000) }),
      event(7, { role: 'assistant', kind: 'message', content: 'B'.repeat(1000) }),
      event(8, { role: 'user', content: 'V'.repeat(1000) }),
    ]
    const payload = buildExtractPayload(budgetAnchor(), events, {
      windowBefore: 3,
      windowAfter: 3,
      maxWindowChars: 8000,
    })
    expect(payload.droppedSeqs).toEqual([3, 6, 4])
    expect(payload.events.map((e) => e.seq)).toEqual([2, 5, 7, 8])
    expect(payload.overWindowBudget).toBe(false)
    const kept = new Set(payload.events.map((e) => e.seq))
    for (const seq of [2, 5, 8]) expect(kept.has(seq)).toBe(true)
  })

  it('丢弃后仍超预算（全是 user）：droppedSeqs 为空、overWindowBudget=true', () => {
    const events = [
      event(1, { role: 'user', content: 'U'.repeat(4000) }),
      event(2, { role: 'user', content: 'V'.repeat(4000) }),
      event(3, { role: 'user', content: 'W'.repeat(4000) }),
    ]
    const payload = buildExtractPayload(budgetAnchor({ kind: 'decision', startSeq: 2, endSeq: 2, evidenceSeqs: [2] }), events, {
      windowBefore: 3,
      windowAfter: 3,
      maxWindowChars: 8000,
    })
    expect(payload.droppedSeqs).toEqual([])
    expect(payload.overWindowBudget).toBe(true)
    expect(payload.events.map((e) => e.seq)).toEqual([1, 2, 3])
  })

  it('extractRun：全是 user 且窗口超预算 → skipReason=window_over_budget，模型调用 0 次', async () => {
    const events = [
      event(1, { role: 'user', content: 'U'.repeat(4000) }),
      event(2, { role: 'user', content: 'V'.repeat(4000) }),
      event(3, { role: 'user', content: 'W'.repeat(4000) }),
    ]
    await ingestRun(root, events)
    writeRunAnchors(root, RUN_ID, [budgetAnchor({ anchor_id: 'anchor-user-only', kind: 'decision', startSeq: 2, endSeq: 2, evidenceSeqs: [2] })])
    writeConfig({ maxWindowChars: 8000, maxInputTokensEstimate: 100000 })
    const client = fakeClient(async () => {
      throw new Error('不应调用模型')
    })
    const result = await extractRun(root, RUN_ID, { client })
    expect(client.calls).toHaveLength(0)
    expect(result.calls).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.candidates).toEqual([])
    expect(result.payloads[0].skipped).toBe(true)
    expect(result.payloads[0].skipReason).toBe('window_over_budget')
  })

  it('extractRun：token 粗估超 maxInputTokensEstimate → 跳过且不调用模型', async () => {
    await setup()
    writeConfig({ maxInputTokensEstimate: 1 })
    const client = fakeClient(async () => {
      throw new Error('不应调用模型')
    })
    const result = await extractRun(root, RUN_ID, { client })
    expect(client.calls).toHaveLength(0)
    expect(result.calls).toBe(0)
    expect(result.skipped).toBeGreaterThanOrEqual(1)
    expect(result.payloads[0].skipReason).toBe('input_tokens_over_budget')
  })

  it('证据 quote 落在被截断掉的中间部分 → discard evidence_quote_not_in_window', async () => {
    const raw = 'a'.repeat(60000) + 'SECRET_MIDDLE_TOKEN' + 'b'.repeat(60000)
    expect(raw.includes('SECRET_MIDDLE_TOKEN')).toBe(true)
    const events = [
      event(1, { role: 'user', content: '检查失败' }),
      event(2, { kind: 'tool_result', role: 'tool', tool: 'bash', status: 'failed', content: raw }),
      event(3, { role: 'assistant', kind: 'message', content: '已定位' }),
    ]
    await ingestRun(root, events)
    writeRunAnchors(root, RUN_ID, [budgetAnchor({ anchor_id: 'anchor-huge-failed', startSeq: 2, endSeq: 2, evidenceSeqs: [2] })])
    writeConfig()
    const client = fakeClient(async () => ({
      content: JSON.stringify({ ...validRule, evidence_quote: 'SECRET_MIDDLE_TOKEN' }),
    }))
    const result = await extractRun(root, RUN_ID, { client })
    expect(result.calls).toBe(1)
    expect(result.candidates[0].status).toBe('discarded')
    expect(result.candidates[0].discardReason).toBe('evidence_quote_not_in_window')
  })

  it('estimateInputTokens：中文 1.5 字符/token、ASCII 4 字符/token、中英混排', () => {
    expect(estimateInputTokens('')).toBe(0)
    expect(estimateInputTokens('abcd')).toBeCloseTo(1, 6)
    expect(estimateInputTokens('中文中文')).toBeCloseTo(4 / 1.5, 6)
    expect(estimateInputTokens('中文abcd')).toBeCloseTo(2 / 1.5 + 4 / 4, 6)
    const sample = '提交 sha abcd 测试 passed 42'
    const cjkRe = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/
    const chars = [...sample]
    const cjk = chars.filter((ch) => cjkRe.test(ch)).length
    const other = chars.length - cjk
    expect(estimateInputTokens(sample)).toBeCloseTo(cjk / 1.5 + other / 4, 6)
  })
})
