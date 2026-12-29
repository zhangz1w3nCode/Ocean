import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildAssetIndex, resolveAssetIndexDbPath } from '../asset-index'
import { renderReferenceFrontmatter, type AssetReference } from '../reference'

/**
 * CLI E2E：索引可用时 reference in/out/impact 与 knowledge domain search 走 index，
 * 关闭索引后回落 scan；两者输出集合必须一致（顺序可不同）。
 * 用 build:electron 产物以子进程验证（与 cli-reference.test.ts 同一模式）。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)

const dirs: string[] = []

const tmpDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const write = (root: string, rel: string, content: string): void => {
  const abs = path.join(root, '.ocean', ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

const ref = (type: AssetReference['type'], name: string, relation?: string): AssetReference =>
  ({ type, name, ...(relation ? { relation } : {}) } as AssetReference)

const asset = (name: string, refs: AssetReference[], body: string): string =>
  renderReferenceFrontmatter(`---\nname: ${name}\n---\n\n${body}\n`, refs)

const fixture = (): string => {
  const root = tmpDir('ocean-cli-index-ref-')
  write(root, 'asset-root.json', JSON.stringify({ assetRoot: 'codex' }))
  write(root, 'skills/base/SKILL.md', asset('base', [], 'base body'))
  write(root, 'nodes/a.md', asset('a', [ref('skills', 'base', 'uses')], '[[`skills/base/SKILL.md`|uses]]'))
  write(root, 'workflows/w/WORKFLOW.md', asset('w', [ref('nodes', 'a')], '# w'))
  write(root, 'workflows/w/meta-data/flow.json', JSON.stringify({ nodes: [] }))
  write(root, 'agents/x.md', asset('x', [ref('workflows', 'w')], '[[`workflows/w/WORKFLOW.md`]]'))
  // 悬空边
  write(root, 'nodes/dangling.md', asset('dangling', [ref('nodes', 'missing')], '[[`nodes/missing.md`]]'))
  // 知识 domain
  write(root, 'knowledges/backend/k1.md', asset('k1', [ref('nodes', 'a')], 'k1 body'))
  return root
}

const run = (root: string, args: string[], env: Record<string, string>) => {
  const r = spawnSync(process.execPath, [CLI, '--root', root, ...args], {
    cwd: root,
    encoding: 'utf-8',
    env: { ...process.env, NO_COLOR: '1', ...env },
  })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

const setIndexEnabled = (root: string, enabled: boolean): void => {
  write(root, 'setting/index.json', JSON.stringify({ enabled }))
}

const sourceOf = (stderr: string): string => {
  const match = /source: (index|scan)/.exec(stderr)
  return match ? match[1] : '(none)'
}

const sortByKey = <T extends { kind?: string; name?: string; depth?: number; domain?: string }>(rows: T[]): T[] =>
  rows
    .slice()
    .sort((a, b) =>
      String(a.kind ?? a.domain ?? '').localeCompare(String(b.kind ?? b.domain ?? '')) ||
      String(a.name ?? '').localeCompare(String(b.name ?? '')) ||
      (a.depth ?? 0) - (b.depth ?? 0),
    )

describe.skipIf(!CLI_EXISTS)('ocean reference / domain 读索引（子进程）', () => {
  const setup = () => {
    const root = fixture()
    const userData = tmpDir('ocean-cli-index-ud-')
    const dbPath = resolveAssetIndexDbPath(userData, root)
    buildAssetIndex({ root, dbPath })
    setIndexEnabled(root, true)
    return { root, userData, env: { OCEAN_USER_DATA: userData } }
  }

  it('索引可用时四个命令都走 index，且结果与 scan 一致', () => {
    const { root, userData, env } = setup()
    const cases: string[][] = [
      ['reference', 'in', 'skills/base', '--json'],
      ['reference', 'out', 'nodes/a', '--json'],
      ['reference', 'in', 'nodes/missing', '--json'], // 悬空目标反查引用方
      ['reference', 'out', 'nodes/dangling', '--json'], // 悬空出边
      ['reference', 'impact', 'skills/base', '--depth', '3', '--json'],
      ['knowledge', 'domain', 'search', 'back', '--json'],
    ]
    for (const args of cases) {
      const indexed = run(root, args, env)
      expect(indexed.code, `index run ${args.join(' ')}`).toBe(0)
      expect(sourceOf(indexed.stderr), `source ${args.join(' ')}`).toBe('index')

      // 关闭索引 → 回落 scan，结果集合必须一致（顺序可不同）
      setIndexEnabled(root, false)
      const scanned = run(root, args, { ...env, OCEAN_USER_DATA: userData })
      expect(sourceOf(scanned.stderr), `fallback source ${args.join(' ')}`).toBe('scan')
      expect(sortByKey(JSON.parse(scanned.stdout))).toEqual(sortByKey(JSON.parse(indexed.stdout)))
      setIndexEnabled(root, true)
    }
  })

  it('索引影响面/邻居与旧 scan 在含多跳与悬空时集合一致', () => {
    const { root, env } = setup()
    const indexedIn = run(root, ['reference', 'in', 'skills/base', '--json'], env)
    expect(JSON.parse(indexedIn.stdout).map((n: any) => `${n.kind}/${n.name}`)).toEqual(['nodes/a'])
    expect(JSON.parse(indexedIn.stdout)[0].relation).toBe('uses')

    setIndexEnabled(root, false)
    const scanIn = run(root, ['reference', 'in', 'skills/base', '--json'], env)
    expect(sortByKey(JSON.parse(scanIn.stdout))).toEqual(sortByKey(JSON.parse(indexedIn.stdout)))

    setIndexEnabled(root, true)
    const impact = run(root, ['reference', 'impact', 'skills/base', '--depth', '3', '--json'], env)
    expect(JSON.parse(impact.stdout).map((n: any) => `${n.kind}/${n.name}@${n.depth}`)).toEqual([
      'nodes/a@1',
      'knowledges/backend/k1@2',
      'workflows/w@2',
      'agents/x@3',
    ])
  })

  it('索引缺失（未构建）也回落 scan', () => {
    const root = fixture()
    const userData = tmpDir('ocean-cli-index-empty-')
    setIndexEnabled(root, true) // 开启但没有 index.sqlite
    const r = run(root, ['reference', 'in', 'skills/base', '--json'], { OCEAN_USER_DATA: userData })
    expect(r.code).toBe(0)
    expect(sourceOf(r.stderr)).toBe('scan')
    expect(JSON.parse(r.stdout).map((n: any) => `${n.kind}/${n.name}`)).toEqual(['nodes/a'])
  })
})
