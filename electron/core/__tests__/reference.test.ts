import { describe, expect, it } from 'vitest'
import {
  diffReferenceSets,
  parseAssetReferences,
  readDeclaredReferences,
  renderReferenceFrontmatter,
  rewriteAssetReferences,
  validateAssetReferences,
  type AssetReference,
} from '../reference'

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

  it('支持带 label 与不带 label，反引号外的 library/codebase 和 @ 裸反引号不进入索引', () => {
    const body = [
      '[[`nodes/a.md`]]',
      '[[`nodes/b.md`|依赖]]',
      '[[`skills/s`|调用技能]]',
      '`nodes/not-a-reference.md`',
      '[[nodes/not-a-reference-either.md]]',
      '[[`skills/`]]',
      '[[`codebases/repo/`]]',
    ].join('\n')
    expect(refs(parseAssetReferences('nodes', body))).toEqual([
      { type: 'nodes', name: 'a' },
      { type: 'nodes', name: 'b', relation: '依赖' },
      { type: 'skills', name: 's', relation: '调用技能' },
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

  it('裸名字先查技能再查工作流，同名时标记 ambiguous 且技能胜出', () => {
    const parsed = parseAssetReferences('nodes', '[[同名]] [[只有流程]] [[未知]]', {
      skills: ['同名'],
      workflows: ['同名', '只有流程'],
    })
    expect(refs(parsed)).toEqual([
      { type: 'skills', name: '同名' },
      { type: 'workflows', name: '只有流程' },
    ])
    expect(parsed[0]).toMatchObject({
      ambiguous: true,
      alternatives: [
        { type: 'skills', name: '同名' },
        { type: 'workflows', name: '同名' },
      ],
    })
  })

  it('工作流节点表 + flow.json 取并集，局部节点不计入', () => {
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
      '| A | `nodes/a.md` |',
      '| R | `resources/r.md` |',
      '| 局部 | `workflows/w/nodes/local.md` |',
      '| 过程 | `做一件普通的事` |',
    ].join('\n')
    const flowJson = JSON.stringify({
      nodes: [
        { type: 'business', data: { nodeRefPath: 'nodes/a.md' } },
        { type: 'local', data: { nodeRefPath: 'workflows/w/nodes/local.md' } },
      ],
    })
    expect(refs(parseAssetReferences('workflows', content, { name: 'w', flowJson }))).toEqual([
      { type: 'skills', name: 's' },
      { type: 'nodes', name: 'a' },
      { type: 'resources', name: 'r' },
    ])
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
