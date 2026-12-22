import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as wf from '../workflow'

/**
 * P2-24：旧单文件工作流（.ocean/workflows/<name>.md）检测与迁移。
 * 迁移必须无损：md 原样复制、flow.json 由 frontmatter 的 flowData 还原并补 id/name。
 */

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-legacy-'))
const wfDir = (root: string): string => path.join(root, '.ocean', 'workflows')

const LEGACY_FLOW = {
  nodes: [
    { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
    { id: 'end-1', type: 'end', position: { x: 200, y: 0 }, data: { label: '结束' } },
  ],
  edges: [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }],
}

function legacyMd(name: string, id: string | undefined, flowData?: unknown): string {
  const lines = ['---', 'type: workflow']
  if (id) lines.push(`id: ${id}`)
  lines.push(`name: ${name}`)
  lines.push('description: 旧流程描述')
  if (flowData !== undefined) lines.push(`flowData: '${JSON.stringify(flowData)}'`)
  lines.push('---', '', `# ${name}`, '', '## 描述', '- 旧内容', '')
  return lines.join('\n')
}

describe('P2-24 旧单文件工作流迁移', () => {
  it('flowData → 文件夹结构：md 原样保留、flow.json 带 id/name、旧 md 删除', () => {
    const root = tmpRoot()
    fs.mkdirSync(wfDir(root), { recursive: true })
    const raw = legacyMd('legacy-wf', 'wf-legacy', LEGACY_FLOW)
    fs.writeFileSync(path.join(wfDir(root), 'legacy-wf.md'), raw, 'utf-8')

    expect(wf.legacyWorkflowNames(root)).toEqual(['legacy-wf'])
    const res = wf.migrateLegacyWorkflows(root)
    expect(res.failed).toEqual([])
    expect(res.migrated.map((m) => m.name)).toEqual(['legacy-wf'])

    // md 逐字节保留
    expect(fs.readFileSync(path.join(wfDir(root), 'legacy-wf', 'WORKFLOW.md'), 'utf-8')).toBe(raw)
    // flow.json 由 flowData 还原，并补上稳定 id / 目录名
    const flow = JSON.parse(fs.readFileSync(path.join(wfDir(root), 'legacy-wf', 'meta-data', 'flow.json'), 'utf-8'))
    expect(flow.id).toBe('wf-legacy')
    expect(flow.name).toBe('legacy-wf')
    expect(flow.description).toBe('旧流程描述')
    expect(flow.nodes.map((n: any) => n.id)).toEqual(['start-1', 'end-1'])
    expect(flow.edges).toHaveLength(1)
    // 旧文件已删除；再跑一次是空操作
    expect(fs.existsSync(path.join(wfDir(root), 'legacy-wf.md'))).toBe(false)
    expect(wf.legacyWorkflowNames(root)).toEqual([])
    expect(wf.migrateLegacyWorkflows(root)).toEqual({ migrated: [], failed: [] })
  })

  it('缺 flowData 的文件不迁移：报原因且原文件保留（不静默丢图）', () => {
    const root = tmpRoot()
    fs.mkdirSync(wfDir(root), { recursive: true })
    const raw = legacyMd('broken', undefined, undefined)
    fs.writeFileSync(path.join(wfDir(root), 'broken.md'), raw, 'utf-8')

    const res = wf.migrateLegacyWorkflows(root)
    expect(res.migrated).toEqual([])
    expect(res.failed).toHaveLength(1)
    expect(res.failed[0].name).toBe('broken')
    expect(res.failed[0].reason).toContain('flowData')
    expect(fs.readFileSync(path.join(wfDir(root), 'broken.md'), 'utf-8')).toBe(raw)
  })

  it('目标文件夹已存在时跳过该条，不覆盖已有文件夹', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(wfDir(root), 'dup', 'meta-data'), { recursive: true })
    fs.writeFileSync(path.join(wfDir(root), 'dup', 'WORKFLOW.md'), '---\nname: dup\n---\n', 'utf-8')
    fs.writeFileSync(path.join(wfDir(root), 'dup.md'), legacyMd('dup', 'wf-dup', LEGACY_FLOW), 'utf-8')

    const res = wf.migrateLegacyWorkflows(root)
    expect(res.migrated).toEqual([])
    expect(res.failed[0].reason).toContain('已存在')
    expect(fs.readFileSync(path.join(wfDir(root), 'dup', 'WORKFLOW.md'), 'utf-8')).toBe('---\nname: dup\n---\n')
    expect(fs.existsSync(path.join(wfDir(root), 'dup.md'))).toBe(true)
  })

  it('flowData 不是合法 JSON 时报错，不改动任何文件', () => {
    const root = tmpRoot()
    fs.mkdirSync(wfDir(root), { recursive: true })
    const raw = '---\ntype: workflow\nname: bad\nflowData: \'{"nodes": [}\'\n---\n\n# bad\n'
    fs.writeFileSync(path.join(wfDir(root), 'bad.md'), raw, 'utf-8')
    const res = wf.migrateLegacyWorkflows(root)
    expect(res.failed[0].reason).toContain('flowData')
    expect(fs.existsSync(path.join(wfDir(root), 'bad'))).toBe(false)
    expect(fs.existsSync(path.join(wfDir(root), 'bad.md'))).toBe(true)
  })

  it('doctor 增加「旧单文件工作流」检查行', () => {
    const root = tmpRoot()
    const wf1 = path.join(wfDir(root), 'wf1')
    fs.mkdirSync(path.join(wf1, 'meta-data'), { recursive: true })
    fs.writeFileSync(path.join(wf1, 'WORKFLOW.md'), '---\nid: wf-1\nname: wf1\n---\n\n# wf1\n', 'utf-8')
    fs.writeFileSync(
      path.join(wf1, 'meta-data', 'flow.json'),
      JSON.stringify({ id: 'wf-1', name: 'wf1', ...LEGACY_FLOW }, null, 2),
      'utf-8',
    )
    fs.writeFileSync(path.join(wfDir(root), 'legacy-wf.md'), legacyMd('legacy-wf', 'wf-legacy', LEGACY_FLOW), 'utf-8')

    const checks = JSON.parse(wf.doctor(root, 'wf1', true))
    const legacyCheck = checks.find((c: any) => c.check === '旧单文件工作流')
    expect(legacyCheck).toBeTruthy()
    expect(legacyCheck.passed).toBe(false)
    expect(legacyCheck.message).toContain('legacy-wf')
    expect(legacyCheck.message).toContain('migrate-legacy')

    // 迁移后该检查通过
    wf.migrateLegacyWorkflows(root)
    const after = JSON.parse(wf.doctor(root, 'wf1', true)).find((c: any) => c.check === '旧单文件工作流')
    expect(after.passed).toBe(true)
  })
})