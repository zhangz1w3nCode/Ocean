import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { renderReferenceFrontmatter, type AssetReference } from '../reference'
import type { ReferenceGraph } from '../reference-graph'
import { UsageError } from '../../source/cli/common'
import {
  assertReferenceArgsMatch,
  buildDoctorReport,
  diffReferenceArgs,
  findLegacyPrefixLinks,
  formatDot,
  formatMermaid,
  handleReference,
  parseDepthFlag,
  parseGraphFormat,
  parseReferenceFlag,
  parseReferenceSelector,
  referenceHelp,
  relationOverridesFrom,
  subgraphAround,
  validateReferenceArgs,
} from '../../source/cli/reference'

import { referenceInit } from '../reference-init'
import { approveEntry } from '../review-actions'
import { identityArgs, initReviewGit, runGit } from '../review-git'
import { listQueue, readEntry } from '../review-queue'

const roots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-reference-cli-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const write = (root: string, rel: string, content: string): void => {
  const abs = path.join(root, '.ocean', ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

const ref = (type: AssetReference['type'], name: string, relation?: string): AssetReference =>
  ({ type, name, ...(relation ? { relation } : {}) })

// 正文里带真实 [[...]]，frontmatter 用 core 的 renderer 生成，保证 declared==actual。
const asset = (name: string, refs: AssetReference[], body: string): string =>
  renderReferenceFrontmatter(`---\nname: ${name}\n---\n\n${body}\n`, refs)

const key = (r: AssetReference): string => `${r.type}/${r.name}`

describe('parseReferenceFlag', () => {
  it('解析 kind:name 与可选 label；name 支持知识子目录，label 可含冒号', () => {
    expect(parseReferenceFlag('nodes:a')).toEqual({ type: 'nodes', name: 'a' })
    expect(parseReferenceFlag('nodes:a:uses')).toEqual({ type: 'nodes', name: 'a', relation: 'uses' })
    expect(parseReferenceFlag('knowledge:dir/x:label:with:colons')).toEqual({
      type: 'knowledges',
      name: 'dir/x',
      relation: 'label:with:colons',
    })
    expect(parseReferenceFlag('skill:base')).toEqual({ type: 'skills', name: 'base' })
  })

  it('畸形格式 / 未知类型 / 空 name 都抛 UsageError', () => {
    for (const bad of ['', 'nonsense', ':a', 'nodes:', 'widget:a', 'nodes:/a']) {
      expect(() => parseReferenceFlag(bad)).toThrow(UsageError)
    }
  })
})

describe('parseReferenceSelector', () => {
  it('按第一个 / 切分；知识保留 domain 子目录', () => {
    expect(parseReferenceSelector('skills/base')).toEqual({ kind: 'skills', name: 'base' })
    expect(parseReferenceSelector('knowledge/dir/x')).toEqual({ kind: 'knowledges', name: 'dir/x' })
  })

  it('缺 /、未知类型、非知识子目录都抛 UsageError', () => {
    for (const bad of ['nodes', 'widget/x', 'nodes/a/b']) {
      expect(() => parseReferenceSelector(bad)).toThrow(UsageError)
    }
  })
})

describe('--reference 一致性（B+ 校验）', () => {
  it('kind+name 集合一致即通过；label 不参与比较', () => {
    expect(() => assertReferenceArgsMatch([ref('nodes', 'a', 'body')], [ref('nodes', 'a', 'cli')])).not.toThrow()
    expect(() => assertReferenceArgsMatch([ref('nodes', 'a'), ref('skills', 'b')], [ref('nodes', 'a'), ref('skills', 'b')])).not.toThrow()
  })

  it('正文有、参数漏 -> 失败', () => {
    expect(() => assertReferenceArgsMatch([ref('nodes', 'a'), ref('skills', 'b')], [ref('nodes', 'a')])).toThrow(/缺少/)
  })

  it('参数有、正文没有 -> 失败', () => {
    expect(() => assertReferenceArgsMatch([ref('nodes', 'a')], [ref('nodes', 'a'), ref('skills', 'b')])).toThrow(/正文没有/)
  })

  it('正文无引用却传了 --reference -> 失败', () => {
    expect(() => assertReferenceArgsMatch([], [ref('nodes', 'a')])).toThrow(/正文没有任何可解析引用/)
  })

  it('重复 kind+name 只按集合去重，不重复报错', () => {
    expect(() => assertReferenceArgsMatch([ref('nodes', 'a')], [ref('nodes', 'a', 'x'), ref('nodes', 'a', 'y')])).not.toThrow()
    const diff = diffReferenceArgs([ref('nodes', 'a')], [ref('skills', 'b')])
    expect(diff.missing.map(key)).toEqual(['nodes/a'])
    expect(diff.extra.map(key)).toEqual(['skills/b'])
    expect(diff.emptyBody).toBe(false)
  })
})

describe('graph 格式转换', () => {
  const graph: ReferenceGraph = {
    nodes: [
      { kind: 'nodes', name: 'a', path: 'nodes/a.md' },
      { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
      { kind: 'nodes', name: 'missing', path: 'nodes/missing.md', missing: true },
    ],
    edges: [
      { from: 'nodes/a', to: 'skills/base', relation: 'uses' },
      { from: 'nodes/a', to: 'nodes/missing' },
    ],
  }

  it('dot：节点、带 relation 的边、missing 虚线', () => {
    const dot = formatDot(graph)
    expect(dot).toContain('digraph reference')
    expect(dot).toContain('"nodes/a" -> "skills/base" [label="uses"]')
    expect(dot).toContain('style=dashed')
    expect(dot).toContain('nodes/missing (missing)')
  })

  it('mermaid：graph LR、带 relation 的边、missing class', () => {
    const mermaid = formatMermaid(graph)
    expect(mermaid).toContain('graph LR')
    expect(mermaid).toContain('-->|"uses"|')
    expect(mermaid).toContain('classDef missing')
    expect(mermaid).toContain('class n2 missing;')
  })
})

describe('subgraphAround（graph --center）', () => {
  const graph: ReferenceGraph = {
    nodes: [
      { kind: 'agents', name: 'x', path: 'agents/x.md' },
      { kind: 'nodes', name: 'a', path: 'nodes/a.md' },
      { kind: 'skills', name: 'base', path: 'skills/base/SKILL.md' },
      { kind: 'workflows', name: 'w', path: 'workflows/w/WORKFLOW.md' },
    ],
    edges: [
      { from: 'agents/x', to: 'workflows/w' },
      { from: 'nodes/a', to: 'skills/base', relation: 'uses' },
      { from: 'workflows/w', to: 'nodes/a' },
    ],
  }

  const keys = (g: ReferenceGraph): string[] => g.nodes.map((node) => `${node.kind}/${node.name}`)

  it('depth 1 只保留中心与直接邻居（入边 + 出边）', () => {
    const sub = subgraphAround(graph, 'nodes', 'a', 1)
    expect(keys(sub)).toEqual(['nodes/a', 'skills/base', 'workflows/w'])
    expect(sub.edges).toEqual([
      { from: 'nodes/a', to: 'skills/base', relation: 'uses' },
      { from: 'workflows/w', to: 'nodes/a' },
    ])
  })

  it('depth 2 沿无向邻接继续扩展到 agents/x', () => {
    const sub = subgraphAround(graph, 'nodes', 'a', 2)
    expect(keys(sub)).toEqual(['agents/x', 'nodes/a', 'skills/base', 'workflows/w'])
    expect(sub.edges).toContainEqual({ from: 'agents/x', to: 'workflows/w' })
  })

  it('中心不存在时返回空图', () => {
    expect(subgraphAround(graph, 'nodes', 'missing', 1)).toEqual({ nodes: [], edges: [] })
  })
})

describe('depth / format 参数', () => {
  it('help 说明索引优先与不可用回落扫描', () => {
    const help = referenceHelp()
    expect(help).toContain('索引优先')
    expect(help).toContain('索引不可用时读线上 .ocean 全量扫描')
    expect(help).not.toContain('每次全量扫描')
  })

  it('--depth 只接受正整数', () => {
    expect(parseDepthFlag('3')).toBe(3)
    expect(parseDepthFlag(' 2 ')).toBe(2)
    for (const bad of ['0', '-1', 'abc', '2.5', '', 'NaN']) expect(parseDepthFlag(bad)).toBeUndefined()
    expect(parseDepthFlag(true)).toBeUndefined()
    expect(parseDepthFlag(undefined)).toBeUndefined()
  })

  it('--format 默认 json，大小写不敏感，非法值抛 UsageError', () => {
    expect(parseGraphFormat(undefined)).toBe('json')
    expect(parseGraphFormat('DOT')).toBe('dot')
    expect(parseGraphFormat('mermaid')).toBe('mermaid')
    expect(() => parseGraphFormat('svg')).toThrow(UsageError)
    expect(() => parseGraphFormat(true)).toThrow(UsageError)
  })
})

describe('旧前缀扫描', () => {
  it('只把 .pi/.claude harness 前缀当旧前缀；.kind 点路径是支持的简写', () => {
    const content = [
      '---',
      'name: x',
      '---',
      '',
      '[[`.knowledges/a.md`]] [[`.nodes/a.md`]] [[`.pi/agents/a.md`]] [[`.claude/skills/s/SKILL.md`]] [[`nodes/ok.md`]]',
      '```',
      '[[`.pi/agents/in-code.md`]]',
      '```',
      '',
    ].join('\n')
    expect(findLegacyPrefixLinks(content).map((item) => item.prefix)).toEqual([
      '.pi/',
      '.claude/',
    ])
  })
})

describe('buildDoctorReport', () => {
  it('声明==实际且无异常时 ok，exitCode 0', () => {
    const root = tmpRoot()
    write(root, 'skills/base/SKILL.md', asset('base', [], 'base body'))
    write(root, 'nodes/a.md', asset('a', [ref('skills', 'base')], '[[`skills/base/SKILL.md`]]'))
    write(root, 'workflows/w/WORKFLOW.md', asset('w', [ref('nodes', 'a')], '# w'))
    write(root, 'workflows/w/meta-data/flow.json', JSON.stringify({ nodes: [{ type: 'business', data: { nodeRefPath: 'nodes/a.md' } }] }))
    write(root, 'agents/x.md', asset('x', [ref('workflows', 'w')], '[[`workflows/w/WORKFLOW.md`]]'))

    const report = buildDoctorReport(root)
    expect(report.ok).toBe(true)
    expect(report.exitCode).toBe(0)
    expect(report.summary).toEqual({ errors: 0, warnings: 0 })
  })

  it('声明不一致/flow 损坏为 error（exit 1），其余问题按 warning 汇总', () => {
    const root = tmpRoot()
    // 声明有 declaredOnly、正文指向 missing -> 声明不一致（error）
    write(root, 'nodes/mismatch.md', asset('mismatch', [ref('nodes', 'declaredOnly')], '[[`nodes/missing.md`]]'))
    // 同名技能/工作流 -> 歧义裸名（warning）
    write(root, 'skills/same/SKILL.md', asset('same', [], 'skill'))
    write(root, 'workflows/same/WORKFLOW.md', asset('same', [], '# same'))
    write(root, 'workflows/same/meta-data/flow.json', JSON.stringify({ nodes: [] }))
    write(root, 'nodes/amb.md', asset('amb', [], '[[same]]'))
    // 未闭合 [[ -> 畸形（warning）
    write(root, 'nodes/malformed.md', asset('malformed', [], '[[`skills/not-closed.md`'))
    // .kind 点路径是支持的简写：不再是旧前缀 warning，仍按 knowledges/old 正常解析并悬空（error）
    write(root, 'nodes/legacy.md', asset('legacy', [ref('knowledges', 'old')], '[[`.knowledges/old.md`]]'))
    // 真正的旧 harness 前缀（warning）：.pi/agents 指向已存在的 agent
    write(root, 'agents/pi-target.md', asset('pi-target', [], 'target'))
    write(root, 'nodes/legacy-pi.md', asset('legacy-pi', [ref('agents', 'pi-target')], '[[`.pi/agents/pi-target.md`]]'))
    // 库/codebase -> ignored（warning）
    write(root, 'nodes/ignored.md', asset('ignored', [], '[[`skills/`]] [[`codebases/repo/`]]'))
    // 损坏的 flow.json（error）
    write(root, 'workflows/broken/WORKFLOW.md', asset('broken', [], '# broken'))
    write(root, 'workflows/broken/meta-data/flow.json', '{broken')

    const report = buildDoctorReport(root)
    expect(report.ok).toBe(false)
    expect(report.exitCode).toBe(1)
    expect(report.declaredMismatches.map((item) => item.from.name)).toContain('mismatch')
    expect(report.flowErrors.map((item) => item.from.name)).toContain('broken')
    expect(report.dangling.map((node) => `${node.kind}/${node.name}`)).toContain('knowledges/old')
    expect(report.ambiguous.map((link) => link.raw)).toContain('same')
    expect(report.malformed.length).toBeGreaterThan(0)
    expect(report.legacyPrefixes.map((item) => item.prefix)).toEqual(['.pi/'])
    expect(report.legacyPrefixes.map((item) => item.prefix)).not.toContain('.knowledges/')
    expect(report.ignored.map((link) => link.reason)).toEqual(expect.arrayContaining(['library', 'codebase']))
    expect(report.summary.errors).toBeGreaterThanOrEqual(3)
    expect(report.summary.warnings).toBeGreaterThanOrEqual(4)
  })

  it('只有悬空目标时也按 error 处理（exit 1）', () => {
    const root = tmpRoot()
    // 声明与正文一致，但目标不存在：唯一问题就是悬空引用。
    write(root, 'nodes/src.md', asset('src', [ref('nodes', 'missing')], '[[`nodes/missing.md`]]'))

    const report = buildDoctorReport(root)
    expect(report.ok).toBe(false)
    expect(report.exitCode).toBe(1)
    expect(report.dangling.map((node) => `${node.kind}/${node.name}`)).toEqual(['nodes/missing'])
    expect(report.summary.errors).toBe(1)
    expect(report.summary.warnings).toBe(0)
  })
})

describe('validateReferenceArgs（create/update 入口）', () => {
  it('未使用 --reference 时不扫描、不报错', () => {
    const root = tmpRoot()
    expect(() => validateReferenceArgs({ root, kind: 'nodes', name: 'n', content: '[[`nodes/missing.md`]]' })).not.toThrow()
  })

  it('使用 --reference 时与正文集合校验；失败为 UsageError（exit 2 语义）', () => {
    const root = tmpRoot()
    write(root, 'skills/base/SKILL.md', asset('base', [], 'base'))
    const flagsMulti = { reference: ['skills:base'] }
    expect(validateReferenceArgs({ root, kind: 'nodes', name: 'n', content: '[[`skills/base/SKILL.md`]]', flagsMulti })).toBeUndefined()
    expect(() => validateReferenceArgs({ root, kind: 'nodes', name: 'n', content: 'no links', flagsMulti })).toThrow(UsageError)
  })

  it('带 label 的 --reference 返回 relation 覆盖（按 type/name）', () => {
    const root = tmpRoot()
    write(root, 'skills/base/SKILL.md', asset('base', [], 'base'))
    expect(relationOverridesFrom([ref('skills', 'base', 'uses'), ref('nodes', 'x')])).toEqual({ 'skills/base': 'uses' })
    expect(relationOverridesFrom([ref('skills', 'base')])).toBeUndefined()
    const overrides = validateReferenceArgs({
      root,
      kind: 'nodes',
      name: 'n',
      content: '[[`skills/base/SKILL.md`|旧]]',
      flagsMulti: { reference: ['skills:base:新'] },
    })
    expect(overrides).toEqual({ 'skills/base': '新' })
  })

  it('update --no-content 场景用 readContent 读当前正文', () => {
    const root = tmpRoot()
    write(root, 'skills/base/SKILL.md', asset('base', [], 'base'))
    const flagsMulti = { reference: ['skills:base'] }
    expect(() => validateReferenceArgs({
      root,
      kind: 'nodes',
      name: 'n',
      content: null,
      readContent: () => '[[`skills/base/SKILL.md`]]',
      flagsMulti,
    })).not.toThrow()
  })
})

describe('reference init（存量补 reference 入审核队列）', () => {
  // 空 .ocean 先开托管建立基线提交，之后再把「已漂移」的资产写到磁盘上：
  // 这样线上主 md 的 reference 与正文不一致，正是 reference init 要修复的存量场景。
  const setupManaged = (): string => {
    const root = tmpRoot()
    initReviewGit(root)
    return root
  }

  // 六类资产对称覆盖：同一「目标节点 + 缺 reference 的引用资产」形态下，
  // nodes/resources/agents/skills/workflows/knowledges 的 queued 判定与快照生成必须一致。
  const initKindCases: Array<{
    kind: 'nodes' | 'resources' | 'agents' | 'skills' | 'workflows' | 'knowledges'
    name: string
    mainRelPath: string
    primaryRelPath: string
    withFlowJson?: boolean
  }> = [
    { kind: 'nodes', name: 'src', mainRelPath: 'nodes/src.md', primaryRelPath: 'src.md' },
    { kind: 'resources', name: 'src', mainRelPath: 'resources/src.md', primaryRelPath: 'src.md' },
    { kind: 'agents', name: 'src', mainRelPath: 'agents/src.md', primaryRelPath: 'src.md' },
    { kind: 'skills', name: 'src', mainRelPath: 'skills/src/SKILL.md', primaryRelPath: 'SKILL.md' },
    { kind: 'workflows', name: 'src', mainRelPath: 'workflows/src/WORKFLOW.md', primaryRelPath: 'WORKFLOW.md', withFlowJson: true },
    { kind: 'knowledges', name: 'domain/src', mainRelPath: 'knowledges/domain/src.md', primaryRelPath: 'domain/src.md' },
  ]

  it.each(initKindCases)(
    '六类对称：$kind/$name 缺 reference 时 queued，快照主 md 只补 reference',
    ({ kind, name, mainRelPath, primaryRelPath, withFlowJson }) => {
      const root = setupManaged()
      // 目标节点自身无引用，保持 up-to-date；六类资产正文都指向它。
      write(root, 'nodes/target.md', '---\nname: target\n---\n\n目标节点\n')
      const label = name.split('/').pop()!
      write(root, mainRelPath, `---\nname: ${label}\n---\n\n[[\`nodes/target.md\`]]\n`)
      if (withFlowJson) {
        write(
          root,
          'workflows/src/meta-data/flow.json',
          `${JSON.stringify(
            {
              nodes: [
                { id: 'start-1', type: 'start', data: {} },
                { id: 'node-1', type: 'business', data: { nodeRefPath: 'nodes/target.md' } },
                { id: 'end-1', type: 'end', data: {} },
              ],
              edges: [],
            },
            null,
            2,
          )}\n`,
        )
      }

      const report = referenceInit(root)
      const item = report.results.find((result) => result.kind === kind && result.name === name)
      expect(item?.action).toBe('queued')
      expect(report.results.find((result) => result.kind === 'nodes' && result.name === 'target')?.action).toBe('up-to-date')

      const entry = listQueue(root, 'pending').find((candidate) => candidate.kind === kind && candidate.name === name)
      expect(entry).toBeTruthy()
      expect(entry!.primaryRelPath).toBe(primaryRelPath)
      const primary = entry!.files.find((file) => file.relPath === entry!.primaryRelPath)
      expect(primary?.content).toContain('reference: [{ type: nodes, name: target }]')

      if (withFlowJson) {
        expect(entry!.files.map((file) => file.relPath)).toContain('meta-data/flow.json')
      }
    },
  )

  it('首次：缺失/不一致入队、已一致跳过；--json 结构完整；二次执行不新增', () => {
    const root = setupManaged()
    // 已一致：正文无引用、也没声明 reference
    write(root, 'skills/base/SKILL.md', asset('base', [], 'base body'))
    // 缺失 reference：正文引用 skills/base，但 frontmatter 没有 reference 字段
    write(root, 'nodes/a.md', '---\nname: a\n---\n\n[[`skills/base/SKILL.md`]]\n')
    // 不一致：声明了错误目标
    write(root, 'resources/r.md', asset('r', [ref('nodes', 'nope')], '[[`nodes/a.md`]]'))

    const first = referenceInit(root)
    expect(first.success).toBe(true)
    expect(first.total).toBe(3)
    expect(first.counts).toEqual({ upToDate: 1, queued: 2, pendingExists: 0, failed: 0 })
    // --json 结构：success / total / results / counts
    expect(first).toMatchObject({
      success: true,
      total: 3,
      results: expect.any(Array),
      counts: expect.any(Object),
    })
    for (const item of first.results) {
      expect(item).toEqual(
        expect.objectContaining({ kind: expect.any(String), name: expect.any(String), action: expect.any(String) }),
      )
    }
    expect(
      first.results.filter((item) => item.action === 'queued').map((item) => `${item.kind}/${item.name}`).sort(),
    ).toEqual(['nodes/a', 'resources/r'])

    // 队列里有对应两条待审，快照主 md 带正确 reference 且注入 reviewStatus: pending
    const pending = listQueue(root, 'pending')
    expect(pending.map((entry) => `${entry.kind}/${entry.name}`).sort()).toEqual(['nodes/a', 'resources/r'])
    const aEntry = pending.find((entry) => entry.name === 'a')!
    const aPrimary = aEntry.files.find((file) => file.relPath === aEntry.primaryRelPath)!
    expect(aPrimary.content).toContain('type: skills')
    expect(aPrimary.content).toContain('reviewStatus: pending')

    // 二次执行：不再新增队列条目（第一次入队的资产命中 pending-exists）
    const second = referenceInit(root)
    expect(second.counts.queued).toBe(0)
    expect(second.counts.pendingExists).toBe(2)
    expect(listQueue(root, 'pending')).toHaveLength(2)
  })

  it('已有 pending 的资产跳过且不覆盖（即使正文又改了）', () => {
    const root = setupManaged()
    write(root, 'nodes/b.md', asset('b', [], 'b'))
    write(root, 'nodes/c.md', asset('c', [], 'c'))
    write(root, 'nodes/a.md', '---\nname: a\n---\n\n[[`nodes/b.md`]]\n')

    expect(referenceInit(root).counts.queued).toBe(1)
    const ts = listQueue(root, 'pending')[0].timestamp
    const before = readEntry(root, 'nodes', 'a', ts)!
    const beforePrimary = before.files.find((file) => file.relPath === before.primaryRelPath)!.content

    // 改 a 的正文再加一个引用；a 已有 pending，reference init 不得覆盖已有待审
    write(root, 'nodes/a.md', '---\nname: a\n---\n\n[[`nodes/b.md`]] [[`nodes/c.md`]]\n')
    const second = referenceInit(root)
    const aResult = second.results.find((item) => item.kind === 'nodes' && item.name === 'a')!
    expect(aResult.action).toBe('pending-exists')

    const after = readEntry(root, 'nodes', 'a', ts)!
    const afterPrimary = after.files.find((file) => file.relPath === after.primaryRelPath)!.content
    expect(afterPrimary).toBe(beforePrimary)
    expect(listQueue(root, 'pending').filter((entry) => entry.name === 'a')).toHaveLength(1)
  })

  it('flow.json 解析失败记 failed，不阻断其它资产入队', () => {
    const root = setupManaged()
    write(root, 'skills/base/SKILL.md', asset('base', [], 'base'))
    write(root, 'nodes/ok.md', '---\nname: ok\n---\n\n[[`skills/base/SKILL.md`]]\n')
    write(root, 'workflows/bad/WORKFLOW.md', '---\nname: bad\n---\n\n# bad\n')
    write(root, 'workflows/bad/meta-data/flow.json', '{ not valid json')

    const report = referenceInit(root)
    expect(report.success).toBe(true)
    const bad = report.results.find((item) => item.kind === 'workflows' && item.name === 'bad')!
    expect(bad.action).toBe('failed')
    expect(bad.reason).toBeTruthy()
    const ok = report.results.find((item) => item.kind === 'nodes' && item.name === 'ok')!
    expect(ok.action).toBe('queued')
    expect(report.counts.failed).toBe(1)
    expect(report.counts.queued).toBe(1)
    expect(listQueue(root, 'pending').map((entry) => `${entry.kind}/${entry.name}`)).toEqual(['nodes/ok'])
  })

  it('未托管返回 notManaged（CLI 据此映射为 exit 2 并提示 review init）', () => {
    const root = tmpRoot()
    write(root, 'nodes/a.md', '# a\n')
    const report = referenceInit(root)
    expect(report.success).toBe(false)
    expect(report.notManaged).toBe(true)
    expect(report.error).toContain('请先运行 ocean review init')
    expect(report.results).toEqual([])
  })

  it('handleReference 的未托管 init 抛 UsageError（CLI exit 2 口径）', () => {
    const root = tmpRoot()
    write(root, 'nodes/a.md', '# a\n')
    let error: unknown
    try {
      handleReference(root, { subcommand: 'init', positional: [], flags: {} })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(UsageError)
    expect((error as Error).message).toContain('请先运行 ocean review init')
  })

  it('混合状态：同一次执行同时出现 up-to-date / pending-exists / queued / failed 且计数正确', () => {
    const root = setupManaged()
    // 先只放一条会入队的资产并执行一次，制造 pending-exists 前置状态。
    write(root, 'nodes/pending.md', '---\nname: pending\n---\n\n[[`nodes/up.md`]]\n')
    expect(referenceInit(root).counts.queued).toBe(1)

    // up 的正文与声明一致；q 缺 reference 会入队；bad 的 [[ 未闭合会失败。
    write(root, 'nodes/up.md', asset('up', [ref('nodes', 'q')], '[[`nodes/q.md`]]'))
    write(root, 'nodes/q.md', '---\nname: q\n---\n\n[[`nodes/up.md`]]\n')
    write(root, 'nodes/bad.md', '---\nname: bad\n---\n\n[[`nodes/up.md`\n')

    const report = referenceInit(root)
    expect(report.success).toBe(true)
    expect(report.total).toBe(4)
    expect(report.counts).toEqual({ upToDate: 1, queued: 1, pendingExists: 1, failed: 1 })
    const actionOf = (name: string) => report.results.find((item) => item.kind === 'nodes' && item.name === name)!.action
    expect(actionOf('up')).toBe('up-to-date')
    expect(actionOf('pending')).toBe('pending-exists')
    expect(actionOf('q')).toBe('queued')
    expect(actionOf('bad')).toBe('failed')
    expect(report.results.find((item) => item.name === 'bad')!.reason).toMatch(/无法解析的 WikiLink/)
    expect(listQueue(root, 'pending').map((entry) => `${entry.kind}/${entry.name}`).sort()).toEqual([
      'nodes/pending',
      'nodes/q',
    ])
  })

  it('失败不阻断：畸形 [[ 与重复 reference 字段记为 failed，其余资产仍入队', () => {
    const root = setupManaged()
    write(root, 'skills/base/SKILL.md', asset('base', [], 'base body'))
    write(root, 'nodes/ok-1.md', '---\nname: ok-1\n---\n\n[[`skills/base/SKILL.md`]]\n')
    write(root, 'nodes/ok-2.md', '---\nname: ok-2\n---\n\n[[`skills/base/SKILL.md`]]\n')
    write(root, 'nodes/broken.md', '---\nname: broken\n---\n\n[[`skills/base/SKILL.md`\n')
    write(
      root,
      'nodes/dup.md',
      '---\nname: dup\nreference: [{ type: skills, name: base }]\nreference: [{ type: nodes, name: nope }]\n---\n\n[[`skills/base/SKILL.md`]]\n',
    )

    const report = referenceInit(root)
    expect(report.success).toBe(true)
    expect(report.counts).toEqual({ upToDate: 1, queued: 2, pendingExists: 0, failed: 2 })
    const broken = report.results.find((item) => item.kind === 'nodes' && item.name === 'broken')!
    const dup = report.results.find((item) => item.kind === 'nodes' && item.name === 'dup')!
    expect(broken.action).toBe('failed')
    expect(broken.reason).toMatch(/无法解析的 WikiLink/)
    expect(dup.action).toBe('failed')
    expect(dup.reason).toMatch(/reference 字段重复 2 次/)
    expect(listQueue(root, 'pending').map((entry) => `${entry.kind}/${entry.name}`).sort()).toEqual([
      'nodes/ok-1',
      'nodes/ok-2',
    ])
  })

  it('连续两次 init（中间不 approve）：第二次全部 pending-exists，队列条目不增加', () => {
    const root = setupManaged()
    // 三条互相引用、都缺 reference：第一次全部 queued，第二次应全部 pending-exists。
    const next: Record<string, string> = { n1: 'n2', n2: 'n3', n3: 'n1' }
    for (const name of ['n1', 'n2', 'n3']) {
      write(root, `nodes/${name}.md`, `---\nname: ${name}\n---\n\n[[\`nodes/${next[name]}.md\`]]\n`)
    }

    const first = referenceInit(root)
    expect(first.counts).toEqual({ upToDate: 0, queued: 3, pendingExists: 0, failed: 0 })
    const queueAfterFirst = listQueue(root, 'pending')
    expect(queueAfterFirst).toHaveLength(3)

    const second = referenceInit(root)
    expect(second.counts).toEqual({ upToDate: 0, queued: 0, pendingExists: 3, failed: 0 })
    expect(
      second.results
        .filter((item) => item.action === 'pending-exists')
        .map((item) => `${item.kind}/${item.name}`)
        .sort(),
    ).toEqual(['nodes/n1', 'nodes/n2', 'nodes/n3'])
    expect(listQueue(root, 'pending')).toHaveLength(queueAfterFirst.length)
  })

  // 提交当前 .ocean 工作区到 HEAD（模拟「已托管入库」的存量资产）。
  const commitAll = (root: string, message: string): void => {
    expect(runGit(root, ['add', '-A']).status).toBe(0)
    expect(runGit(root, [...identityArgs(), 'commit', '-m', message]).status).toBe(0)
  }

  it('P1：dirty worktree 删除已跟踪文件时以 HEAD 为底稿，approve 后文件仍在', () => {
    const root = setupManaged()
    write(root, 'nodes/target.md', '---\nname: target\n---\n\n目标\n')
    // 技能正文引用 target，但缺 reference（存量需补齐）；scripts/a.sh 是已跟踪的次要文件。
    write(root, 'skills/s/SKILL.md', '---\nname: s\n---\n\n[[`nodes/target.md`]]\n')
    write(root, 'skills/s/scripts/a.sh', 'echo hi\n')
    commitAll(root, 'baseline: skill with script')

    // 仅从工作区删除已跟踪文件：HEAD 仍存在（dirty 未提交删除）。
    const scriptAbs = path.join(root, '.ocean', 'skills', 's', 'scripts', 'a.sh')
    fs.rmSync(scriptAbs)
    expect(fs.existsSync(scriptAbs)).toBe(false)

    const report = referenceInit(root)
    const skill = report.results.find((item) => item.kind === 'skills' && item.name === 's')!
    expect(skill.action).toBe('queued')
    const entry = listQueue(root, 'pending').find((candidate) => candidate.kind === 'skills' && candidate.name === 's')!
    // 快照必须来自 HEAD，包含被 dirty 删掉的 scripts/a.sh
    expect(entry.files.map((file) => file.relPath)).toContain('scripts/a.sh')

    const approved = approveEntry(root, 'skills', 's', skill.timestamp!)
    expect(approved.success).toBe(true)
    expect(approved.deletedFiles ?? []).not.toContain('scripts/a.sh')
    // 关键断言：approve 之后 script 仍在（旧实现会把它误删）
    expect(fs.existsSync(scriptAbs)).toBe(true)
  })

  it('P2-1：正文 relation 与线上声明不同（集合相同）也要入队', () => {
    const root = setupManaged()
    write(root, 'nodes/target.md', '---\nname: target\n---\n\n目标\n')
    write(
      root,
      'nodes/a.md',
      '---\nname: a\nreference: [{ type: nodes, name: target, relation: old }]\n---\n\n[[`nodes/target.md`|new]]\n',
    )
    commitAll(root, 'baseline: relation drift')

    const report = referenceInit(root)
    const a = report.results.find((item) => item.kind === 'nodes' && item.name === 'a')!
    // type+name 集合相同（集合语义会误判 up-to-date），relation 漂移必须入队
    expect(a.action).toBe('queued')
    const entry = listQueue(root, 'pending').find((candidate) => candidate.name === 'a')!
    const primary = entry.files.find((file) => file.relPath === entry.primaryRelPath)!
    expect(primary.content).toContain('relation: new')
  })

  it('P2-2：已有 pending 时正文畸形也把诊断写进 warning（不覆盖已有待审）', () => {
    const root = setupManaged()
    write(root, 'nodes/x.md', '---\nname: x\n---\n\nx\n')
    write(root, 'nodes/p.md', '---\nname: p\n---\n\n[[`nodes/x.md`]]\n')
    expect(referenceInit(root).counts.queued).toBe(1)
    const ts = listQueue(root, 'pending')[0].timestamp
    const before = readEntry(root, 'nodes', 'p', ts)!

    // 首次入队后再把正文改坏；已有 pending 不得被覆盖，但诊断要出现在 warning
    write(root, 'nodes/p.md', '---\nname: p\n---\n\n[[`nodes/up.md`\n')
    const second = referenceInit(root)
    const p = second.results.find((item) => item.kind === 'nodes' && item.name === 'p')!
    expect(p.action).toBe('pending-exists')
    expect(p.warning).toMatch(/无法解析的 WikiLink/)

    const after = readEntry(root, 'nodes', 'p', ts)!
    expect(after.files.find((file) => file.relPath === after.primaryRelPath)!.content).toBe(
      before.files.find((file) => file.relPath === before.primaryRelPath)!.content,
    )
  })

  it('P2-3：歧义裸名按 failed，不入队删除既有 reference 的快照', () => {
    const root = setupManaged()
    write(root, 'skills/same/SKILL.md', '---\nname: same\n---\n\nsame skill\n')
    write(root, 'workflows/same/WORKFLOW.md', '---\nname: same\n---\n\nsame wf\n')
    // 既有 reference 指向 skills/same；正文却是歧义裸名 [[same]]
    write(
      root,
      'nodes/a.md',
      '---\nname: a\nreference: [{ type: skills, name: same }]\n---\n\n[[same]]\n',
    )
    const report = referenceInit(root)
    const a = report.results.find((item) => item.kind === 'nodes' && item.name === 'a')!
    expect(a.action).toBe('failed')
    expect(a.reason).toMatch(/歧义/)
    expect(listQueue(root, 'pending').some((entry) => entry.kind === 'nodes' && entry.name === 'a')).toBe(false)
  })

  it('P2-3：未知裸名与非法路径同样按 failed，不静默入队', () => {
    const root = setupManaged()
    write(root, 'nodes/unknown.md', '---\nname: unknown\n---\n\n[[no-such-bare]]\n')
    write(root, 'nodes/badpath.md', '---\nname: badpath\n---\n\n[[`/abs/evil.md`]]\n')
    const report = referenceInit(root)
    const unknown = report.results.find((item) => item.name === 'unknown')!
    const badpath = report.results.find((item) => item.name === 'badpath')!
    expect(unknown.action).toBe('failed')
    expect(unknown.reason).toMatch(/未知裸名/)
    expect(badpath.action).toBe('failed')
    expect(badpath.reason).toMatch(/非法/)
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })

  it('P2-4：非文本 / symlink 主文档按 failed，total 覆盖不丢失', () => {
    const root = setupManaged()
    write(root, 'nodes/t.md', '---\nname: t\n---\n\nt\n')
    // 非法 UTF-8（GBK 字节 0xB0 0xA1）：非文本主文档
    const gbk = path.join(root, '.ocean', 'nodes', 'gbk.md')
    fs.writeFileSync(gbk, Buffer.from([0xb0, 0xa1, 0x0a]))
    // symlink 主文档
    const link = path.join(root, '.ocean', 'nodes', 'link.md')
    fs.symlinkSync(path.join(root, '.ocean', 'nodes', 't.md'), link)

    const report = referenceInit(root)
    // t 参与处理；gbk / link 单列 failed，total = 处理数 + failed 数
    expect(report.total).toBe(3)
    expect(report.counts.failed).toBe(2)
    expect(report.results.find((item) => item.name === 'gbk')!.action).toBe('failed')
    expect(report.results.find((item) => item.name === 'link')!.action).toBe('failed')
  })

  it('P2-5：首尾空白名按 failed，不二次入队、不生成重复目录', () => {
    const root = setupManaged()
    write(root, 'nodes/t.md', '---\nname: t\n---\n\nt\n')
    // 文件名带尾随空格（真实磁盘名 'a '，归一化后为 'a'）
    write(root, 'nodes/a .md', '---\nname: a\n---\n\n[[`nodes/t.md`]]\n')

    const first = referenceInit(root)
    const a1 = first.results.find((item) => item.name === 'a')!
    expect(a1.action).toBe('failed')
    expect(a1.reason).toMatch(/空白/)
    // 磁盘主文档其实读到了，不能再叠加「都没有可用的主文档」的误导文案
    expect(a1.reason).not.toMatch(/都不能|都没有可用的主文档/)
    expect(listQueue(root, 'pending')).toHaveLength(0)

    // 二次执行：仍是 failed，绝不 queued/pending-exists，也不会多出队列目录
    const second = referenceInit(root)
    expect(second.results.find((item) => item.name === 'a')!.action).toBe('failed')
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })

  it('P2-6：source 按 HEAD 是否存在推断（新资产 create，已托管 update）', () => {
    const root = setupManaged()
    write(root, 'nodes/target.md', '---\nname: target\n---\n\nt\n')
    // 已托管：声明错误、正文引用 target；提交进 HEAD
    write(root, 'nodes/tracked.md', '---\nname: tracked\nreference: [{ type: nodes, name: wrong }]\n---\n\n[[`nodes/target.md`]]\n')
    commitAll(root, 'baseline: tracked with bad reference')
    // 新资产：未提交（HEAD 不存在）
    write(root, 'nodes/fresh.md', '---\nname: fresh\n---\n\n[[`nodes/target.md`]]\n')

    const report = referenceInit(root)
    const tracked = report.results.find((item) => item.name === 'tracked')!
    const fresh = report.results.find((item) => item.name === 'fresh')!
    expect(tracked.action).toBe('queued')
    expect(fresh.action).toBe('queued')
    expect(listQueue(root, 'pending').find((entry) => entry.name === 'tracked')!.source).toBe('update')
    expect(listQueue(root, 'pending').find((entry) => entry.name === 'fresh')!.source).toBe('create')
  })

  it('R2 回归：HEAD 里非规范大小写扩展名（A.MD）按 create 处理，基线可过、可 approve', () => {
    const root = setupManaged()
    write(root, 'nodes/t.md', '---\nname: t\n---\n\nt\n')
    // 非规范路径：系统认的资产路径是 nodes/A.md，HEAD 里只有 nodes/A.MD
    write(root, 'nodes/A.MD', '---\nname: A\nreference: [{ type: nodes, name: wrong }]\n---\n\n[[`nodes/t.md`]]\n')
    commitAll(root, 'baseline: uppercase extension')

    const report = referenceInit(root)
    const a = report.results.find((item) => item.kind === 'nodes' && item.name === 'A')!
    expect(a.action).toBe('queued')
    const entry = listQueue(root, 'pending').find((candidate) => candidate.name === 'A')!
    // headAssetRef(nodes/A) 看的是 nodes/A.md（不存在）→ create + baseRef=absent；
    // 若把 A.MD 的 blob 当 baseRef，条目会被判 stale 且永远无法通过。
    expect(entry.source).toBe('create')
    expect(entry.stale).toBe(false)
    expect(approveEntry(root, 'nodes', 'A', a.timestamp!).success).toBe(true)
  })

  it('P2-6：dirty 已跟踪资产的未提交正文改动不参与（以 HEAD 为准，不因新增链接而误入队）', () => {
    const root = setupManaged()
    write(root, 'nodes/target.md', '---\nname: target\n---\n\nt\n')
    write(root, 'nodes/other.md', '---\nname: other\n---\n\no\n')
    // 已托管且线上已一致：正文引用 target，声明也是 target
    write(root, 'nodes/a.md', '---\nname: a\nreference: [{ type: nodes, name: target }]\n---\n\n[[`nodes/target.md`]]\n')
    commitAll(root, 'baseline')
    // 只在工作区把 a 改成多引用一个未提交的 other：旧实现用磁盘正文会判不一致而误入队；
    // 新实现以 HEAD 为底稿，重写后与线上完全一致 → up-to-date（dirty 改动不入队）。
    write(
      root,
      'nodes/a.md',
      '---\nname: a\nreference: [{ type: nodes, name: target }]\n---\n\n[[`nodes/target.md`]] [[`nodes/other.md`]]\n',
    )
    const report = referenceInit(root)
    expect(report.results.find((item) => item.kind === 'nodes' && item.name === 'a')!.action).toBe('up-to-date')
    expect(listQueue(root, 'pending').some((entry) => entry.name === 'a')).toBe(false)
  })

  // R2-P1-1：裸名解析的名称索引必须是 HEAD（tracked）∪ 磁盘（HEAD 不存在的新资产）。
  // dirty 删掉 HEAD 里的同名 workflow 后，[[same]] 仍应判歧义 failed，绝不能解析成 skills/same。
  it('R2-P1-1：dirty 删除同名 workflow 后 [[same]] 仍按 HEAD 判歧义 failed', () => {
    const root = setupManaged()
    write(root, 'nodes/t.md', '---\nname: t\n---\n\nt\n')
    write(root, 'skills/same/SKILL.md', '---\nname: same\n---\n\nskill same\n')
    write(root, 'workflows/same/WORKFLOW.md', '---\nname: same\n---\n\nwf same\n')
    write(root, 'nodes/a.md', '---\nname: a\n---\n\n[[same]]\n')
    commitAll(root, 'baseline: skill and workflow share the same bare name')

    // 仅从工作区删除 HEAD 里的 workflow 主文档（dirty，未提交）
    fs.rmSync(path.join(root, '.ocean', 'workflows', 'same', 'WORKFLOW.md'))

    const report = referenceInit(root)
    const a = report.results.find((item) => item.kind === 'nodes' && item.name === 'a')!
    expect(a.action).toBe('failed')
    expect(a.reason).toMatch(/歧义/)
    // 关键断言：不得把 [[same]] 解析成磁盘上唯一剩下的 skills/same 并入队
    expect(listQueue(root, 'pending').some((entry) => entry.kind === 'nodes' && entry.name === 'a')).toBe(false)
    // dirty 删除的主文档仍按 HEAD 参与处理：t / a / skills/same / workflows/same
    expect(report.total).toBe(4)
  })

  // R2-P2-1：资产枚举 = HEAD ∪ 磁盘新增；HEAD 有、工作区删掉的主文档不能静默缺席。
  it('R2-P2-1：dirty 删除 tracked 主文档仍以 HEAD 底稿处理（total 不丢项）', () => {
    const root = setupManaged()
    write(root, 'nodes/target.md', '---\nname: target\n---\n\nt\n')
    write(root, 'nodes/a.md', '---\nname: a\n---\n\n[[`nodes/target.md`]]\n')
    commitAll(root, 'baseline')
    fs.rmSync(path.join(root, '.ocean', 'nodes', 'a.md'))

    const report = referenceInit(root)
    expect(report.total).toBe(2)
    const a = report.results.find((item) => item.kind === 'nodes' && item.name === 'a')!
    expect(a.action).toBe('queued')
    expect(listQueue(root, 'pending').some((entry) => entry.kind === 'nodes' && entry.name === 'a')).toBe(true)
  })

  // R2-P2-2：归一化 key 冲突必须逐条 failed（带原因），不能静默省略后出现的那一个。
  it('R2-P2-2：nodes/a.md 与 nodes/a .md 归一化冲突逐条 failed，total = 处理 + failed', () => {
    const root = setupManaged()
    write(root, 'nodes/t.md', '---\nname: t\n---\n\nt\n')
    write(root, 'nodes/a.md', '---\nname: a\n---\n\na\n')
    write(root, 'nodes/a .md', '---\nname: a\n---\n\na\n')

    const report = referenceInit(root)
    expect(report.total).toBe(3)
    expect(report.counts).toEqual({ upToDate: 1, queued: 0, pendingExists: 0, failed: 2 })
    const failed = report.results.filter((item) => item.action === 'failed')
    expect(failed.map((item) => item.name).sort()).toEqual(['a', 'a '])
    for (const item of failed) {
      expect(item.reason).toMatch(/归一化冲突/)
      // 冲突文案必须把两个真实路径都列出来，不能出现空描述
      expect(item.reason).toContain('nodes/a.md')
      expect(item.reason).toContain('nodes/a .md')
    }
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })

  it('R2-P2-2：目录型 skills/s 与 skills/s / 归一化冲突同样逐条 failed', () => {
    const root = setupManaged()
    write(root, 'skills/s/SKILL.md', '---\nname: s\n---\n\ns\n')
    write(root, 'skills/s /SKILL.md', '---\nname: s\n---\n\ns\n')

    const report = referenceInit(root)
    expect(report.total).toBe(2)
    expect(report.counts.failed).toBe(2)
    expect(report.results.map((item) => item.name).sort()).toEqual(['s', 's '])
    expect(report.results.every((item) => /归一化冲突/.test(item.reason ?? ''))).toBe(true)
  })

  // R2-P2-3：HEAD 固定两次 git 调用（ls-tree -r + cat-file --batch），pending 只读队列元数据。
  // 20 个资产时旧实现是 60+/20+ 次 git 调用，这里用包装 git 计数把线性增长钉死。
  it('R2-P2-3：HEAD 批量读取 + pending 元数据快路径（git 调用保持常数级）', () => {
    const root = setupManaged()
    write(root, 'nodes/target.md', '---\nname: target\n---\n\nt\n')
    for (let i = 1; i <= 20; i += 1) {
      write(root, `nodes/n${i}.md`, `---\nname: n${i}\n---\n\n[[\`nodes/target.md\`]]\n`)
    }
    commitAll(root, 'baseline: 20 assets')

    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-gitwrap-'))
    roots.push(bin)
    const log = path.join(bin, 'log')
    const realGit = spawnSync('/bin/zsh', ['-c', 'command -v git'], { encoding: 'utf-8' }).stdout.trim()
    expect(realGit.startsWith('/')).toBe(true)
    const wrapper = path.join(bin, 'git')
    fs.writeFileSync(wrapper, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${realGit}' "$@"\n`)
    fs.chmodSync(wrapper, 0o755)
    const calls = (): number =>
      fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean).length : 0

    const oldPath = process.env.PATH
    let first: ReturnType<typeof referenceInit>
    let second: ReturnType<typeof referenceInit>
    let firstCalls = 0
    let secondCalls = 0
    try {
      process.env.PATH = `${bin}:${oldPath}`
      first = referenceInit(root)
      firstCalls = calls()
      fs.writeFileSync(log, '')
      second = referenceInit(root)
      secondCalls = calls()
    } finally {
      process.env.PATH = oldPath
    }

    expect(first.counts.queued).toBe(20)
    expect(second.counts.pendingExists).toBe(20)
    // 常数级：managed 探测 + HEAD 探测 + ls-tree + cat-file（没有逐资产的 git show/rev-parse）
    expect(firstCalls).toBeLessThanOrEqual(10)
    expect(secondCalls).toBeLessThanOrEqual(10)
  })
})
