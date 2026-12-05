import { describe, expect, it } from 'vitest'
import { generateWorkflowMdContent } from './workflow-generator'
import { parseWorkflowMd } from './storage'

const nodes = [
  { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
  { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
] as never[]
const edges = [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }] as never[]

const frontmatterLines = (md: string): string[] => {
  const m = md.match(/^---\n([\s\S]*?)\n---\n/)
  if (!m) throw new Error('WORKFLOW.md 缺少 frontmatter')
  return m[1].split('\n')
}

describe('generateWorkflowMdContent：稳定 id', () => {
  it('有 id：frontmatter 按 type → id → name 写入，parseWorkflowMd 读回同一个 id', () => {
    const md = generateWorkflowMdContent({ id: 'wf-1', name: 'demo', description: '说明' }, nodes, edges)
    expect(frontmatterLines(md).slice(0, 3)).toEqual(['type: workflow', 'id: wf-1', 'name: demo'])
    expect(parseWorkflowMd(md).id).toBe('wf-1')
  })

  it('无 id：生成 wf- 前缀 id 并回写到传入对象（同一次保存里 md 与内存一致）', () => {
    const workflow: Record<string, any> = { name: 'demo' }
    const md = generateWorkflowMdContent(workflow, nodes, edges)
    expect(workflow.id).toMatch(/^wf-\d+$/)
    expect(frontmatterLines(md)).toContain(`id: ${workflow.id}`)
    expect(parseWorkflowMd(md).id).toBe(workflow.id)
  })

  it('同一对象再次保存：id 不变（不重新生成）', () => {
    const workflow: Record<string, any> = { name: 'demo' }
    generateWorkflowMdContent(workflow, nodes, edges)
    const first = workflow.id
    const md = generateWorkflowMdContent(workflow, nodes, edges)
    expect(workflow.id).toBe(first)
    expect(parseWorkflowMd(md).id).toBe(first)
  })

  it('旧格式 md（无 id: 字段）解析时退化为 name', () => {
    const legacy = '---\ntype: workflow\nname: legacy\n---\n\n# legacy\n'
    expect(parseWorkflowMd(legacy).id).toBe('legacy')
  })
})