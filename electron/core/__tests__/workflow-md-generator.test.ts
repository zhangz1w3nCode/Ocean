import { describe, expect, it } from 'vitest'
import { generateWorkflowMd } from '../workflow-md-generator'

const nodes = [
  { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
  { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
]
const edges = [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }]

const frontmatterLines = (md: string): string[] => {
  const m = md.match(/^---\n([\s\S]*?)\n---\n/)
  if (!m) throw new Error('WORKFLOW.md 缺少 frontmatter')
  return m[1].split('\n')
}

describe('electron generateWorkflowMd：稳定 id', () => {
  it('有 id：frontmatter 按 type → id → name 写入', () => {
    const md = generateWorkflowMd({ id: 'wf-1', name: 'demo', description: '说明' }, nodes, edges)
    expect(frontmatterLines(md).slice(0, 3)).toEqual(['type: workflow', 'id: wf-1', 'name: demo'])
  })

  it('无 id：生成 wf- 前缀 id 并回写到传入对象', () => {
    const workflow: Record<string, any> = { name: 'demo' }
    const md = generateWorkflowMd(workflow, nodes, edges)
    expect(workflow.id).toMatch(/^wf-\d+$/)
    expect(frontmatterLines(md)).toContain(`id: ${workflow.id}`)
  })

  it('同一对象再次生成：id 不变', () => {
    const workflow: Record<string, any> = { name: 'demo' }
    generateWorkflowMd(workflow, nodes, edges)
    const first = workflow.id
    expect(frontmatterLines(generateWorkflowMd(workflow, nodes, edges))).toContain(`id: ${first}`)
    expect(workflow.id).toBe(first)
  })
})