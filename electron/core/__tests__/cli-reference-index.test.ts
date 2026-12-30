import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildAssetIndex, resolveAssetIndexDbPath } from '../asset-index'
import { loadSqlite } from '../sqlite-adapter'
import { renderReferenceFrontmatter, type AssetReference } from '../reference'

/**
 * CLI E2E：索引可用时 reference in/out/impact/graph 与 knowledge domain search 走 index，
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

const canonicalOutput = (stdout: string): unknown => {
  const parsed = JSON.parse(stdout)
  if (Array.isArray(parsed)) return sortByKey(parsed)
  return {
    nodes: sortByKey(parsed.nodes),
    edges: parsed.edges
      .slice()
      .sort((a: any, b: any) => `${a.from}\0${a.to}`.localeCompare(`${b.from}\0${b.to}`)),
  }
}

describe.skipIf(!CLI_EXISTS)('ocean reference / domain 读索引（子进程）', () => {
  const setup = () => {
    const root = fixture()
    const userData = tmpDir('ocean-cli-index-ud-')
    const dbPath = resolveAssetIndexDbPath(userData, root)
    buildAssetIndex({ root, dbPath })
    setIndexEnabled(root, true)
    return { root, userData, dbPath, env: { OCEAN_USER_DATA: userData } }
  }

  it('索引可用时查询命令都走 index，且结果与 scan 一致', () => {
    const { root, userData, env } = setup()
    const cases: string[][] = [
      ['reference', 'in', 'skills/base', '--json'],
      ['reference', 'out', 'nodes/a', '--json'],
      ['reference', 'in', 'nodes/missing', '--json'], // 悬空目标反查引用方
      ['reference', 'out', 'nodes/dangling', '--json'], // 悬空出边
      ['reference', 'impact', 'skills/base', '--depth', '3', '--json'],
      ['reference', 'graph', '--format', 'json'],
      ['reference', 'graph', '--center', 'nodes/a', '--depth', '1', '--format', 'json'],
      ['reference', 'graph', '--center', 'nodes/a', '--depth', '2', '--format', 'json'],
      ['reference', 'graph', '--format', 'dot'],
      ['reference', 'graph', '--format', 'mermaid'],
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
      if (args.includes('dot') || args.includes('mermaid')) {
        expect(scanned.stdout).toBe(indexed.stdout)
      } else {
        expect(canonicalOutput(scanned.stdout)).toEqual(canonicalOutput(indexed.stdout))
      }
      setIndexEnabled(root, true)
    }
  })

  it('graph 全图与 depth 1/2 的集合、字段与悬空节点和 scan 全等', () => {
    const { root, env } = setup()
    const cases: string[][] = [
      ['reference', 'graph', '--format', 'json'],
      ['reference', 'graph', '--center', 'nodes/a', '--depth', '1', '--format', 'json'],
      ['reference', 'graph', '--center', 'nodes/a', '--depth', '2', '--format', 'json'],
    ]
    for (const args of cases) {
      const indexed = run(root, args, env)
      expect(sourceOf(indexed.stderr), `index ${args.join(' ')}`).toBe('index')
      setIndexEnabled(root, false)
      const scanned = run(root, args, env)
      expect(sourceOf(scanned.stderr), `scan ${args.join(' ')}`).toBe('scan')
      const indexedGraph = JSON.parse(indexed.stdout)
      const scannedGraph = JSON.parse(scanned.stdout)
      expect(sortByKey(indexedGraph.nodes)).toEqual(sortByKey(scannedGraph.nodes))
      expect(indexedGraph.edges.slice().sort((a: any, b: any) => `${a.from}\0${a.to}`.localeCompare(`${b.from}\0${b.to}`)))
        .toEqual(scannedGraph.edges.slice().sort((a: any, b: any) => `${a.from}\0${a.to}`.localeCompare(`${b.from}\0${b.to}`)))
      expect(indexedGraph.nodes.filter((node: any) => node.missing)).toEqual(
        scannedGraph.nodes.filter((node: any) => node.missing),
      )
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
    for (const args of [
      ['reference', 'in', 'skills/base', '--json'],
      ['reference', 'graph', '--center', 'nodes/a', '--depth', '1', '--format', 'json'],
    ]) {
      const r = run(root, args, { OCEAN_USER_DATA: userData })
      expect(r.code, args.join(' ')).toBe(0)
      expect(sourceOf(r.stderr), args.join(' ')).toBe('scan')
    }
  })

  it('schema 不符时 graph 回落 scan，结果仍与索引路径一致', () => {
    const { root, dbPath, env } = setup()
    const indexed = run(root, ['reference', 'graph', '--center', 'nodes/a', '--depth', '2', '--format', 'json'], env)
    expect(sourceOf(indexed.stderr)).toBe('index')

    const db = new (loadSqlite().DatabaseSync)(dbPath)
    try {
      db.prepare('UPDATE index_meta SET schema_version = 999 WHERE id = 1').run()
    } finally {
      db.close()
    }

    const scanned = run(root, ['reference', 'graph', '--center', 'nodes/a', '--depth', '2', '--format', 'json'], env)
    expect(sourceOf(scanned.stderr)).toBe('scan')
    expect(canonicalOutput(scanned.stdout)).toEqual(canonicalOutput(indexed.stdout))
  })

  it('index.json 关闭时 graph 全图回落 scan，悬空节点保留', () => {
    const { root, env } = setup()
    setIndexEnabled(root, false)
    const scanned = run(root, ['reference', 'graph', '--format', 'json'], env)
    expect(scanned.code).toBe(0)
    expect(sourceOf(scanned.stderr)).toBe('scan')
    const graph = JSON.parse(scanned.stdout)
    expect(graph.nodes).toContainEqual({ kind: 'nodes', name: 'missing', path: 'nodes/missing.md', missing: true })
  })
})
