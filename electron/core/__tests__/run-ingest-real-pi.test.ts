// 用「真实 ~/.pi/agent/sessions 下的 .jsonl」跑一次 ingest（复制到 /tmp 沙盒）。
// 目的：现有 adaptPi 只用 fixture 覆盖过，这里补真实 pi 会话数据的端到端落盘验证。
//
// 前置条件（CI）：运行机器上存在 ~/.pi/agent/sessions 且其中至少有一份合法 pi 会话。
// 不满足时本用例 skip 并打印原因（真实数据无法进仓库：避免提交用户隐私/密钥）。
import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { adaptPi, detectHarness, redactSecrets } from '../run-record'
import { eventsPath, ingestTrace } from '../run-store'

// 与 redactSecrets 覆盖范围一致的探测正则（global 版用于提取具体 token）。
const SECRET_PROBES: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bBearer\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|[A-Za-z0-9._~+/=-]+)/gi,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bapi_key\b\s*[=:]\s*["']?[A-Za-z0-9._~+/=-]{4,}["']?/gi,
]

function walkJsonl(dir: string): string[] {
  const out: string[] = []
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(full)
    }
  }
  return out
}

/** 从真实文本里提取 redactSecrets 会替换的具体 token（用于断言落盘后确实被抹掉）。 */
function collectSecrets(text: string): string[] {
  const found = new Set<string>()
  for (const probe of SECRET_PROBES) {
    probe.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = probe.exec(text)) !== null) {
      if (match[0]) found.add(match[0])
      if (match.index === probe.lastIndex) probe.lastIndex++
    }
  }
  return [...found]
}

function isPiSession(text: string): boolean {
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      return JSON.parse(line)?.type === 'session'
    } catch {
      return false
    }
  }
  return false
}

interface Candidate {
  file: string
  raw: string
  secrets: string[]
}

/** 选一份真实 pi 会话：优先「含可脱敏 secret」的小文件，实在没有就退而取任一合法 pi 会话。 */
function pickRealPiSession(sessionsDir: string): Candidate | null {
  if (!fs.existsSync(sessionsDir)) return null
  const files = walkJsonl(sessionsDir)
    .map((file) => {
      try { return { file, size: fs.statSync(file).size } } catch { return null }
    })
    .filter((x): x is { file: string; size: number } => !!x && x.size > 128 && x.size < 2_500_000)
    .sort((a, b) => a.size - b.size)

  let fallback: Candidate | null = null
  let scanned = 0
  for (const { file } of files) {
    if (scanned++ > 600) break
    let raw: string
    try { raw = fs.readFileSync(file, 'utf-8') } catch { continue }
    if (!isPiSession(raw)) continue
    const secrets = collectSecrets(raw)
    const cand: Candidate = { file, raw, secrets }
    if (!fallback) fallback = cand
    if (secrets.length > 0) return cand
  }
  return fallback
}

describe('真实 pi 会话 ingest', () => {
  it('真实 ~/.pi 会话复制到 /tmp 后 ingest：事件数 = 落盘行数、seq 连续、脱敏生效', async (ctx) => {
    const sessionsDir = process.env.OCEAN_PI_SESSIONS_DIR || path.join(os.homedir(), '.pi', 'agent', 'sessions')
    const candidate = pickRealPiSession(sessionsDir)
    if (!candidate) {
      ctx.skip() // 前置条件不满足：无真实 pi 会话数据
      // eslint-disable-next-line no-console
      console.warn(`[skip] 未在 ${sessionsDir} 找到可用的真实 pi 会话，跳过真实数据 ingest`)
      return
    }

    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-real-pi-'))
    try {
      // 「复制到 /tmp」后再 ingest，绝不直接读原始文件落盘
      const copy = path.join(sandbox, path.basename(candidate.file))
      fs.copyFileSync(candidate.file, copy)
      const lines = fs.readFileSync(copy, 'utf-8').split(/\r?\n/)

      // 真实 harness 判定 + 真实 adaptPi
      expect(detectHarness(lines)).toBe('pi')
      const { events } = adaptPi(lines)
      if (process.env.OCEAN_REAL_PI_DEBUG === '1') {
        // eslint-disable-next-line no-console
        console.log(`[real-pi] file=${candidate.file} secrets=${candidate.secrets.length} events=${events.length}`)
      }
      expect(events.length).toBeGreaterThan(0)
      expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1))

      // 真实 ingest 落盘
      const result = await ingestTrace(sandbox, events, { source_file: copy })
      expect(result.trace_id).toBe(events[0].trace_id)
      expect(result.total).toBe(events.length)

      // 落盘文件：行数等于事件数，seq 连续，无半截行
      const stored = fs.readFileSync(eventsPath(sandbox, events[0].trace_id), 'utf-8')
      expect(stored.endsWith('\n')).toBe(true)
      const storedLines = stored.slice(0, -1).split('\n')
      expect(storedLines).toHaveLength(events.length)
      const storedSeqs = storedLines.map((line) => JSON.parse(line).seq)
      expect(storedSeqs).toEqual(events.map((event) => event.seq))

      // 脱敏生效：raw 里被识别出的每一段 secret 都不能出现在落盘文本里
      const secrets = collectSecrets(candidate.raw)
      for (const secret of secrets) {
        expect(stored, `落盘后不应残留明文密钥: ${secret.slice(0, 24)}…`).not.toContain(secret)
      }
      if (secrets.length > 0) {
        // 证明是 redactSecrets 真的替换了（而非原始数据本就没有）
        expect(redactSecrets(candidate.raw)).not.toBe(candidate.raw)
        expect(stored).toContain('[REDACTED]')
      } else {
        // 即便该文件本来不含密钥，也要保证落盘后没有任何 secret 形态残留
        expect(collectSecrets(stored)).toEqual([])
      }
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true })
    }
  })
})
