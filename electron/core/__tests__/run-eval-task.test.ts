import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { buildAnchors } from '../run-anchor'
import type { TraceEvent } from '../run-record'
import { ingestTrace, writeTraceAnchors } from '../run-store'
import { extractConfigPath } from '../run-extract-config'
import type { ExtractModelClient, ExtractModelRequest } from '../run-extract'
import {
  EvalTaskConflictError,
  EvalTaskValidationError,
  createEvalTask,
  evalTaskHash,
  evalTasksDir,
  evalTaskPublic,
  listEvalTasks,
  readEvalTask,
  runEvalTask,
  searchEvalTasks,
} from '../run-eval-task'
import { readBatch } from '../run-batch'
import { GITIGNORE_CONTENT, LEGACY_GITIGNORE_CONTENTS } from '../review-git'

const TRACE_A = 'eval-task-a'
const TRACE_B = 'eval-task-b'

function event(traceId: string, seq: number, overrides: Partial<TraceEvent> = {}): TraceEvent {
  return {
    trace_id: traceId,
    harness: 'codex',
    harness_version: 'test',
    project_root: '/tmp/ocean-eval-task',
    seq,
    ts: `2026-12-29T00:00:0${seq}.000Z`,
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

function eventsFor(traceId: string): TraceEvent[] {
  return [
    event(traceId, 1, { role: 'user', content: '构建失败了，帮我看看' }),
    event(traceId, 2, { role: 'assistant', content: '我来运行构建命令' }),
    event(traceId, 3, { kind: 'tool_call', role: 'assistant', tool: 'exec_command', content: 'pnpm build' }),
    event(traceId, 4, {
      kind: 'tool_result',
      role: 'tool',
      tool: 'exec_command',
      status: 'failed',
      content: "ENOENT: no such file or directory, open 'package.json'",
    }),
    event(traceId, 5, { role: 'assistant', content: '目录里没有 package.json，需要先确认项目根目录' }),
    event(traceId, 6, { role: 'user', content: '那就先检查目录结构' }),
  ]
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

function fakeClient(): ExtractModelClient & { calls: ExtractModelRequest[] } {
  const calls: ExtractModelRequest[] = []
  return {
    calls,
    async complete(request) {
      calls.push(request)
      return { content: JSON.stringify(validRule), usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } }
    },
  }
}

let root: string

function writeExtractConfig(overrides: Record<string, unknown> = {}): void {
  const file = extractConfigPath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    enabled: true,
    providerId: '',
    model: '',
    temperature: 0,
    maxTokens: 512,
    windowBefore: 3,
    windowAfter: 3,
    maxCandidatesPerRun: 5,
    ...overrides,
  }, null, 2))
}

function writeLlmConfig(): void {
  fs.writeFileSync(path.join(root, '.ocean', 'llm-config.json'), JSON.stringify({
    providers: [{
      id: 'p1',
      name: 'Alpha',
      type: 'openai',
      baseUrl: 'https://alpha.example/v1',
      apiKey: 'sk-x',
      defaultModel: 'm-def',
      availableModels: ['m-def', 'm-x'],
      isEnabled: true,
      testStatus: 'success',
    }],
  }))
}

async function addTrace(traceId: string): Promise<void> {
  const events = eventsFor(traceId)
  await ingestTrace(root, events)
  writeTraceAnchors(root, traceId, buildAnchors(traceId, events))
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-eval-task-'))
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  writeExtractConfig()
  writeLlmConfig()
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('评测定义 create / 校验', () => {
  it('写 frontmatter + 正文：name/traces/window/limit/model/author/时间齐全', () => {
    const task = createEvalTask(root, '回归-1', {
      traces: ['t1', 't2', 't1'],
      window: 3,
      limit: 1,
      model: 'qwen3.8-flash',
      now: '2026-12-30T00:00:00.000Z',
    })
    expect(task.name).toBe('回归-1')
    expect(task.traces).toEqual(['t1', 't2'])
    expect(task.windowBefore).toBe(3)
    expect(task.windowAfter).toBe(3)
    expect(task.limit).toBe(1)
    expect(task.model).toBe('qwen3.8-flash')
    expect(task.author).toBe('human:' + os.userInfo().username)
    expect(task.createdAt).toBe('2026-12-30T00:00:00.000Z')
    expect(task.updatedAt).toBe('2026-12-30T00:00:00.000Z')
    expect(task.body).toContain('这个评测想验证什么')
    const raw = fs.readFileSync(path.join(evalTasksDir(root), '回归-1.md'), 'utf-8')
    expect(raw.startsWith('---\n')).toBe(true)
    expect(raw).toContain('name: 回归-1')
    expect(raw).toContain('traces: [ t1, t2 ]')
    expect(task.raw).toBe(raw)
  })

  it('同名已存在 → 报冲突且不覆盖原文件', () => {
    createEvalTask(root, 'dup', { traces: ['t1'], now: '2026-12-30T00:00:00.000Z' })
    const file = path.join(evalTasksDir(root), 'dup.md')
    const before = fs.readFileSync(file, 'utf-8')
    expect(() => createEvalTask(root, 'dup', { traces: ['t2'] })).toThrow(EvalTaskConflictError)
    expect(fs.readFileSync(file, 'utf-8')).toBe(before)
  })

  it('空 traces / 非法 name 被拒绝', () => {
    expect(() => createEvalTask(root, 'ok', { traces: [] })).toThrow(EvalTaskValidationError)
    expect(() => createEvalTask(root, 'ok', { traces: ['   '] })).toThrow(EvalTaskValidationError)
    expect(() => createEvalTask(root, 'bad/name', { traces: ['t1'] })).toThrow(EvalTaskValidationError)
    expect(() => createEvalTask(root, 'bad name', { traces: ['t1'] })).toThrow(EvalTaskValidationError)
    expect(() => createEvalTask(root, 'a'.repeat(65), { traces: ['t1'] })).toThrow(EvalTaskValidationError)
    expect(fs.existsSync(path.join(evalTasksDir(root), 'ok.md'))).toBe(false)
  })

  it('文件名与 frontmatter.name 不一致时读取报错', () => {
    const file = path.join(evalTasksDir(root), 'wrong.md')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '---\nname: other\ntraces: [ t1 ]\n---\n\nbody\n')
    expect(() => readEvalTask(root, 'wrong')).toThrow(EvalTaskValidationError)
  })
})

describe('eval/tasks 的 .ocean git 白名单', () => {
  it('默认 .gitignore 常量放行 eval/tasks/**', () => {
    expect(GITIGNORE_CONTENT.split('\n')).toContain('!eval/tasks/**')
  })

  it('旧版 .ocean/.gitignore 在 create 时升级为当前白名单', () => {
    fs.writeFileSync(path.join(root, '.ocean', '.gitignore'), LEGACY_GITIGNORE_CONTENTS[0])
    createEvalTask(root, 'wl', { traces: ['t1'], now: '2026-12-30T00:00:00.000Z' })
    const content = fs.readFileSync(path.join(root, '.ocean', '.gitignore'), 'utf-8')
    expect(content).toBe(GITIGNORE_CONTENT)
    expect(content.split('\n')).toContain('!eval/tasks/**')
  })

  it('用户自定义 .ocean/.gitignore 不会被 create 覆盖', () => {
    const custom = '*\n!*/\n!.gitignore\n!mydir/**\n'
    fs.writeFileSync(path.join(root, '.ocean', '.gitignore'), custom)
    createEvalTask(root, 'wl2', { traces: ['t1'], now: '2026-12-30T00:00:00.000Z' })
    expect(fs.readFileSync(path.join(root, '.ocean', '.gitignore'), 'utf-8')).toBe(custom)
  })
})

describe('评测定义 list / search', () => {
  it('list 按 updatedAt 倒序', () => {
    createEvalTask(root, 'older', { traces: ['t1'], now: '2026-12-30T00:00:00.000Z' })
    createEvalTask(root, 'newer', { traces: ['t1'], now: '2026-12-30T02:00:00.000Z' })
    createEvalTask(root, 'middle', { traces: ['t1'], now: '2026-12-30T01:00:00.000Z' })
    expect(listEvalTasks(root).map((task) => task.name)).toEqual(['newer', 'middle', 'older'])
  })

  it('search 同时命中 name 与正文，大小写不敏感', () => {
    createEvalTask(root, 'Build-Check', { traces: ['t1'], body: '验证构建失败时的提示\n' })
    createEvalTask(root, 'other', { traces: ['t1'], body: '验证 Build 恢复\n' })
    createEvalTask(root, 'unrelated', { traces: ['t1'], body: '无关内容\n' })
    expect(searchEvalTasks(root, 'build').map((task) => task.name).sort()).toEqual(['Build-Check', 'other'])
    expect(searchEvalTasks(root, '构建').map((task) => task.name)).toEqual(['Build-Check'])
    expect(searchEvalTasks(root, 'missing')).toEqual([])
  })
})

describe('评测定义 run', () => {
  it('dry-run 不调用模型，展示每条 trace 的锚点数与 model=task', async () => {
    await addTrace(TRACE_A)
    createEvalTask(root, 'dry', { traces: [TRACE_A], window: 3, limit: 1, model: 'Alpha/m-x' })
    const client = fakeClient()
    const result = await runEvalTask(root, 'dry', { dryRun: true, client })
    expect('dryRun' in result && result.dryRun).toBe(true)
    expect(client.calls).toHaveLength(0)
    if ('dryRun' in result) {
      expect(result.planned).toHaveLength(1)
      expect(result.planned[0]).toMatchObject({ trace_id: TRACE_A, anchors: 1, model: 'm-x', modelSource: 'task' })
    }
  })

  it('两条 trace 生成两个批次，eval/taskHash/model.source=task 正确', async () => {
    await addTrace(TRACE_A)
    await addTrace(TRACE_B)
    const task = createEvalTask(root, 'run-all', { traces: [TRACE_A, TRACE_B], window: 3, limit: 1, model: 'Alpha/m-x' })
    const client = fakeClient()
    const result = await runEvalTask(root, 'run-all', { client })
    if ('dryRun' in result) throw new Error('expected run result')
    expect(result.batches).toHaveLength(2)
    expect(result.skipped).toEqual([])
    expect(client.calls).toHaveLength(2)
    const hash = evalTaskHash(task)
    for (const summary of result.batches) {
      const batch = readBatch(root, summary.batch_id)
      expect(batch).not.toBeNull()
      expect(batch!.eval).toBe('run-all')
      expect(batch!.taskHash).toBe(hash)
      expect(batch!.model.source).toBe('task')
      expect(batch!.model.model).toBe('m-x')
    }
    expect(result.batches.map((batch) => batch.trace_id).sort()).toEqual([TRACE_A, TRACE_B])
  })

  it('trace 不存在时记 skipped 并继续；全部缺失返回空批次', async () => {
    await addTrace(TRACE_A)
    createEvalTask(root, 'partial', { traces: [TRACE_A, 'missing-trace'], limit: 1, model: 'm-def' })
    const partial = await runEvalTask(root, 'partial', { client: fakeClient() })
    if ('dryRun' in partial) throw new Error('expected run result')
    expect(partial.batches).toHaveLength(1)
    expect(partial.skipped).toEqual([{ trace_id: 'missing-trace', reason: 'trace 不存在' }])

    createEvalTask(root, 'all-missing', { traces: ['missing-1', 'missing-2'], limit: 1, model: 'm-def' })
    const allMissing = await runEvalTask(root, 'all-missing', { client: fakeClient() })
    if ('dryRun' in allMissing) throw new Error('expected run result')
    expect(allMissing.batches).toEqual([])
    expect(allMissing.skipped.map((item) => item.trace_id)).toEqual(['missing-1', 'missing-2'])
  })

  it('任务 window 覆盖 setting/extract.json，并写进批次 config', async () => {
    await addTrace(TRACE_A)
    createEvalTask(root, 'window', { traces: [TRACE_A], window: 1, limit: 1, model: 'm-def' })
    const result = await runEvalTask(root, 'window', { client: fakeClient() })
    if ('dryRun' in result) throw new Error('expected run result')
    const batch = readBatch(root, result.batches[0].batch_id)
    expect(batch!.config.windowBefore).toBe(1)
    expect(batch!.config.windowAfter).toBe(1)
  })
})

describe('evalTaskPublic', () => {
  it('不含 raw，但保留完整定义字段', () => {
    const task = createEvalTask(root, 'pub', { traces: ['t1'], model: 'm-x' })
    const pub = evalTaskPublic(task) as Record<string, unknown>
    expect(pub.raw).toBeUndefined()
    expect(pub.name).toBe('pub')
    expect(pub.traces).toEqual(['t1'])
  })
})
