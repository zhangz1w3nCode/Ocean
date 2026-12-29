import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { buildAssetIndex } from '../asset-index'
import {
  listAssetsByKind,
  listAssetsPage,
  normalizeAssetPageLimit,
  searchAssets,
  searchAssetsPage,
} from '../asset-index-query'
import { listSkillResourceFiles } from '../../source/desktop/skillResources'
import {
  loadAgentFilesFromLocal,
  loadKnowledgeFilesFromLocal,
  loadNodeFilesFromLocal,
  loadResourceFilesFromLocal,
  loadSkillFilesFromLocal,
  loadAllWorkflowFolders,
} from '../../../src/utils/storage'

/**
 * 六类对拍：同一个 fixture，索引查询结果 vs 旧逐文件 loader 结果必须 deep-equal。
 * id 在旧 loader 里本来就是每次加载重新生成的随机值（workflow 除外），
 * 因此对拍前统一归一化为 '<id>'；其余字段一个都不放宽。
 */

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

const readFileResult = (file: string) => {
  if (!fs.existsSync(file)) return { success: true, content: null, mtime: null }
  return {
    success: true,
    content: fs.readFileSync(file, 'utf-8'),
    mtime: fs.statSync(file).mtime.toISOString(),
  }
}

const scanKnowledgeFiles = (dir: string, base = dir, out: string[] = []): string[] => {
  if (!fs.existsSync(dir)) return out
  for (const item of fs.readdirSync(dir)) {
    if (item.startsWith('.')) continue
    const full = path.join(dir, item)
    if (fs.statSync(full).isDirectory()) scanKnowledgeFiles(full, base, out)
    else if (item.endsWith('.md')) out.push(path.relative(base, full))
  }
  return out
}

const makeProject = (): string => {
  const root = tmpDir('ocean-index-parity-')
  const ocean = path.join(root, '.ocean')
  write(path.join(ocean, 'asset-root.json'), JSON.stringify({ assetRoot: 'claude' }))

  write(
    path.join(ocean, 'agents', 'alpha-agent.md'),
    '---\nname: alpha-agent\ndescription: 智能体描述 alpha\nclaude:\n  model: claude-sonnet\n  color: red\npi:\n  model: pi-model\n---\n智能体正文 alpha\n',
  )
  write(
    path.join(ocean, 'nodes', 'alpha-node.md'),
    '---\nid: node-fixed\nname: alpha-node\ntype: business\ndescription: 节点描述 alpha\n---\n节点正文 alpha\n',
  )
  write(
    path.join(ocean, 'resources', 'alpha-res.md'),
    '---\nid: res-fixed\ntype: rule\ndescription: 资源描述 alpha\n---\n资源正文 alpha\n',
  )
  write(
    path.join(ocean, 'skills', 'alpha-skill', 'SKILL.md'),
    '---\nname: alpha-skill\ndescription: 技能描述 alpha\n---\n技能正文 alpha\n',
  )
  write(path.join(ocean, 'skills', 'alpha-skill', 'scripts', 'b.sh'), 'echo b\n')
  write(path.join(ocean, 'skills', 'alpha-skill', 'scripts', 'a.sh'), 'echo a\n')
  write(path.join(ocean, 'skills', 'alpha-skill', 'references', 'ref.md'), '# ref\n')
  write(path.join(ocean, 'skills', 'alpha-skill', 'examples', 'demo.txt'), 'demo\n')
  write(
    path.join(ocean, 'knowledges', 'backend', 'alpha-knowledge.md'),
    '---\nname: alpha-knowledge\nsummary: 知识摘要 alpha\ntags: [知识标签, backend]\n---\n知识正文 alpha\n',
  )
  write(
    path.join(ocean, 'workflows', 'alpha-flow', 'WORKFLOW.md'),
    '---\nid: wf-fixed\nname: alpha-flow\ndescription: 工作流描述 alpha\n---\n流程正文 alpha\n',
  )
  write(
    path.join(ocean, 'workflows', 'alpha-flow', 'meta-data', 'flow.json'),
    JSON.stringify({
      nodes: [
        { id: 'start', type: 'start', data: { label: '开始' } },
        {
          id: 'work',
          type: 'business',
          data: { label: '业务', nodeRefPath: 'nodes/alpha-node.md', nodeDefName: 'alpha-node', content: '旧内容' },
        },
        { id: 'local', type: 'business', data: { label: '本地', nodeRefPath: 'nodes/local.md', isLocal: true, content: '本地' } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'work' }],
    }),
  )
  return root
}

const makeApi = (root: string) => {
  const ocean = path.join(root, '.ocean')
  return {
    loadAssetRoot: async () => ({ success: true, assetRoot: 'claude' }),
    loadAllAgentFiles: async () => ({
      success: true,
      files: fs.readdirSync(path.join(ocean, 'agents')).filter((f) => f.endsWith('.md')),
    }),
    loadAgentFile: async (name: string) => readFileResult(path.join(ocean, 'agents', `${name}.md`)),
    loadAllNodeFiles: async () => ({
      success: true,
      files: fs.readdirSync(path.join(ocean, 'nodes')).filter((f) => f.endsWith('.md')),
    }),
    loadNodeFile: async (name: string) => readFileResult(path.join(ocean, 'nodes', `${name}.md`)),
    loadAllResourceFiles: async () => ({
      success: true,
      files: fs.readdirSync(path.join(ocean, 'resources')).filter((f) => f.endsWith('.md')),
    }),
    loadResourceFile: async (name: string) => readFileResult(path.join(ocean, 'resources', `${name}.md`)),
    loadAllSkillDirectories: async () => ({
      success: true,
      directories: fs
        .readdirSync(path.join(ocean, 'skills'))
        .filter((name) => fs.statSync(path.join(ocean, 'skills', name)).isDirectory()),
    }),
    loadSkillFile: async (name: string) => readFileResult(path.join(ocean, 'skills', name, 'SKILL.md')),
    listSkillResources: async (skillName: string, resourceType: string) => {
      const listing = listSkillResourceFiles(path.join(ocean, 'skills', skillName), resourceType)
      return { success: true, ...listing }
    },
    loadAllKnowledgeFiles: async () => ({
      success: true,
      files: scanKnowledgeFiles(path.join(ocean, 'knowledges')),
    }),
    loadKnowledgeFile: async (name: string) =>
      readFileResult(path.join(ocean, 'knowledges', `${name}.md`)),
    loadAllWorkflowFolders: async () => ({
      success: true,
      folders: fs
        .readdirSync(path.join(ocean, 'workflows'))
        .filter((name) => fs.statSync(path.join(ocean, 'workflows', name)).isDirectory()),
    }),
    loadWorkflowMd: async (name: string) =>
      readFileResult(path.join(ocean, 'workflows', name, 'WORKFLOW.md')),
    loadWorkflowFlowJson: async (name: string) =>
      readFileResult(path.join(ocean, 'workflows', name, 'meta-data', 'flow.json')),
  }
}

const normalize = (items: any[]): any[] =>
  items
    .map((item) => ({ ...item, id: '<id>' }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))

beforeEach(() => {
  // 每个用例自己设置 window
})

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window
  for (const dir of dirs.splice(0)) {
    try {
      fs.chmodSync(dir, 0o755)
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('六类列表：索引查询与旧 loader 逐字段 deep-equal', () => {
  const cases: Array<{ kind: any; loader: () => Promise<any[]> }> = [
    { kind: 'agents', loader: () => loadAgentFilesFromLocal() },
    { kind: 'nodes', loader: () => loadNodeFilesFromLocal() },
    { kind: 'resources', loader: () => loadResourceFilesFromLocal() },
    { kind: 'skills', loader: () => loadSkillFilesFromLocal() },
    { kind: 'knowledges', loader: () => loadKnowledgeFilesFromLocal() },
    { kind: 'workflows', loader: () => loadAllWorkflowFolders() },
  ]

  for (const testCase of cases) {
    it(`${testCase.kind} deep-equal（仅归一化随机 id）`, async () => {
      const root = makeProject()
      const dbPath = path.join(tmpDir('ocean-index-parity-db-'), 'index.sqlite')
      buildAssetIndex({ root, dbPath })

      ;(globalThis as unknown as { window: unknown }).window = { electronAPI: makeApi(root) }
      const oldItems = await testCase.loader()
      const newItems = listAssetsByKind(dbPath, testCase.kind, { agentSide: 'claude' })

      expect(newItems.length).toBe(1)
      expect(normalize(newItems)).toEqual(normalize(oldItems))
      expect(Object.keys(newItems[0]).sort()).toEqual(Object.keys(oldItems[0]).sort())
    })
  }

  it('workflow 的 business 节点正文与旧 loader 一样来自 nodes/<name>.md', async () => {
    const root = makeProject()
    const dbPath = path.join(tmpDir('ocean-index-parity-db-'), 'index.sqlite')
    buildAssetIndex({ root, dbPath })
    const workflows = listAssetsByKind(dbPath, 'workflows', { agentSide: 'claude' })
    const work = workflows[0].nodes.find((node: any) => node.id === 'work')
    const local = workflows[0].nodes.find((node: any) => node.id === 'local')
    expect(work.data.content).toContain('节点正文 alpha')
    expect(local.data.content).toBe('本地')
  })
})

describe('六类搜索：trigram / LIKE 回退 / 旧页面语义', () => {
  it('≥3 字符走 trigram；1–2 字符走 LIKE 回退', () => {
    const root = makeProject()
    const dbPath = path.join(tmpDir('ocean-index-search-db-'), 'index.sqlite')
    buildAssetIndex({ root, dbPath })
    expect(searchAssets(dbPath, 'nodes', '节点正文').map((n: any) => n.name)).toEqual(['alpha-node'])
    expect(searchAssets(dbPath, 'nodes', '正文').map((n: any) => n.name)).toEqual(['alpha-node'])
    expect(searchAssets(dbPath, 'nodes', '节点描述').map((n: any) => n.name)).toEqual(['alpha-node'])
    expect(searchAssets(dbPath, 'nodes', '不存在')).toEqual([])
  })

  it('workflows 只匹配 name/description，不匹配正文', () => {
    const root = makeProject()
    const dbPath = path.join(tmpDir('ocean-index-search-db-'), 'index.sqlite')
    buildAssetIndex({ root, dbPath })
    expect(searchAssets(dbPath, 'workflows', '流程正文')).toEqual([])
    expect(searchAssets(dbPath, 'workflows', '正文')).toEqual([])
    expect(searchAssets(dbPath, 'workflows', '工作流描述').map((w: any) => w.name)).toEqual(['alpha-flow'])
  })

  it('knowledges 命中 summary/category/tags（与 filterKnowledgeFiles 同语义）', () => {
    const root = makeProject()
    const dbPath = path.join(tmpDir('ocean-index-search-db-'), 'index.sqlite')
    buildAssetIndex({ root, dbPath })
    expect(searchAssets(dbPath, 'knowledges', '知识摘要').map((k: any) => k.name)).toEqual(['alpha-knowledge'])
    expect(searchAssets(dbPath, 'knowledges', '知识标签').map((k: any) => k.name)).toEqual(['alpha-knowledge'])
    expect(searchAssets(dbPath, 'knowledges', 'backend').map((k: any) => k.name)).toEqual(['alpha-knowledge'])
  })

  it('agents / skills / resources 命中 description 与正文', () => {
    const root = makeProject()
    const dbPath = path.join(tmpDir('ocean-index-search-db-'), 'index.sqlite')
    buildAssetIndex({ root, dbPath })
    expect(searchAssets(dbPath, 'agents', '智能体描述').map((a: any) => a.name)).toEqual(['alpha-agent'])
    expect(searchAssets(dbPath, 'skills', '技能描述').map((s: any) => s.name)).toEqual(['alpha-skill'])
    expect(searchAssets(dbPath, 'resources', '资源正文').map((r: any) => r.name)).toEqual(['alpha-res'])
  })
})

/**
 * 分页（keyset）：新分页路径的首页前 N 条必须与旧全量查询 `listAssetsByKind`
 * 的前 N 条在顺序与字段上完全一致；逐页拉完后整个列表也必须与旧全量逐字段一致。
 */
const stripIds = (items: any[]): any[] => items.map((item) => ({ ...item, id: '<id>' }))

const makeMultiProject = (perKind: number): string => {
  const root = tmpDir('ocean-index-paging-')
  const ocean = path.join(root, '.ocean')
  write(path.join(ocean, 'asset-root.json'), JSON.stringify({ assetRoot: 'claude' }))
  for (let i = 1; i <= perKind; i++) {
    const n = String(i).padStart(4, '0')
    write(
      path.join(ocean, 'agents', `agent-${n}.md`),
      `---\nname: agent-${n}\ndescription: 智能体 ${n}\n---\n智能体正文 ${n}\n`,
    )
    write(
      path.join(ocean, 'nodes', `node-${n}.md`),
      `---\nid: node-${n}\nname: node-${n}\ntype: business\ndescription: 节点 ${n}\n---\n节点正文 ${n}\n`,
    )
    write(
      path.join(ocean, 'resources', `resource-${n}.md`),
      `---\nid: res-${n}\ntype: rule\ndescription: 资源 ${n}\n---\n资源正文 ${n}\n`,
    )
    write(
      path.join(ocean, 'skills', `skill-${n}`, 'SKILL.md'),
      `---\nname: skill-${n}\ndescription: 技能 ${n}\n---\n技能正文 ${n}\n`,
    )
    write(
      path.join(ocean, 'knowledges', `cat-${i % 3}`, `knowledge-${n}.md`),
      `---\nname: knowledge-${n}\nsummary: 知识 ${n}\ntags: [t${i % 3}]\n---\n知识正文 ${n}\n`,
    )
    write(
      path.join(ocean, 'workflows', `wf-${n}`, 'WORKFLOW.md'),
      `---\nid: wf-${n}\nname: wf-${n}\ndescription: 工作流 ${n}\n---\n流程正文 ${n}\n`,
    )
    write(
      path.join(ocean, 'workflows', `wf-${n}`, 'meta-data', 'flow.json'),
      JSON.stringify({ nodes: [{ id: 'start', type: 'start', data: {} }], edges: [] }),
    )
  }
  return root
}

describe('分页（keyset）：首页一致性与逐页重建', () => {
  const kinds = ['agents', 'nodes', 'resources', 'skills', 'knowledges', 'workflows'] as const

  it('limit 归一化：默认 60、最小 1、最大 200', () => {
    expect(normalizeAssetPageLimit(undefined)).toBe(60)
    expect(normalizeAssetPageLimit(0)).toBe(1)
    expect(normalizeAssetPageLimit(999)).toBe(200)
  })

  for (const kind of kinds) {
    it(`${kind}：首页 60 条与旧全量前 60 条顺序+字段一致，逐页重建=旧全量`, () => {
      const root = makeMultiProject(65)
      const dbPath = path.join(tmpDir('ocean-index-paging-db-'), 'index.sqlite')
      buildAssetIndex({ root, dbPath })

      const full = listAssetsByKind(dbPath, kind, { agentSide: 'claude' })
      expect(full.length).toBe(65)

      const first = listAssetsPage(dbPath, kind, { agentSide: 'claude', limit: 60 })
      expect(first.total).toBe(65)
      expect(stripIds(first.items)).toEqual(stripIds(full.slice(0, 60)))
      expect(Object.keys(first.items[0]).sort()).toEqual(Object.keys(full[0]).sort())
      expect(first.nextCursor).not.toBeNull()

      const collected: any[] = []
      let cursor: string | null = null
      let guard = 0
      do {
        const page = listAssetsPage(dbPath, kind, { agentSide: 'claude', cursor, limit: 60 })
        expect(page.total).toBe(65)
        collected.push(...page.items)
        cursor = page.nextCursor
        guard += 1
      } while (cursor && guard < 50)
      expect(cursor).toBeNull()
      expect(collected.length).toBe(65)
      expect(stripIds(collected)).toEqual(stripIds(full))
      expect(new Set(collected.map((item) => item.name)).size).toBe(65)
    })
  }

  it('非法 cursor 抛错，不会静默从头开始', () => {
    const root = makeMultiProject(3)
    const dbPath = path.join(tmpDir('ocean-index-paging-db-'), 'index.sqlite')
    buildAssetIndex({ root, dbPath })
    expect(() => listAssetsPage(dbPath, 'agents', { cursor: 'not-a-valid-cursor' })).toThrow()
  })

  it('搜索分页：total=命中数，逐页拼接=全量搜索结果', () => {
    const root = makeMultiProject(65)
    const dbPath = path.join(tmpDir('ocean-index-search-page-db-'), 'index.sqlite')
    buildAssetIndex({ root, dbPath })

    const full = searchAssets(dbPath, 'agents', '正文')
    expect(full.length).toBe(65)

    const collected: any[] = []
    let cursor: string | null = null
    let guard = 0
    do {
      const page = searchAssetsPage(dbPath, 'agents', '正文', { cursor, limit: 60 })
      expect(page.total).toBe(65)
      collected.push(...page.items)
      cursor = page.nextCursor
      guard += 1
    } while (cursor && guard < 50)
    expect(collected.length).toBe(65)
    expect(stripIds(collected)).toEqual(stripIds(full))
  })

  it('首页前 60 条与旧 loader 的同名对象逐字段 deep-equal（仅归一化随机 id）', async () => {
    const root = makeMultiProject(65)
    const dbPath = path.join(tmpDir('ocean-index-paging-parity-db-'), 'index.sqlite')
    buildAssetIndex({ root, dbPath })
    ;(globalThis as unknown as { window: unknown }).window = { electronAPI: makeApi(root) }
    const loaders: Record<string, () => Promise<any[]>> = {
      agents: () => loadAgentFilesFromLocal(),
      nodes: () => loadNodeFilesFromLocal(),
      resources: () => loadResourceFilesFromLocal(),
      skills: () => loadSkillFilesFromLocal(),
      knowledges: () => loadKnowledgeFilesFromLocal(),
      workflows: () => loadAllWorkflowFolders(),
    }
    for (const kind of kinds) {
      const oldItems = await loaders[kind]()
      const oldByName = new Map(oldItems.map((item) => [item.name, item]))
      const page = listAssetsPage(dbPath, kind, { agentSide: 'claude', limit: 60 })
      expect(page.items.length).toBe(60)
      for (const item of page.items) {
        const old = oldByName.get(item.name)
        expect(old, `${kind} ${item.name} 在旧 loader 中不存在`).toBeDefined()
        expect({ ...item, id: '<id>' }).toEqual({ ...old, id: '<id>' })
      }
    }
  })
})
