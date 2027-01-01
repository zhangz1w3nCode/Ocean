import { describe, expect, it } from 'vitest'
import {
  diffReferenceSets,
  parseAssetReferences,
  parseAssetReferencesDetailed,
  readDeclaredReferences,
  renderReferenceFrontmatter,
  rewriteAssetReferences,
  validateAssetReferences,
  type AssetReference,
} from '../reference'
import type { AssetKind } from '../review-paths'

const refs = (value: ReturnType<typeof parseAssetReferences>): AssetReference[] =>
  value.map(({ type, name, relation }) => ({ type, name, ...(relation ? { relation } : {}) }))

describe('reference parser', () => {
  it('解析六类资产路径，目录型取目录名，知识保留相对路径', () => {
    const body = [
      '[[`nodes/n.md`]]',
      '[[`resources/r.md`]]',
      '[[`agents/a.md`]]',
      '[[`skills/s/SKILL.md`]]',
      '[[`workflows/w/WORKFLOW.md`]]',
      '[[`knowledges/domain/k.md`]]',
    ].join('\n')
    expect(refs(parseAssetReferences('nodes', body))).toEqual([
      { type: 'nodes', name: 'n' },
      { type: 'resources', name: 'r' },
      { type: 'agents', name: 'a' },
      { type: 'skills', name: 's' },
      { type: 'workflows', name: 'w' },
      { type: 'knowledges', name: 'domain/k' },
    ])
  })

  it('支持带 label 与不带 label；library/codebase 进入 ignored，@ 裸反引号不进入索引', () => {
    const body = [
      '[[`nodes/a.md`]]',
      '[[`nodes/b.md`|依赖]]',
      '[[`skills/s`|调用技能]]',
      '`nodes/not-a-reference.md`',
      '[[nodes/not-a-reference-either.md]]',
      '[[`skills/`]]',
      '[[`nodes/`]]',
      '[[`codebases/repo/`]]',
      '[[`knowledges/INDEX.md`]]',
    ].join('\n')
    const report = parseAssetReferencesDetailed('nodes', body)
    expect(refs(report.references)).toEqual([
      { type: 'nodes', name: 'a' },
      { type: 'nodes', name: 'b', relation: '依赖' },
      { type: 'skills', name: 's', relation: '调用技能' },
    ])
    expect(report.ignored).toEqual([
      { raw: 'skills/', reason: 'library' },
      { raw: 'nodes/', reason: 'library' },
      { raw: 'codebases/repo/', reason: 'codebase' },
      { raw: 'knowledges/INDEX.md', reason: 'index' },
    ])
    expect(report.unresolved).toEqual([
      { raw: 'nodes/not-a-reference-either.md', reason: 'invalid-path' },
    ])
  })

  it('目录型资产的旧 .md 写法归一为资产名 x', () => {
    expect(refs(parseAssetReferences('nodes', '[[`skills/legacy.md`]] [[`workflows/flow.md`]]'))).toEqual([
      { type: 'skills', name: 'legacy' },
      { type: 'workflows', name: 'flow' },
    ])
  })

  it('归一旧前缀 .knowledges/.pi/agents/.claude/skills/.workflows', () => {
    const body = [
      '[[`.knowledges/domain/k.md`]]',
      '[[`.pi/agents/a.md`]]',
      '[[`.claude/skills/s/SKILL.md`]]',
      '[[`.workflows/w/WORKFLOW.md`]]',
    ].join('\n')
    expect(refs(parseAssetReferences('nodes', body))).toEqual([
      { type: 'knowledges', name: 'domain/k' },
      { type: 'agents', name: 'a' },
      { type: 'skills', name: 's' },
      { type: 'workflows', name: 'w' },
    ])
  })

  it('路径式 .kind/<name> 对六类 kind 一致生效（带不带 .md 均可）', () => {
    const cases: Array<{ kind: AssetKind; noMd: string; withMd: string; expected: AssetReference }> = [
      { kind: 'nodes', noMd: '.nodes/a', withMd: '.nodes/a.md', expected: { type: 'nodes', name: 'a' } },
      { kind: 'resources', noMd: '.resources/r', withMd: '.resources/r.md', expected: { type: 'resources', name: 'r' } },
      { kind: 'agents', noMd: '.agents/g', withMd: '.agents/g.md', expected: { type: 'agents', name: 'g' } },
      { kind: 'knowledges', noMd: '.knowledges/k', withMd: '.knowledges/k.md', expected: { type: 'knowledges', name: 'k' } },
      { kind: 'skills', noMd: '.skills/s', withMd: '.skills/s.md', expected: { type: 'skills', name: 's' } },
      { kind: 'workflows', noMd: '.workflows/w', withMd: '.workflows/w.md', expected: { type: 'workflows', name: 'w' } },
    ]
    for (const item of cases) {
      for (const form of [item.noMd, item.withMd]) {
        const report = parseAssetReferencesDetailed('nodes', '[[' + '`' + form + '`' + ']]')
        expect(report.references, `${item.kind} 路径式 ${form}`).toEqual([item.expected])
        expect(report.ignored, `${item.kind} 路径式 ${form}`).toEqual([])
        expect(report.unresolved, `${item.kind} 路径式 ${form}`).toEqual([])
      }
    }
  })

  it('省略前导点的复数路径 kind/<name> 也支持不带扩展名', () => {
    const cases: Array<[string, AssetReference]> = [
      ['[[`nodes/a`]]', { type: 'nodes', name: 'a' }],
      ['[[`resources/r`]]', { type: 'resources', name: 'r' }],
      ['[[`agents/g`]]', { type: 'agents', name: 'g' }],
      ['[[`knowledges/k`]]', { type: 'knowledges', name: 'k' }],
      ['[[`skills/s`]]', { type: 'skills', name: 's' }],
      ['[[`workflows/w`]]', { type: 'workflows', name: 'w' }],
    ]
    for (const [body, expected] of cases) {
      expect(parseAssetReferences('nodes', body), body).toEqual([expected])
    }
  })

  it('裸名仅对技能/流程生效；其余 kind 的裸名进入 unresolved 而非静默丢弃', () => {
    expect(parseAssetReferences('nodes', '[[foo]]', { skills: ['foo'], workflows: [] })).toEqual([{ type: 'skills', name: 'foo' }])
    expect(parseAssetReferences('nodes', '[[foo]]', { skills: [], workflows: ['foo'] })).toEqual([{ type: 'workflows', name: 'foo' }])
    const report = parseAssetReferencesDetailed('nodes', '[[foo]]', { skills: [], workflows: [] })
    expect(report.references).toEqual([])
    expect(report.unresolved).toEqual([{ raw: 'foo', reason: 'unknown-bare-name' }])
  })

  it('workflow 的 flow.json 全局节点支持旧 .nodes/ 前缀（带不带 .md）', () => {
    const flowJson = JSON.stringify({
      nodes: [
        { type: 'business', data: { nodeRefPath: '.nodes/a.md' } },
        { type: 'business', data: { nodeRefPath: '.nodes/b' } },
        { type: 'local', data: { nodeRefPath: 'workflows/w/nodes/local.md' } },
      ],
    })
    const report = parseAssetReferencesDetailed('workflows', '', { name: 'w', flowJson })
    expect(report.references).toEqual([
      { type: 'nodes', name: 'a' },
      { type: 'nodes', name: 'b' },
    ])
  })

  it('workflow 局部节点（type local / business+isLocal）不产生伪全局边，全局 business 照常', () => {
    const flowJson = JSON.stringify({
      nodes: [
        { id: 'g', type: 'business', data: { nodeRefPath: '.nodes/global.md' } },
        // 四种局部输入：type=local、business+isLocal，以及 nodes/ 与 .nodes/ 两种路径写法。
        { id: 'l1', type: 'local', data: { nodeRefPath: 'nodes/local.md' } },
        { id: 'l2', type: 'local', data: { nodeRefPath: '.nodes/local.md' } },
        { id: 'l3', type: 'business', data: { isLocal: true, nodeRefPath: 'nodes/local.md' } },
        { id: 'l4', type: 'business', data: { isLocal: true, nodeRefPath: '.nodes/local.md' } },
        // 非 business 的全局类型即使残留 nodeRefPath 也不进入引用图。
        { id: 'p', type: 'process', data: { nodeRefPath: 'nodes/process.md' } },
      ],
    })
    const report = parseAssetReferencesDetailed('workflows', '', { name: 'w', flowJson })
    expect(report.references).toEqual([{ type: 'nodes', name: 'global' }])
    expect(report.unresolved).toEqual([])
    expect(report.ignored).toEqual([
      { raw: 'nodes/local.md', reason: 'local-workflow-node' },
      { raw: '.nodes/local.md', reason: 'local-workflow-node' },
      { raw: 'nodes/process.md', reason: 'non-asset' },
    ])
  })

  it('同一未解析链接仅因 relation 不同不产生重复 warning', () => {
    const report = parseAssetReferencesDetailed('nodes', '[[unknown]] [[unknown|r1]]')
    expect(report.references).toEqual([])
    expect(report.unresolved).toEqual([{ raw: 'unknown', reason: 'unknown-bare-name' }])
  })

  it('裸名字先查技能再查工作流；同名歧义不进入 reference 而进入 unresolved', () => {
    const report = parseAssetReferencesDetailed('nodes', '[[同名]] [[只有流程]] [[未知]]', {
      skills: ['同名'],
      workflows: ['同名', '只有流程'],
    })
    expect(refs(report.references)).toEqual([
      { type: 'workflows', name: '只有流程' },
    ])
    expect(report.unresolved).toEqual([
      {
        raw: '同名',
        reason: 'ambiguous-bare-name',
        candidates: [
          { type: 'skills', name: '同名' },
          { type: 'workflows', name: '同名' },
        ],
      },
      { raw: '未知', reason: 'unknown-bare-name' },
    ])
  })

  it('路径式 .kind/<name> 的悬空目标仍照常产生引用（dangling 交给 doctor，不在解析期丢弃）', () => {
    expect(parseAssetReferences('nodes', '[[`.nodes/missing`]] [[`.agents/ghost.md`]]')).toEqual([
      { type: 'nodes', name: 'missing' },
      { type: 'agents', name: 'ghost' },
    ])
  })

  it('可解析的路径即使目标不存在也照常产生引用', () => {
    expect(refs(parseAssetReferences('nodes', '[[`nodes/missing.md`]]'))).toEqual([
      { type: 'nodes', name: 'missing' },
    ])
  })

  it('局部节点路径进入 ignored，而不是 workflow 自身引用', () => {
    const report = parseAssetReferencesDetailed('workflows', '[[`workflows/w/nodes/local.md`]]')
    expect(report.references).toEqual([])
    expect(report.ignored).toEqual([
      {
        raw: 'workflows/w/nodes/local.md',
        reason: 'local-workflow-node',
      },
    ])
  })

  it('空引用删除字段，缺失字段与空集合校验等价', () => {
    const content = '---\nname: n\n---\n\n正文\n'
    expect(validateAssetReferences(content, []).valid).toBe(true)
    expect(renderReferenceFrontmatter(content, [])).toBe(content)
    const withEmpty = '---\nname: n\nreference: []\n---\n\n正文\n'
    expect(renderReferenceFrontmatter(withEmpty, [])).toBe('---\nname: n\n---\n\n正文\n')
  })

  it('歧义裸引用重算后不写 reference，也不报错', () => {
    const rewritten = rewriteAssetReferences({
      kind: 'nodes',
      name: 'n',
      content: '---\nname: n\nreference: [{ type: skills, name: same }]\n---\n\n[[same]]\n',
      knownSkills: ['same'],
      knownWorkflows: ['same'],
    })
    expect(rewritten.error).toBeUndefined()
    expect(rewritten.references).toEqual([])
    expect(rewritten.content).not.toContain('reference:')
    expect(rewritten.unresolved).toEqual([
      {
        raw: 'same',
        reason: 'ambiguous-bare-name',
        candidates: [
          { type: 'skills', name: 'same' },
          { type: 'workflows', name: 'same' },
        ],
      },
    ])
  })

  it('悬空目标是可解析引用，照常写入 reference', () => {
    const rewritten = rewriteAssetReferences({
      kind: 'nodes',
      name: 'n',
      content: '---\nname: n\n---\n\n[[`nodes/missing.md`]]\n',
    })
    expect(rewritten.error).toBeUndefined()
    expect(rewritten.content).toContain('reference: [{ type: nodes, name: missing }]')
    expect(rewritten.references).toEqual([{ type: 'nodes', name: 'missing' }])
  })

  it('无前导分类的裸名字不再被误判为技能', () => {
    expect(parseAssetReferences('nodes', '[[unknown]]', {
      skills: ['known'],
      workflows: [],
    })).toEqual([])
  })

  it('parseDocument 读取重复 key 前已由重复字段闸门拦截', () => {
    const duplicated = '---\nreference: []\nreference: []\n---\n\n正文\n'
    expect(readDeclaredReferences(duplicated).error).toContain('重复')
  })

  it('flow mapping 中合法 type/name 的悬空引用可以读回', () => {
    const rendered = renderReferenceFrontmatter('---\nname: n\n---\n\n正文\n', [
      { type: 'skills', name: 'missing' },
    ])
    expect(readDeclaredReferences(rendered).references).toEqual([
      { type: 'skills', name: 'missing' },
    ])
  })

  it('保留旧的 relation 自由文本行为', () => {
    const parsed = parseAssetReferences('nodes', '[[`nodes/a.md`|任意 标签, 不推断]]')
    expect(parsed[0].relation).toBe('任意 标签, 不推断')
  })

  it('relation 可以包含单个 ]', () => {
    const report = parseAssetReferencesDetailed('nodes', '[[`nodes/a.md`|依赖]强]]')
    expect(refs(report.references)).toEqual([
      { type: 'nodes', name: 'a', relation: '依赖]强' },
    ])
    expect(report.unresolved).toEqual([])
  })

  it('relation 含连续 ]] 时进入 unresolved 和 diagnostics，不静默截断', () => {
    const content = '[[`nodes/a.md`|依赖]]强]]'
    const report = parseAssetReferencesDetailed('nodes', content)
    expect(report.references).toEqual([])
    expect(report.unresolved).toEqual([
      { raw: content, reason: 'malformed-wikilink' },
    ])
    expect(report.diagnostics).toContainEqual(expect.objectContaining({
      code: 'malformed-wikilink',
      severity: 'warning',
    }))
    const starts = (content.match(/\[\[/g) || []).length
    expect(report.references.length + report.ignored.length + report.unresolved.length).toBe(starts)
  })

  it('未闭合的 [[ 由补偿扫描进入 unresolved', () => {
    const content = '[[`nodes/a.md`]] 后文 [[`nodes/b.md`'
    const report = parseAssetReferencesDetailed('nodes', content)
    expect(refs(report.references)).toEqual([{ type: 'nodes', name: 'a' }])
    expect(report.unresolved).toEqual([
      { raw: '[[`nodes/b.md`', reason: 'malformed-wikilink' },
    ])
  })

  it('同名歧义候选顺序保持技能、工作流', () => {
    const report = parseAssetReferencesDetailed('nodes', '[[same]]', {
      skills: ['same'],
      workflows: ['same'],
    })
    expect(report.unresolved[0].candidates).toEqual([
      { type: 'skills', name: 'same' },
      { type: 'workflows', name: 'same' },
    ])
  })

  it('工作流只取 flow.json 全局节点；节点表、局部节点、流程文本和其它类型不计入', () => {
    const content = [
      '---',
      'name: w',
      '---',
      '',
      '[[`skills/s`]]',
      '',
      '## 节点',
      '',
      '| 节点名称 | 执行内容 |',
      '|----------|----------|',
      '| 表格独有 | `nodes/table-only.md` |',
      '| R | `resources/r.md` |',
      '| 局部 | `workflows/w/nodes/local.md` |',
      '| 过程 | `做一件普通的事` |',
    ].join('\n')
    const flowJson = JSON.stringify({
      nodes: [
        { type: 'business', data: { nodeRefPath: 'nodes/a.md' } },
        { type: 'local', data: { nodeRefPath: 'workflows/w/nodes/local.md' } },
        { type: 'business', data: { nodeRefPath: 'resources/r.md' } },
        { type: 'process', data: { label: '流程文本', content: 'nodes/process-text.md' } },
      ],
    })
    const report = parseAssetReferencesDetailed('workflows', content, { name: 'w', flowJson })
    expect(refs(report.references)).toEqual([
      { type: 'skills', name: 's' },
      { type: 'nodes', name: 'a' },
    ])
    expect(report.ignored).toEqual([
      { raw: 'workflows/w/nodes/local.md', reason: 'local-workflow-node' },
      { raw: 'resources/r.md', reason: 'non-asset' },
    ])
  })

  it('只有 WORKFLOW.md 节点表、没有 flow.json 全局节点时不产生工作流引用', () => {
    const content = [
      '## 节点',
      '',
      '| 节点名称 | 执行内容 |',
      '|----------|----------|',
      '| 表格节点 | `nodes/table-only.md` |',
      '| 表格资源 | `resources/table-only.md` |',
    ].join('\n')
    expect(parseAssetReferences('workflows', content, {
      name: 'w',
      flowJson: '{"nodes":[]}',
    })).toEqual([])
  })
})

describe('reference frontmatter and validation', () => {
  it('渲染/覆盖 reference 时保留其它字段与正文，无引用时不制造空 frontmatter', () => {
    const raw = '---\nname: n\n# keep comment\ndescription: d\n---\n\n正文\n'
    const rendered = renderReferenceFrontmatter(raw, [
      { type: 'nodes', name: 'a', relation: '依赖' },
      { type: 'skills', name: 's' },
    ])
    expect(rendered).toContain('# keep comment')
    expect(rendered).toContain('description: d')
    expect(rendered.endsWith('正文\n')).toBe(true)
    expect(readDeclaredReferences(rendered).references).toEqual([
      { type: 'nodes', name: 'a', relation: '依赖' },
      { type: 'skills', name: 's' },
    ])
    expect(renderReferenceFrontmatter('# no frontmatter\n', [])).toBe('# no frontmatter\n')
    expect(renderReferenceFrontmatter(rendered, [])).not.toContain('reference:')
  })

  it('workflow 的 flow.json 旧 .nodes/ 前缀在保存重写时写入 node reference', () => {
    const rewritten = rewriteAssetReferences({
      kind: 'workflows',
      name: 'w',
      content: '---\nname: w\n---\n\n正文\n',
      flowJson: JSON.stringify({
        nodes: [
          { type: 'business', data: { nodeRefPath: '.nodes/a.md' } },
          { type: 'business', data: { nodeRefPath: '.nodes/b' } },
        ],
      }),
    })
    expect(rewritten.error).toBeUndefined()
    expect(rewritten.references).toEqual([
      { type: 'nodes', name: 'a' },
      { type: 'nodes', name: 'b' },
    ])
    expect(rewritten.content).toContain('reference: [{ type: nodes, name: a }, { type: nodes, name: b }]')
  })

  it('flow mapping 中的逗号、括号等字符会安全引用并能原样读回', () => {
    const rendered = renderReferenceFrontmatter('---\nname: n\n---\n\n正文\n', [
      { type: 'nodes', name: 'a,b', relation: '依赖,强 [P1]' },
    ])
    expect(readDeclaredReferences(rendered).references).toEqual([
      { type: 'nodes', name: 'a,b', relation: '依赖,强 [P1]' },
    ])
  })

  it('忽略 fenced code block 中的示例引用', () => {
    const content = [
      '```md',
      '[[`nodes/inside-code.md`]]',
      '```',
      '[[`nodes/real.md`]]',
    ].join('\n')
    expect(refs(parseAssetReferences('nodes', content))).toEqual([{ type: 'nodes', name: 'real' }])
  })

  it('重复 reference 顶层字段视为非法，重新生成时全部清理后只写一份', () => {
    const duplicated = [
      '---',
      'name: n',
      'reference: [{ type: nodes, name: stale1 }]',
      'reference: [{ type: nodes, name: stale2 }]',
      '---',
      '',
      '[[`nodes/real.md`]]',
    ].join('\n')
    expect(readDeclaredReferences(duplicated).error).toContain('重复')
    const rendered = renderReferenceFrontmatter(duplicated, [{ type: 'nodes', name: 'real' }])
    expect(rendered.match(/^reference:/gm)).toHaveLength(1)
    expect(readDeclaredReferences(rendered).references).toEqual([{ type: 'nodes', name: 'real' }])
  })

  it('缺一条、多一条都失败，relation 不同不算错', () => {
    const declared = renderReferenceFrontmatter(
      '---\nname: n\n---\n\n正文\n',
      [{ type: 'nodes', name: 'a', relation: '声明标签' }, { type: 'nodes', name: 'extra' }],
    )
    expect(validateAssetReferences(declared, [
      { type: 'nodes', name: 'a', relation: '正文标签' },
      { type: 'nodes', name: 'missing' },
    ])).toMatchObject({
      valid: false,
      missing: [{ type: 'nodes', name: 'missing' }],
      extra: [{ type: 'nodes', name: 'extra' }],
    })

    const sameSet = renderReferenceFrontmatter(
      '---\nname: n\n---\n\n正文\n',
      [{ type: 'nodes', name: 'a', relation: '声明标签' }],
    )
    expect(validateAssetReferences(sameSet, [{ type: 'nodes', name: 'a', relation: '正文标签' }]).valid).toBe(true)
  })

  it('差集按 type+name 集合计算，重复项不制造多余差异', () => {
    expect(diffReferenceSets(
      [{ type: 'nodes', name: 'a' }, { type: 'nodes', name: 'a', relation: 'x' }],
      [{ type: 'nodes', name: 'a', relation: 'y' }],
    )).toEqual({ missing: [], extra: [] })
  })

  it('从正文重算生成稳定 reference；损坏 flow.json 返回结构化错误', () => {
    const rewritten = rewriteAssetReferences({
      kind: 'nodes',
      name: 'n',
      content: '---\nname: n\nreference: [{ type: nodes, name: old }]\n---\n\n[[`nodes/a.md`|依赖]]\n',
    })
    expect(rewritten.error).toBeUndefined()
    expect(rewritten.content).toContain('reference: [{ type: nodes, name: a, relation: 依赖 }]')
    expect(rewritten.validation.valid).toBe(true)

    const badWorkflow = rewriteAssetReferences({
      kind: 'workflows',
      name: 'w',
      content: '---\nname: w\n---\n\n## 节点\n\n| 节点名称 | 执行内容 |\n|---|---|\n| A | `nodes/a.md` |\n',
      flowJson: '{broken',
    })
    expect(badWorkflow.error).toContain('flow.json')
    expect(badWorkflow.diagnostics[0].code).toBe('invalid-flow-json')
  })
})
