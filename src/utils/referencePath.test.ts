import { describe, expect, it } from 'vitest'
import { buildReferencePath } from './referencePath'

describe('buildReferencePath', () => {
  it('库引用为去点目录形式', () => {
    expect(buildReferencePath('nodes', '', true)).toBe('nodes/')
    expect(buildReferencePath('knowledges', '', true)).toBe('knowledges/')
    expect(buildReferencePath('agents', '', true)).toBe('agents/')
  })

  it('文件引用为去点路径', () => {
    expect(buildReferencePath('nodes', '代码审核', false)).toBe('nodes/代码审核.md')
    expect(buildReferencePath('knowledges', 'ocean/api', false)).toBe('knowledges/ocean/api.md')
    expect(buildReferencePath('agents', 'code-base-search', false)).toBe('agents/code-base-search.md')
  })

  it('codebases 目录形式带尾斜杠', () => {
    expect(buildReferencePath('codebases', 'repo', false)).toBe('codebases/repo/')
  })

  it('技能和工作流保持既有 buildReferencePath 规则，不追加主文件名', () => {
    // 本轮只调整 useReferenceItems 的插入 path；buildReferencePath 明确保持不动。
    expect(buildReferencePath('skills', 'ocean-cli', false)).toBe('skills/ocean-cli.md')
    expect(buildReferencePath('workflows', 'standard-task-pipeline', false)).toBe('workflows/standard-task-pipeline.md')
    expect(buildReferencePath('skills', 'ocean-cli', false)).not.toContain('SKILL.md')
    expect(buildReferencePath('workflows', 'standard-task-pipeline', false)).not.toContain('WORKFLOW.md')
  })

  it('不含任何点前缀', () => {
    const cases = [
      buildReferencePath('nodes', 'x', false),
      buildReferencePath('knowledges', 'x', true),
      buildReferencePath('codebases', 'x', false),
    ]
    for (const p of cases) expect(p.startsWith('.')).toBe(false)
  })

  it('覆盖全部七类资产', () => {
    const kinds = ['agents', 'nodes', 'workflows', 'resources', 'knowledges', 'skills', 'codebases'] as const
    for (const kind of kinds) {
      expect(buildReferencePath(kind, 'x', true)).toBe(`${kind}/`)
      expect(buildReferencePath(kind, 'x', false).startsWith(`${kind}/`)).toBe(true)
    }
  })
})
