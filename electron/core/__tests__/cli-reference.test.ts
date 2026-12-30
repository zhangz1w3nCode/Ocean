import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import { readDeclaredReferences, renderReferenceFrontmatter, type AssetReference } from '../reference'
import { initReviewGit } from '../review-git'

/**
 * CLI 层回归：ocean reference（in/out/impact/graph/doctor）与 create/update 的 --reference。
 * ocean.ts 末尾直接调用 main()，无法在 vitest 内 import，故用 build:electron 的产物以子进程验证。
 * 产物不存在时整组跳过（与 cli-update-flags.test.ts 同一模式）。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(REPO_ROOT, 'electron', 'dist', 'bin', 'ocean.js')
const CLI_EXISTS = fs.existsSync(CLI)

const projects: string[] = []

const run = (root: string, args: string[], stdin?: string) => {
  const r = spawnSync(process.execPath, [CLI, '--root', root, ...args], {
    cwd: root,
    encoding: 'utf-8',
    input: stdin ?? '',
    env: { ...process.env, NO_COLOR: '1' },
  })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

const project = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-cli-reference-'))
  projects.push(root)
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  fs.writeFileSync(path.join(root, '.ocean', 'asset-root.json'), JSON.stringify({ assetRoot: 'codex' }))
  return root
}

const write = (root: string, rel: string, content: string): void => {
  const abs = path.join(root, '.ocean', ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

const ref = (type: AssetReference['type'], name: string, relation?: string): AssetReference =>
  ({ type, name, ...(relation ? { relation } : {}) })

const asset = (name: string, refs: AssetReference[], body: string): string =>
  renderReferenceFrontmatter(`---\nname: ${name}\n---\n\n${body}\n`, refs)

const key = (r: AssetReference | { type?: string; kind?: string; name: string }): string =>
  `${(r as any).type ?? (r as any).kind}/${r.name}`

const fixture = (): string => {
  const root = project()
  write(root, 'skills/base/SKILL.md', asset('base', [], 'base body'))
  write(root, 'nodes/a.md', asset('a', [ref('skills', 'base', 'uses')], '[[`skills/base/SKILL.md`|uses]]'))
  write(root, 'workflows/w/WORKFLOW.md', asset('w', [ref('nodes', 'a')], '# w'))
  write(root, 'workflows/w/meta-data/flow.json', JSON.stringify({ nodes: [{ type: 'business', data: { nodeRefPath: 'nodes/a.md' } }] }))
  write(root, 'agents/x.md', asset('x', [ref('workflows', 'w')], '[[`workflows/w/WORKFLOW.md`]]'))
  return root
}

afterEach(() => {
  for (const root of projects.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!CLI_EXISTS)('ocean reference 查询命令（子进程）', () => {
  it('in 返回入向（反向边），out 返回出向（正向边）；--json 为节点数组', () => {
    const root = fixture()
    const inbound = run(root, ['reference', 'in', 'skills/base', '--json'])
    expect(inbound.code).toBe(0)
    const inNodes = JSON.parse(inbound.stdout)
    expect(inNodes.map(key)).toEqual(['nodes/a'])
    expect(inNodes[0].relation).toBe('uses')

    const outbound = run(root, ['reference', 'out', 'nodes/a', '--json'])
    expect(outbound.code).toBe(0)
    expect(JSON.parse(outbound.stdout).map(key)).toEqual(['skills/base'])
  })

  it('impact --depth 2 给出传递闭包；非法深度回落配置/默认并提示', () => {
    const root = fixture()
    const impact = run(root, ['reference', 'impact', 'skills/base', '--depth', '2', '--json'])
    expect(impact.code).toBe(0)
    expect(JSON.parse(impact.stdout).map((node: any) => `${node.kind}/${node.name}@${node.depth}`)).toEqual([
      'nodes/a@1',
      'workflows/w@2',
    ])

    const bad = run(root, ['reference', 'impact', 'skills/base', '--depth', 'abc', '--json'])
    expect(bad.code).toBe(0)
    expect(bad.stderr).toContain('回落')
    expect(JSON.parse(bad.stdout).map((node: any) => node.depth)).toEqual([1])
  })

  it('impact 未给 --depth 时读 reference.graphDepth', () => {
    const root = fixture()
    write(root, 'setting/general.json', JSON.stringify({ reference: { graphDepth: 2 } }))
    const r = run(root, ['reference', 'impact', 'skills/base', '--json'])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout).map((node: any) => `${node.kind}/${node.name}@${node.depth}`)).toEqual([
      'nodes/a@1',
      'workflows/w@2',
    ])
  })

  it('未知资产给出非 0 退出码', () => {
    const root = fixture()
    const r = run(root, ['reference', 'in', 'nodes/does-not-exist'])
    expect(r.code).not.toBe(0)
    expect(r.stderr).toContain('未找到资产')
  })
})

describe.skipIf(!CLI_EXISTS)('ocean reference graph 三种格式（子进程）', () => {
  it('json 就是 core 的 {nodes,edges}', () => {
    const root = fixture()
    const r = run(root, ['reference', 'graph', '--format', 'json'])
    expect(r.code).toBe(0)
    const graph = JSON.parse(r.stdout)
    expect(Object.keys(graph).sort()).toEqual(['edges', 'nodes'])
    expect(graph.edges).toContainEqual({ from: 'nodes/a', to: 'skills/base', relation: 'uses' })
  })

  it('dot / mermaid 只做格式转换', () => {
    const root = fixture()
    const dot = run(root, ['reference', 'graph', '--format', 'dot'])
    expect(dot.code).toBe(0)
    expect(dot.stdout).toContain('digraph reference')
    expect(dot.stdout).toContain('"nodes/a" -> "skills/base" [label="uses"]')

    const mermaid = run(root, ['reference', 'graph', '--format', 'mermaid'])
    expect(mermaid.code).toBe(0)
    expect(mermaid.stdout).toContain('graph LR')
    expect(mermaid.stdout).toContain('-->|"uses"|')
  })

  it('非法 --format 退出码 2', () => {
    const root = fixture()
    const r = run(root, ['reference', 'graph', '--format', 'svg'])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('--format')
  })
})

describe.skipIf(!CLI_EXISTS)('ocean reference graph --center（子进程）', () => {
  const nodeKeys = (graph: any): string[] => graph.nodes.map((node: any) => `${node.kind}/${node.name}`)

  it('--center + --depth 2 输出两层子图', () => {
    const root = fixture()
    const r = run(root, ['reference', 'graph', '--center', 'nodes/a', '--depth', '2', '--format', 'json'])
    expect(r.code).toBe(0)
    const graph = JSON.parse(r.stdout)
    expect(nodeKeys(graph)).toEqual(['agents/x', 'nodes/a', 'skills/base', 'workflows/w'])
    expect(graph.edges).toContainEqual({ from: 'agents/x', to: 'workflows/w' })
  })

  it('--center 不给 --depth 时读配置默认 1', () => {
    const root = fixture()
    const r = run(root, ['reference', 'graph', '--center', 'nodes/a', '--format', 'json'])
    expect(r.code).toBe(0)
    expect(nodeKeys(JSON.parse(r.stdout))).toEqual(['nodes/a', 'skills/base', 'workflows/w'])
  })

  it('--center 默认深度读 reference.graphDepth', () => {
    const root = fixture()
    write(root, 'setting/general.json', JSON.stringify({ reference: { graphDepth: 2 } }))
    const r = run(root, ['reference', 'graph', '--center', 'nodes/a', '--format', 'json'])
    expect(r.code).toBe(0)
    expect(nodeKeys(JSON.parse(r.stdout))).toEqual(['agents/x', 'nodes/a', 'skills/base', 'workflows/w'])
  })

  it('不给 --center 却传 --depth 是用法错误 exit 2', () => {
    const root = fixture()
    const r = run(root, ['reference', 'graph', '--depth', '2'])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('--center')
  })
})

describe.skipIf(!CLI_EXISTS)('ocean reference doctor 退出码（子进程）', () => {
  it('未知裸名进入 unresolved 清单（warning，不阻断 exit 0）', () => {
    const root = project()
    write(root, 'nodes/odd.md', asset('odd', [], '[[unknownbare]]'))
    const r = run(root, ['reference', 'doctor', '--json'])
    expect(r.code).toBe(0)
    const report = JSON.parse(r.stdout)
    expect(report.unresolved).toContainEqual({
      from: { kind: 'nodes', name: 'odd', path: 'nodes/odd.md' },
      raw: 'unknownbare',
      reason: 'unknown-bare-name',
    })
    expect(report.ok).toBe(true)
  })


  it('干净项目 exit 0', () => {
    const root = fixture()
    const r = run(root, ['reference', 'doctor', '--json'])
    expect(r.code).toBe(0)
    const report = JSON.parse(r.stdout)
    expect(report.ok).toBe(true)
    expect(report.exitCode).toBe(0)
  })

  it('只有悬空目标也 exit 1（失效引用必须拦住 CI）', () => {
    const root = project()
    write(root, 'nodes/src.md', asset('src', [ref('nodes', 'missing')], '[[`nodes/missing.md`]]'))
    const r = run(root, ['reference', 'doctor', '--json'])
    expect(r.code).toBe(1)
    const report = JSON.parse(r.stdout)
    expect(report.ok).toBe(false)
    expect(report.dangling.map((node: any) => `${node.kind}/${node.name}`)).toEqual(['nodes/missing'])
    expect(report.summary.errors).toBeGreaterThanOrEqual(1)
  })

  it('有 error 级问题 exit 1；--json 仍是合法结构', () => {
    const root = fixture()
    write(root, 'nodes/bad.md', asset('bad', [ref('nodes', 'declaredOnly')], '[[`nodes/missing.md`]]'))
    write(root, 'workflows/broken/WORKFLOW.md', asset('broken', [], '# broken'))
    write(root, 'workflows/broken/meta-data/flow.json', '{broken')
    const r = run(root, ['reference', 'doctor', '--json'])
    expect(r.code).toBe(1)
    const report = JSON.parse(r.stdout)
    expect(report.ok).toBe(false)
    expect(report.exitCode).toBe(1)
    expect(report.summary.errors).toBeGreaterThanOrEqual(2)
  })
})

describe.skipIf(!CLI_EXISTS)('create/update 的 --reference 校验（子进程）', () => {
  const base = (): string => {
    const root = project()
    const created = run(root, ['node', 'create', 't', '--content', 'target'])
    expect(created.code).toBe(0)
    return root
  }

  it('label 覆盖落盘 relation（正文 |旧 被 --reference :新 覆盖）', () => {
    const root = base()
    const r = run(root, ['node', 'create', 'ok', '--content', '[[`nodes/t.md`|bodyLabel]]', '--reference', 'nodes:t:cliLabel'])
    expect(r.code).toBe(0)
    const file = fs.readFileSync(path.join(root, '.ocean', 'nodes', 'ok.md'), 'utf-8')
    expect(file).toContain('relation: cliLabel')
    expect(file).not.toContain('relation: bodyLabel')
  })

  it('正文无 label 时 --reference 的 label 也会落盘', () => {
    const root = base()
    const r = run(root, ['node', 'create', 'nolabel', '--content', '[[`nodes/t.md`]]', '--reference', 'nodes:t:cliLabel'])
    expect(r.code).toBe(0)
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 'nolabel.md'), 'utf-8')).toContain(
      'reference: [{ type: nodes, name: t, relation: cliLabel }]',
    )
  })

  it('update 的 --reference label 也覆盖落盘 relation', () => {
    const root = base()
    expect(run(root, ['node', 'create', 'u', '--content', 'u']).code).toBe(0)
    const r = run(root, ['node', 'update', 't', '--content', '[[`nodes/u.md`|旧]]', '--reference', 'nodes:u:新'])
    expect(r.code).toBe(0)
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 't.md'), 'utf-8')).toContain('relation: 新')
  })

  it('四种失败场景 exit 2 且不写盘', () => {
    const root = base()

    // 1) 正文有两个目标，参数漏一个
    const missing = run(root, ['node', 'create', 'f1', '--content', '[[`nodes/t.md`]] [[`skills/nope.md`]]', '--reference', 'nodes:t'])
    expect(missing.code).toBe(2)
    expect(missing.stderr).toContain('缺少')

    // 2) 参数有、正文没有
    const extra = run(root, ['node', 'create', 'f2', '--content', '[[`nodes/t.md`]]', '--reference', 'nodes:t', '--reference', 'skills:nope'])
    expect(extra.code).toBe(2)
    expect(extra.stderr).toContain('正文没有')

    // 3) 正文无引用却传 --reference
    const empty = run(root, ['node', 'create', 'f3', '--content', 'no links', '--reference', 'nodes:t'])
    expect(empty.code).toBe(2)
    expect(empty.stderr).toContain('正文没有任何可解析引用')

    // 4) --reference 自身畸形
    const malformed = run(root, ['node', 'create', 'f4', '--content', 'x', '--reference', 'nonsense'])
    expect(malformed.code).toBe(2)
    expect(malformed.stderr).toContain('<kind>:<name>')

    for (const name of ['f1', 'f2', 'f3', 'f4']) {
      expect(fs.existsSync(path.join(root, '.ocean', 'nodes', `${name}.md`))).toBe(false)
    }
  })

  it('六类 create/update 入口均接入（含 workflow save）', () => {
    const root = base()
    const body = '[[`nodes/t.md`]]'
    const refArg = ['--reference', 'nodes:t']

    expect(run(root, ['node', 'create', 'n1', '--content', body, ...refArg]).code).toBe(0)
    expect(run(root, ['knowledge', 'create', 'k1', '--summary', 's', '--tags', 'a', '--content', body, ...refArg]).code).toBe(0)
    expect(run(root, ['resource', 'create', 'r1', '--content', body, ...refArg]).code).toBe(0)
    expect(run(root, ['agent', 'create', 'a1', '--content', body, ...refArg]).code).toBe(0)
    expect(run(root, ['skill', 'create', 's1', '--description', 'd', '--content', body, ...refArg]).code).toBe(0)

    expect(run(root, ['node', 'update', 'n1', '--content', body, ...refArg]).code).toBe(0)
    expect(run(root, ['knowledge', 'update', 'k1', '--content', body, ...refArg]).code).toBe(0)
    expect(run(root, ['resource', 'update', 'r1', '--content', body, ...refArg]).code).toBe(0)
    expect(run(root, ['agent', 'update', 'a1', '--content', body, ...refArg]).code).toBe(0)
    expect(run(root, ['skill', 'update', 's1', '--content', body, ...refArg]).code).toBe(0)

    // workflow save：草稿 start -> business(t) -> end
    expect(run(root, ['workflow', 'create', 'wf']).code).toBe(0)
    const added = run(root, ['workflow', 'add-node', 'wf', '--type', 'business', '--label', 't', '--node-ref', 'nodes/t.md', '--json'])
    expect(added.code).toBe(0)
    const nodeId = JSON.parse(added.stdout).nodeId
    expect(run(root, ['workflow', 'disconnect', 'wf', '--from', 'start-1', '--to', 'end-1']).code).toBe(0)
    expect(run(root, ['workflow', 'connect', 'wf', '--from', 'start-1', '--to', nodeId]).code).toBe(0)
    expect(run(root, ['workflow', 'connect', 'wf', '--from', nodeId, '--to', 'end-1']).code).toBe(0)
    expect(run(root, ['workflow', 'save', 'wf', ...refArg]).code).toBe(0)
    expect(fs.readFileSync(path.join(root, '.ocean', 'workflows', 'wf', 'WORKFLOW.md'), 'utf-8')).toContain('reference: [{ type: nodes, name: t }]')
  })

  it('路径式 .kind 引用与 --reference 目标不一致 → exit 2 且不写盘', () => {
    const root = project()
    const r = run(root, ['node', 'create', 'mm', '--content', '[[`.nodes/a`]]', '--reference', 'nodes:b'])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('正文有、--reference 缺少')
    expect(r.stderr).toContain('--reference 有、正文没有')
    expect(fs.existsSync(path.join(root, '.ocean', 'nodes', 'mm.md'))).toBe(false)
  })

  it('update 校验失败时线上文件逐字节不变', () => {
    const root = base()
    const before = fs.readFileSync(path.join(root, '.ocean', 'nodes', 't.md'), 'utf-8')
    const r = run(root, ['node', 'update', 't', '--content', 'no links', '--reference', 'nodes:t'])
    expect(r.code).toBe(2)
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 't.md'), 'utf-8')).toBe(before)
  })
})


describe.skipIf(!CLI_EXISTS)('正文 [[...]] 六类路径式引用（子进程）', () => {
  it('node/agent/resource 目标用 .kind/<name> 路径式会写入 reference 边', () => {
    const root = project()
    const body = '[[`.nodes/tgt.md`]] [[`.agents/agt`]] [[`.resources/res.md`]]'
    const r = run(root, ['node', 'create', 'src', '--content', body])
    expect(r.code).toBe(0)
    const file = fs.readFileSync(path.join(root, '.ocean', 'nodes', 'src.md'), 'utf-8')
    expect(readDeclaredReferences(file).references).toEqual([
      ref('nodes', 'tgt'),
      ref('agents', 'agt'),
      ref('resources', 'res'),
    ])
  })

  it('六类路径式（带不带 .md）都能与 --reference 对齐；skill 路径式不再报空引用', () => {
    const root = project()
    const cases: Array<[string, string]> = [
      ['[[`.nodes/t`]]', 'nodes:t'],
      ['[[`.resources/r.md`]]', 'resources:r'],
      ['[[`.agents/g`]]', 'agents:g'],
      ['[[`.knowledges/k.md`]]', 'knowledges:k'],
      ['[[`.skills/s/SKILL.md`]]', 'skills:s'],
      ['[[`.workflows/w.md`]]', 'workflows:w'],
    ]
    for (const [idx, [body, flag]] of cases.entries()) {
      const r = run(root, ['node', 'create', `ref-${idx}`, '--content', body, '--reference', flag])
      expect(r.code, `${body} -> ${flag}: ${JSON.stringify(r.stderr)}`).toBe(0)
    }
  })

  it('无法解析的 [[...]] 不静默丢弃：stderr 明确提示且不写 reference', () => {
    const root = project()
    const r = run(root, ['node', 'create', 'bad', '--content', '[[unknown]] [[`weird/thing`]]'])
    expect(r.code).toBe(0)
    expect(r.stderr).toContain('引用未进入引用图')
    expect(r.stderr).toContain('未知裸名')
    expect(r.stderr).toContain('未识别的引用')
    const file = fs.readFileSync(path.join(root, '.ocean', 'nodes', 'bad.md'), 'utf-8')
    expect(readDeclaredReferences(file).references).toEqual([])
  })
})

describe.skipIf(!CLI_EXISTS)('ocean reference init（子进程）', () => {
  it('未托管：exit 2 并提示先 ocean review init', () => {
    const root = project()
    const r = run(root, ['reference', 'init'])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('请先运行 ocean review init')
  })

  it('未托管 + --json：失败也返回与成功同一个对象形状（stdout，exit 2）', () => {
    const root = project()
    const r = run(root, ['reference', 'init', '--json'])
    expect(r.code).toBe(2)
    const report = JSON.parse(r.stdout)
    expect(report).toMatchObject({
      schemaVersion: 1,
      success: false,
      total: 0,
      results: [],
      counts: { upToDate: 0, queued: 0, pendingExists: 0, failed: 0 },
      notManaged: true,
    })
    expect(report.error).toContain('请先运行 ocean review init')
  })

  it('托管项目：--json 结构正确、入队后 review list 可见、二次执行不新增', () => {
    const root = project()
    initReviewGit(root)
    // 基线提交后写入已漂移的存量资产：正文有引用，但 frontmatter 没有/错误的 reference
    write(root, 'skills/base/SKILL.md', asset('base', [], 'base body'))
    write(root, 'nodes/a.md', '---\nname: a\n---\n\n[[`skills/base/SKILL.md`]]\n')
    write(root, 'resources/r.md', asset('r', [ref('nodes', 'nope')], '[[`nodes/a.md`]]'))

    const first = run(root, ['reference', 'init', '--json'])
    expect(first.code).toBe(0)
    const report = JSON.parse(first.stdout)
    expect(report).toMatchObject({
      schemaVersion: 1,
      success: true,
      total: 3,
      results: expect.any(Array),
      counts: { upToDate: 1, queued: 2, pendingExists: 0, failed: 0 },
    })

    const pending = run(root, ['review', 'list', '--status', 'pending', '--json'])
    expect(pending.code).toBe(0)
    expect(JSON.parse(pending.stdout).map((e: any) => `${e.kind}/${e.name}`).sort()).toEqual([
      'nodes/a',
      'resources/r',
    ])

    const second = run(root, ['reference', 'init', '--json'])
    expect(second.code).toBe(0)
    const report2 = JSON.parse(second.stdout)
    expect(report2.counts).toMatchObject({ queued: 0, pendingExists: 2 })
    expect(JSON.parse(run(root, ['review', 'list', '--status', 'pending', '--json']).stdout)).toHaveLength(2)
  })

  it('有 failed 时文本标题为 OK (N failed)，不谎报全部成功', () => {
    const root = project()
    initReviewGit(root)
    write(root, 'nodes/t.md', '---\nname: t\n---\n\nt\n')
    // 正文畸形 -> 单项 failed
    write(root, 'nodes/bad.md', '---\nname: bad\n---\n\n[[`nodes/t.md`\n')
    const r = run(root, ['reference', 'init'])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Reference Init  OK (1 failed)')
    // 不能只打印一个笼统的 OK（旧实现会这样，误导为全部成功）
    expect(r.stdout).not.toMatch(/Reference Init {2}OK\n/)
  })
})

describe.skipIf(!CLI_EXISTS)('ocean reference 帮助', () => {
  it('--help 列出 in/out/impact/graph/doctor 与 --reference 语义', () => {
    const root = project()
    const r = run(root, ['reference', '--help'])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('ocean reference')
    expect(r.stdout).toContain('in')
    expect(r.stdout).toContain('out')
    expect(r.stdout).toContain('doctor')
    expect(r.stdout).toContain('init')
    expect(r.stdout).toContain('--reference')
  })
})
