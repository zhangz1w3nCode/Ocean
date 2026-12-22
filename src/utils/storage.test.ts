import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { generateFlowJson, generateKnowledgeMarkdown, generateWorkflowMd, loadKnowledgeFilesFromLocal, parseWorkflowMd } from './storage'

describe('generateWorkflowMd（旧单文件格式）：稳定 id', () => {
  it('有 id：frontmatter 按 type → id → name 写入，parseWorkflowMd 读回同一个 id', () => {
    const md = generateWorkflowMd({ id: 'wf-1', name: 'demo', description: '' }, [], [])
    const fm = md.match(/^---\n([\s\S]*?)\n---\n/)![1].split('\n')
    expect(fm.slice(0, 3)).toEqual(['type: workflow', 'id: wf-1', 'name: demo'])
    expect(parseWorkflowMd(md).id).toBe('wf-1')
  })

  it('无 id：生成 wf- 前缀 id 并回写到对象上', () => {
    const workflow: Record<string, any> = { name: 'demo' }
    const md = generateWorkflowMd(workflow, [], [])
    expect(workflow.id).toMatch(/^wf-\d+$/)
    expect(md).toContain(`id: ${workflow.id}`)
    expect(parseWorkflowMd(md).id).toBe(workflow.id)
  })
})

describe('generateKnowledgeMarkdown', () => {
  // 解析 frontmatter 块，返回 frontmatter 字符串和 body
  const parse = (md: string) => {
    const m = md.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
    if (!m) throw new Error('invalid markdown')
    return { frontmatter: m[1], body: m[2] }
  }

  const getTagsLine = (md: string) => {
    return parse(md).frontmatter.split('\n').find(l => l.startsWith('tags:'))
  }

  describe('正常 tags → flow 格式', () => {
    it('多个 tags 输出为 flow [a, b] 而非多行 block', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'desc', tags: ['标签1', '标签2'] },
        '内容'
      )
      const tagsLine = getTagsLine(md)
      expect(tagsLine).toContain('[')
      expect(tagsLine).toContain(']')
      expect(tagsLine).toContain('标签1')
      expect(tagsLine).toContain('标签2')
      expect(parse(md).frontmatter).not.toMatch(/tags:\s*\n\s*-\s/)
    })

    it('单个 tag 也输出为 flow 格式', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'desc', tags: ['only'] },
        '内容'
      )
      const tagsLine = getTagsLine(md)
      expect(tagsLine).toContain('[')
      expect(tagsLine).toContain('only')
    })

    it('顶层字段（name/summary）保持 block（每行一个 key）', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'desc', tags: ['a'] },
        '内容'
      )
      const fm = parse(md).frontmatter
      const blockLines = fm.split('\n').filter(l => l.trim() && !l.startsWith(' '))
      expect(blockLines.length).toBeGreaterThanOrEqual(3)
      expect(fm).toContain('name: test')
      expect(fm).toContain('summary: desc')
    })

    it('body 内容正确拼接到 frontmatter 之后', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'd', tags: ['a'] },
        '这是正文'
      )
      expect(md).toContain('---\n')
      expect(md).toContain('这是正文')
      expect(md.endsWith('这是正文')).toBe(true)
    })
  })

  describe('无 tags 场景', () => {
    it('tags 为空数组时不生成 tags 字段', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'desc', tags: [] },
        '内容'
      )
      const fm = parse(md).frontmatter
      expect(fm).not.toContain('tags:')
    })

    it('无 rawFrontmatter 且 tags 为空时 frontmatter 为 name/summary', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'desc', tags: [] },
        '内容'
      )
      const fm = parse(md).frontmatter
      expect(fm).toContain('name: test')
      expect(fm).toContain('summary: desc')
      expect(fm).not.toContain('status:')
      expect(fm.split('\n').filter(l => l.trim() && !l.startsWith(' ')).length).toBe(2)
    })
  })

  describe('status 已废弃', () => {
    it('新建生成不含 status（审核状态只走 reviewStatus）', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'd', tags: [] },
        '内容'
      )
      expect(parse(md).frontmatter).not.toContain('status:')
    })

    it('旧 frontmatter 带 status: pending 时重新生成后 status 行消失，其它未知字段保留', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'd', tags: [] },
        '内容',
        { status: 'pending', domain: 'ocean/sub', reviewStatus: 'approved', reviewedAt: '2024-01-01T00:00:00.000Z' }
      )
      const fm = parse(md).frontmatter
      expect(fm).not.toMatch(/^status:/m)
      expect(fm).toContain('domain: ocean/sub')
      expect(fm).toContain('reviewStatus: approved')
      expect(fm).toContain('reviewedAt: 2024-01-01T00:00:00.000Z')
    })
  })

  describe('未知字段保留（rawFrontmatter 合并）', () => {
    it('保留 rawFrontmatter 中的 domain/reviewStatus 等未知字段', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'd', tags: ['a'] },
        '内容',
        { domain: 'ocean/sub', reviewStatus: 'approved' }
      )
      const fm = parse(md).frontmatter
      expect(fm).toContain('domain: ocean/sub')
      expect(fm).toContain('reviewStatus: approved')
      expect(fm).toContain('summary: d')
      expect(fm).toContain('name: test')
    })

    it('rawFrontmatter 含 tags（旧格式）且本次提供新 tags 时用新值覆盖', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'd', tags: ['新标签'] },
        '内容',
        { tags: ['旧标签1', '旧标签2'] }
      )
      const tagsLine = getTagsLine(md)
      expect(tagsLine).toContain('新标签')
      expect(tagsLine).not.toContain('旧标签1')
    })

    it('rawFrontmatter 含 tags 但本次 tags 为空时删除 tags 键', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'd', tags: [] },
        '内容',
        { tags: ['旧标签'] }
      )
      const fm = parse(md).frontmatter
      expect(fm).not.toContain('tags:')
    })
  })

  describe('summary 边界', () => {
    it('summary 为空时删除 summary 键（rawFrontmatter 有 summary）', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: '', tags: ['a'] },
        '内容',
        { summary: '旧摘要' }
      )
      const fm = parse(md).frontmatter
      expect(fm).not.toContain('summary:')
    })

    it('历史 description 字段迁移为 summary 并删除 description', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: '新摘要', tags: ['a'] },
        '内容',
        { description: '旧描述' }
      )
      const fm = parse(md).frontmatter
      expect(fm).toContain('summary: 新摘要')
      expect(fm).not.toContain('description:')
    })
  })

  describe('旧 block 格式 → flow 转换', () => {
    it('rawFrontmatter 的 tags 即便是 block 格式，重新保存后转为 flow', () => {
      const rawFm = { name: 'old', tags: ['block1', 'block2'] }
      const md = generateKnowledgeMarkdown(
        { name: 'old', summary: 'd', tags: ['block1', 'block2'] },
        '内容',
        rawFm
      )
      const tagsLine = getTagsLine(md)
      expect(tagsLine).toContain('[')
      expect(tagsLine).toContain('block1')
      expect(tagsLine).toContain('block2')
      expect(tagsLine).not.toContain('\n')
    })

    it('仅保留 rawFrontmatter tags 不提供新 tags 时仍为 flow', () => {
      const md = generateKnowledgeMarkdown(
        { name: 'test', summary: 'd', tags: ['保留标签'] },
        '内容',
        { domain: 'ocean', tags: ['旧'] }
      )
      const tagsLine = getTagsLine(md)
      expect(tagsLine).toContain('[')
      expect(tagsLine).toContain('保留标签')
      expect(tagsLine).not.toContain('旧')
    })
  })
})

describe('loadKnowledgeFilesFromLocal（线上即已通过）', () => {
  const api = {
    loadAllKnowledgeFiles: async () => ({ success: true, files: ['legacy.md', 'entities/fresh.md'] }),
    loadKnowledgeFile: async (name: string) => ({
      success: true,
      content: name === 'legacy'
        ? '---\nname: legacy\nstatus: pending\ndomain: entities\n---\n旧正文\n'
        : '---\nname: fresh\n---\n新正文\n',
      mtime: '2024-01-01T00:00:00.000Z',
    }),
  }

  beforeEach(() => {
    ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
  })

  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  it('旧文件（含 status: pending）读出的对象没有 status 字段，列表照常返回', async () => {
    const files = await loadKnowledgeFilesFromLocal()
    expect(files).toHaveLength(2)
    const legacy = files.find((f) => f.name === 'legacy')!
    expect('status' in legacy).toBe(false)
    expect(legacy.content).toContain('旧正文')
    // 原始快照仍保留旧字段，供保存时惰性清理
    expect(legacy.rawFrontmatter.status).toBe('pending')
    expect(legacy.category).toBe('')
    const fresh = files.find((f) => f.name === 'fresh')!
    expect(fresh.category).toBe('entities')
    expect(fresh.filepath).toBe('entities/fresh')
  })
})

describe('generateFlowJson（P2-13）：flow.json 与 WORKFLOW.md 同一份元信息', () => {
  it('写入 id/name/description/inputs/outputs/customFields，已有 id 原样沿用', () => {
    const workflow = {
      id: 'wf-1',
      name: 'demo',
      description: '旧流程',
      inputs: ['输入A'],
      outputs: ['输出B'],
      customFields: [{ key: 'k', label: '自定义' }],
    }
    const flow = JSON.parse(generateFlowJson(workflow, [], []))
    expect(flow).toMatchObject({
      id: 'wf-1',
      name: 'demo',
      description: '旧流程',
      inputs: ['输入A'],
      outputs: ['输出B'],
      customFields: [{ key: 'k', label: '自定义' }],
    })
    expect(flow.nodes).toEqual([])
    expect(flow.edges).toEqual([])
  })

  it('缺 id 时现场生成并回写到 workflow 对象（md 与 json 用同一个 id）', () => {
    const workflow: Record<string, any> = { name: 'demo' }
    const flow = JSON.parse(generateFlowJson(workflow, [], []))
    expect(flow.id).toMatch(/^wf-\d+$/)
    expect(workflow.id).toBe(flow.id)
  })

  it('业务节点仍然只存引用路径，不存正文', () => {
    const flow = JSON.parse(generateFlowJson(
      { id: 'wf-2', name: 'demo' },
      [{ id: 'n1', type: 'business', position: { x: 0, y: 0 }, data: { nodeDefName: 'node-a', content: '正文' } }],
      [],
    ))
    expect(flow.nodes[0].data.content).toBeUndefined()
    expect(flow.nodes[0].data.nodeRefPath).toBe('nodes/node-a.md')
  })
})

describe('loadSkillResources（P1-A）：非文本资源不读成字符串，判定只由主进程做', () => {
  it('只加载主进程判定为文本的文件，并回报被跳过的非文本文件', async () => {
    const loaded: string[] = []
    ;(globalThis as unknown as { window: unknown }).window = {
      electronAPI: {
        // 文本判定在主进程（isSnapshotTextFile）完成：png/pdf 与 GBK 的 .md 都在 nonTextFiles 里
        listSkillResources: async () => ({
          success: true,
          files: ['run.mjs', 'logo.png', 'manual.pdf', 'notes.md', 'gbk.md'],
          textFiles: ['run.mjs', 'notes.md'],
          nonTextFiles: ['logo.png', 'manual.pdf', 'gbk.md'],
        }),
        loadSkillResource: async (_skill: string, _type: string, fileName: string) => {
          loaded.push(fileName)
          return { success: true, content: `# ${fileName}` }
        },
      },
    }
    // 延迟导入：模块加载时会读 window（isElectron 是运行时判断，这里其实直接可用）
    const { loadSkillResourcesDetailed } = await import('./storage')
    const result = await loadSkillResourcesDetailed('s1', 'scripts')
    expect(result.files.map((r: any) => r.name)).toEqual(['run.mjs', 'notes.md'])
    expect(result.skipped).toEqual(['logo.png', 'manual.pdf', 'gbk.md'])
    expect(loaded).toEqual(['run.mjs', 'notes.md'])
    delete (globalThis as unknown as { window?: unknown }).window
  })

  it('主进程没给文本判定结果时一个都不加载（绝不让非文本文件进草稿）', async () => {
    const loaded: string[] = []
    ;(globalThis as unknown as { window: unknown }).window = {
      // 旧版主进程只返回 files：渲染进程无法自己判内容，只能拒绝加载
      electronAPI: {
        listSkillResources: async () => ({ success: true, files: ['logo.png', 'notes.md'] }),
        loadSkillResource: async (_skill: string, _type: string, fileName: string) => {
          loaded.push(fileName)
          return { success: true, content: `# ${fileName}` }
        },
      },
    }
    const { loadSkillResourcesDetailed } = await import('./storage')
    const result = await loadSkillResourcesDetailed('s1', 'scripts')
    expect(result.files).toEqual([])
    expect(result.skipped).toEqual(['logo.png', 'notes.md'])
    expect(loaded).toEqual([])
    delete (globalThis as unknown as { window?: unknown }).window
  })
})
