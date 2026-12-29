// 跨进程 ingest 测试用的子进程入口：真实读取会话文件 → adaptLines → ingestTrace。
// 本文件不是测试（不会被 vitest 收集），仅由 run-store.cross-process 用例用 esbuild
// 打包成 CJS 后以独立 node 进程启动，用于验证 run-store 在多进程并发下的 trace 落盘行为。
import * as fs from 'node:fs'
import { adaptLines, detectHarness } from '../../run-record'
import { ingestTrace } from '../../run-store'

async function main(): Promise<void> {
  const sessionFile = process.argv[2]
  const root = process.argv[3]
  if (!sessionFile || !root) throw new Error('usage: <sessionFile> <root>')
  const lines = fs.readFileSync(sessionFile, 'utf-8').split(/\r?\n/)
  const harness = detectHarness(lines)
  if (!harness) throw new Error('cannot detect harness')
  const adapted = adaptLines(lines, harness)
  const result = await ingestTrace(root, adapted.events, { source_file: sessionFile, damaged: adapted.damaged })
  process.stdout.write(JSON.stringify(result))
}

main().catch((error) => {
  process.stderr.write(String(error?.stack ?? error))
  process.exit(1)
})
