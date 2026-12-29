// E2E 种子：在 /tmp 沙盒项目里开启资产托管并投一条 pending 审核条目（走真实 initReviewGit + enqueue）。
// 由 scripts/e2e/evolve-gui-interactions.mjs 用 esbuild 打包成 CJS 后以独立 node 进程运行。
import * as fs from 'node:fs'
import { initReviewGit } from '../../electron/core/review-git'
import { enqueue } from '../../electron/core/review-queue'

async function main(): Promise<void> {
  const root = process.argv[2]
  const name = process.argv[3] || 'E2E待审节点'
  if (!root) throw new Error('usage: <projectRoot> [name]')
  fs.mkdirSync(root, { recursive: true })
  const init = initReviewGit(root)
  const marker = `E2E_DIFF_MARKER_${Date.now()}`
  const res = enqueue(root, {
    kind: 'nodes',
    name,
    source: 'create',
    provenance: { kind: 'manual', ref: 'e2e-seed', actor: 'agent:e2e' },
    files: [{ relPath: `${name}.md`, content: `---\nname: ${name}\n---\n# ${name}\n\n${marker}\n` }],
  })
  process.stdout.write(JSON.stringify({ init, res, marker }))
}

main().catch((error) => {
  process.stderr.write(String(error?.stack ?? error))
  process.exit(1)
})
