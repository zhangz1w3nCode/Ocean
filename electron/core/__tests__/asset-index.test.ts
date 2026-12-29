import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import {
  ASSET_INDEX_SCHEMA_VERSION,
  buildAssetIndex,
  extractAssetSummary,
  mergeAssetIndexSetting,
  parseAssetIndexSetting,
  readAssetIndexFileState,
  readAssetIndexQueryMeta,
  resolveAssetIndexDbPath,
  resolveAssetIndexDir,
} from '../asset-index'

// node:sqlite 不能在 vitest 里静态 import（Vite 5 会把 node: 前缀剥掉再当包解析），
// 用 createRequire 在运行时取，和 core 里的加载方式一致。
const { DatabaseSync } = createRequire(`${process.cwd()}/package.json`)('node:sqlite') as {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): { get(...p: any[]): any; all(...p: any[]): any[] }
    close(): void
  }
}

const dirs: string[] = []

const tmpDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf-8')
}

/** 一个带跨类型引用 + flow.json 的最小项目。 */
const makeProject = (): string => {
  const root = tmpDir('ocean-index-project-')
  write(
    path.join(root, '.ocean', 'nodes', 'alpha.md'),
    ['---', 'name: alpha', 'summary: 节点甲，负责编排入口', 'reference:', '  - type: nodes', '    name: beta', '    relation: 依赖', '---', '', '# alpha', '正文里的关键词是 探测器'.padEnd(0), '正文包含人工智能与索引子串搜索。'].join('\n'),
  )
  write(path.join(root, '.ocean', 'nodes', 'beta.md'), '---\nname: beta\n---\n\n# beta\n第二种节点。\n')
  write(path.join(root, '.ocean', 'resources', 'res.md'), '---\nname: res\n---\n\n# res\n资源正文。\n')
  write(path.join(root, '.ocean', 'skills', 'sk', 'SKILL.md'), '---\nname: sk\ndescription: 技能说明\n---\n\n# sk\n技能正文。\n')
  write(
    path.join(root, '.ocean', 'workflows', 'wf', 'WORKFLOW.md'),
    '---\nname: wf\n---\n\n# wf\n流程正文。\n',
  )
  write(
    path.join(root, '.ocean', 'workflows', 'wf', 'meta-data', 'flow.json'),
    JSON.stringify({ nodes: [{ id: 'n1', data: { label: '识别目标' } }] }),
  )
  return root
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      fs.chmodSync(dir, 0o755)
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('asset index settings', () => {
  it('缺少或畸形 assetIndex 一律按关闭处理', () => {
    expect(parseAssetIndexSetting({})).toEqual({ enabled: false })
    expect(parseAssetIndexSetting(null)).toEqual({ enabled: false })
    expect(parseAssetIndexSetting({ assetIndex: 'yes' })).toEqual({ enabled: false })
    expect(parseAssetIndexSetting({ assetIndex: { enabled: 'true' } })).toEqual({ enabled: false })
    expect(parseAssetIndexSetting({ assetIndex: { enabled: true } })).toEqual({ enabled: true })
  })

  it('merge 只覆盖 assetIndex.enabled，其它字段原样保留', () => {
    const before = {
      language: 'en-US',
      webServerEnabled: true,
      reference: { graphDepth: 3, index: { lastRunAt: '2026-12-29T00:00:00.000Z' } },
      assetIndex: { enabled: false, futureFlag: 'keep-me' },
      unknownKey: { nested: [1, 2, 3] },
    }
    const merged = mergeAssetIndexSetting(before, { enabled: true })
    expect(merged.language).toBe('en-US')
    expect(merged.webServerEnabled).toBe(true)
    expect(merged.reference).toEqual(before.reference)
    expect(merged.unknownKey).toEqual(before.unknownKey)
    expect(merged.assetIndex).toEqual({ enabled: true, futureFlag: 'keep-me' })
    expect(before.assetIndex.enabled).toBe(false)
  })

  it('索引路径是 userData/cache/asset-index/<sha256(realpath)>/index.sqlite', () => {
    const userData = tmpDir('ocean-index-userdata-')
    const root = makeProject()
    const dir = resolveAssetIndexDir(userData, root)
    const real = fs.realpathSync(root)
    expect(path.dirname(dir)).toBe(path.join(userData, 'cache', 'asset-index'))
    expect(path.basename(dir)).toMatch(/^[0-9a-f]{64}$/)
    expect(resolveAssetIndexDbPath(userData, root)).toBe(path.join(dir, 'index.sqlite'))
    // 同一项目稳定；不同项目不同
    expect(resolveAssetIndexDir(userData, root)).toBe(dir)
    expect(resolveAssetIndexDir(userData, `${root}-other`)).not.toBe(dir)
    expect(dir.includes(real) || dir.includes(path.dirname(real))).toBe(false)
  })
})

describe('extractAssetSummary', () => {
  it('优先 summary，其次 description，最后退回首行正文', () => {
    expect(extractAssetSummary('---\nsummary: 摘要\n---\n正文')).toBe('摘要')
    expect(extractAssetSummary('---\ndescription: 描述\n---\n正文')).toBe('描述')
    expect(extractAssetSummary('---\nname: x\n---\n\n# 标题\n\n第一行正文')).toBe('第一行正文')
    expect(extractAssetSummary('没有 frontmatter 的正文')).toBe('没有 frontmatter 的正文')
    expect(extractAssetSummary('---\nsummary: [bad yaml\n---\n兜底正文')).toBe('兜底正文')
  })

  it('长度按字符截断，不把中文截半', () => {
    const long = '索'.repeat(30)
    const out = extractAssetSummary(`---\nsummary: ${long}\n---\n`, 10)
    expect(Array.from(out)).toHaveLength(11)
    expect(out.endsWith('…')).toBe(true)
  })
})

describe('buildAssetIndex', () => {
  it('建出三张表，按 scanAssets 枚举规则写入资产、FTS 与引用边', () => {
    const userData = tmpDir('ocean-index-userdata-')
    const root = makeProject()
    const dbPath = resolveAssetIndexDbPath(userData, root)
    const progress: number[] = []
    const source = {
      commit: 'abcdef0123456789abcdef0123456789abcdef01',
      branch: 'ocean-assets',
      fetchedAt: '2026-12-29T02:00:00.000Z',
      mode: 'remote-ref' as const,
    }
    const result = buildAssetIndex({ root, dbPath, source, onProgress: (p) => progress.push(p.processed) })

    // nodes 2 + resources 1 + skills 1 + workflows 1
    expect(result.assetCount).toBe(5)
    expect(result.edgeCount).toBe(1)
    expect(result.dbSizeBytes).toBeGreaterThan(0)
    expect(progress[0]).toBe(0)
    expect(progress[progress.length - 1]).toBe(5)
    expect(fs.existsSync(dbPath)).toBe(true)
    expect(fs.readdirSync(path.dirname(dbPath)).filter((f) => f.includes('.tmp-'))).toHaveLength(0)

    const state = readAssetIndexFileState(dbPath)
    expect(state).not.toBeNull()
    expect(state!.assetCount).toBe(5)
    expect(state!.edgeCount).toBe(1)
    expect(state!.schemaVersion).toBe(ASSET_INDEX_SCHEMA_VERSION)
    expect(state).toMatchObject({
      sourceCommit: source.commit,
      sourceBranch: source.branch,
      sourceFetchedAt: source.fetchedAt,
      sourceMode: source.mode,
    })
    expect(readAssetIndexQueryMeta(dbPath)).toEqual({
      schemaVersion: ASSET_INDEX_SCHEMA_VERSION,
      docCount: 5,
      sourceCommit: source.commit,
    })

    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name")
        .all()
        .map((row: any) => row.name)
      expect(tables).toContain('assets')
      expect(tables).toContain('asset_fts')
      expect(tables).toContain('asset_edges')
      expect(tables).toContain('index_meta')

      const meta = db.prepare('SELECT schema_version, doc_count, source_commit, source_branch, source_fetched_at, source_mode FROM index_meta WHERE id = 1').get() as any
      expect(meta).toEqual({
        schema_version: ASSET_INDEX_SCHEMA_VERSION,
        doc_count: 5,
        source_commit: source.commit,
        source_branch: source.branch,
        source_fetched_at: source.fetchedAt,
        source_mode: source.mode,
      })

      const row = db
        .prepare('SELECT id, kind, path, name, summary, body, meta, mtime_iso FROM assets WHERE name = ?')
        .get('alpha') as any
      expect(row.kind).toBe('nodes')
      expect(row.path).toBe('nodes/alpha.md')
      expect(row.summary).toBe('节点甲，负责编排入口')
      // schema v2：正文与解析后的 metadata 落库，查询侧不再读文件
      expect(row.body).toContain('正文包含人工智能与索引子串搜索')
      // 节点沿用旧 loader 的逐行 frontmatter 解析：reference 块里的 name: beta 会覆盖顶层 name（存量行为）
      expect(JSON.parse(row.meta).metadata).toHaveProperty('reference')
      expect(row.mtime_iso).toMatch(/^\d{4}-\d{2}-\d{2}T/)

      // trigram MATCH 命中中文正文（3 字以上）
      const hit = db
        .prepare("SELECT rowid FROM asset_fts WHERE asset_fts MATCH ?")
        .all('"人工智能"') as any[]
      expect(hit.length).toBe(1)
      expect(Number(hit[0].rowid)).toBe(Number(row.id))

      // workflow 的 flow.json 文本也进了索引
      const flowHit = db
        .prepare('SELECT rowid FROM asset_fts WHERE asset_fts MATCH ?')
        .all('"识别目标"') as any[]
      expect(flowHit.length).toBe(1)

      const edges = db.prepare('SELECT from_id, to_id, relation FROM asset_edges').all() as any[]
      expect(edges).toEqual([{ from_id: 'nodes/alpha', to_id: 'nodes/beta', relation: '依赖' }])
    } finally {
      db.close()
    }
  })

  it('重建走临时库 + rename：失败时旧库原样保留', () => {
    const userData = tmpDir('ocean-index-userdata-')
    const root = makeProject()
    const dbPath = resolveAssetIndexDbPath(userData, root)
    buildAssetIndex({ root, dbPath })
    const before = fs.readFileSync(dbPath)
    const beforeState = readAssetIndexFileState(dbPath)

    // 目录设为只读：临时库无法创建 → 构建失败
    fs.chmodSync(path.dirname(dbPath), 0o555)
    let failed = false
    try {
      buildAssetIndex({ root, dbPath })
    } catch {
      failed = true
    } finally {
      fs.chmodSync(path.dirname(dbPath), 0o755)
    }
    expect(failed).toBe(true)
    expect(fs.readFileSync(dbPath)).toEqual(before)
    expect(readAssetIndexFileState(dbPath)!.assetCount).toBe(beforeState!.assetCount)
    expect(fs.readdirSync(path.dirname(dbPath)).filter((f) => f.includes('.tmp-'))).toHaveLength(0)
  })

  it('索引缺失时 readAssetIndexFileState 返回 null', () => {
    const userData = tmpDir('ocean-index-userdata-')
    const root = makeProject()
    expect(readAssetIndexFileState(resolveAssetIndexDbPath(userData, root))).toBeNull()
  })

  it('旧 schema 没有新元信息列时，查询路径仍能识别 schema 不符', () => {
    const userData = tmpDir('ocean-index-userdata-')
    const root = makeProject()
    const dbPath = resolveAssetIndexDbPath(userData, root)
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    const db = new DatabaseSync(dbPath) as any
    try {
      db.exec('PRAGMA user_version = 3')
      db.exec("CREATE TABLE index_meta (id INTEGER PRIMARY KEY, source_commit TEXT, source_branch TEXT, source_fetched_at TEXT, source_mode TEXT NOT NULL)")
      db.exec("INSERT INTO index_meta (id, source_commit, source_mode) VALUES (1, NULL, 'worktree')")
    } finally {
      db.close()
    }
    expect(readAssetIndexQueryMeta(dbPath)).toEqual({ schemaVersion: 3, docCount: 0, sourceCommit: null })
  })
})
