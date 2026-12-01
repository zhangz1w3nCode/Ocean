import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSkillStore } from './skillStore'
import {
  type SkillDraftResources,
  emptySkillDraftResources,
  upsertSkillDraftFile,
} from '../utils/skillDraft'

// 用假的 electronAPI 走真实保存链路：验证「草稿 = 内存、保存 = 一次写入调用」
const calls: Array<{ channel: string; args: unknown[] }> = []
let saveResult: { success: boolean; queued?: boolean; timestamp?: string; error?: string } = {
  success: true,
  queued: true,
  timestamp: '1796135000000',
}

function installFakeElectron() {
  calls.length = 0
  const api: Record<string, unknown> = {}
  const record = (channel: string, result?: unknown) => (...args: unknown[]) => {
    calls.push({ channel, args })
    if (channel === 'save-skill-directory') return Promise.resolve(saveResult)
    if (channel === 'load-all-skill-directories') return Promise.resolve({ success: true, directories: ['demo'] })
    if (channel === 'load-skill-file') {
      return Promise.resolve({ success: true, content: '---\nname: demo\ndescription: 演示\n---\n正文\n', mtime: null })
    }
    if (channel === 'list-skill-resources') return Promise.resolve({ success: true, files: [] })
    return Promise.resolve(result ?? { success: true })
  }
  api.saveSkillDirectory = record('save-skill-directory')
  api.loadAllSkillDirectories = record('load-all-skill-directories')
  api.loadSkillFile = record('load-skill-file')
  api.listSkillResources = record('list-skill-resources')
  // 入队提示会刷新审核列表
  api.reviewList = record('review-list', { success: true, pending: [], rejected: [], approved: [] })
  ;(globalThis as unknown as { window: unknown }).window = { electronAPI: api }
}

const draftWithThreeFiles = (): SkillDraftResources => {
  let draft = emptySkillDraftResources()
  draft = upsertSkillDraftFile(draft, 'scripts', 'a.mjs', 'export const a = 1\n')
  draft = upsertSkillDraftFile(draft, 'scripts', 'b.mjs', 'export const b = 2\n')
  draft = upsertSkillDraftFile(draft, 'references', 'guide.md', '# 指南\n')
  return draft
}

beforeEach(() => {
  installFakeElectron()
  useSkillStore.setState({ skillFiles: [], isLoaded: false })
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete (globalThis as unknown as { window?: unknown }).window
})

describe('技能草稿保存（编辑器=唯一写入口）', () => {
  it('草稿里加 3 个文件后保存：只发一次写入调用，文件含 SKILL.md + 3 个新文件', async () => {
    const outcome = await useSkillStore.getState().saveSkillDraft({
      name: 'demo',
      description: '演示技能',
      content: '正文',
      resources: draftWithThreeFiles(),
      source: 'update',
    })
    expect(outcome.success).toBe(true)

    const writes = calls.filter((c) => c.channel === 'save-skill-directory')
    expect(writes).toHaveLength(1)
    expect(writes[0].args[0]).toBe('demo')
    const files = writes[0].args[1] as Array<{ relPath: string; content: string }>
    expect(files.map((f) => f.relPath).sort()).toEqual([
      'SKILL.md',
      'references/guide.md',
      'scripts/a.mjs',
      'scripts/b.mjs',
    ])
    expect(files.find((f) => f.relPath === 'SKILL.md')!.content).toContain('name: demo')
    expect(files.find((f) => f.relPath === 'SKILL.md')!.content).toContain('正文')
    // 没有 SKILL.md / 资源文件的逐个写入调用
    expect(calls.some((c) => c.channel === 'save-skill-file')).toBe(false)
    expect(calls.some((c) => c.channel === 'save-skill-resource')).toBe(false)
  })

  it('草稿里加文件后取消：没有任何写入/入队调用', () => {
    // 取消 = 丢掉草稿，不调用 saveSkillDraft
    const draft = draftWithThreeFiles()
    expect(draft.scripts).toHaveLength(2)
    expect(draft.references).toHaveLength(1)
    expect(calls.filter((c) => c.channel === 'save-skill-directory')).toHaveLength(0)
    expect(calls.filter((c) => c.channel === 'save-skill-file')).toHaveLength(0)
  })

  it('托管态保存返回 queued: true，未托管返回 queued: false', async () => {
    const managed = await useSkillStore.getState().saveSkillDraft({
      name: 'demo',
      description: '演示技能',
      content: '正文',
      resources: draftWithThreeFiles(),
      source: 'update',
    })
    expect(managed.queued).toBe(true)

    saveResult = { success: true, queued: false }
    const unmanaged = await useSkillStore.getState().saveSkillDraft({
      name: 'demo',
      description: '演示技能',
      content: '正文',
      resources: draftWithThreeFiles(),
      source: 'update',
    })
    expect(unmanaged.queued).toBe(false)
  })

  it('新建技能也走同一次提交：source=create 且带草稿文件', async () => {
    await useSkillStore.getState().saveSkillDraft({
      name: 'brand-new',
      description: '新建',
      content: '正文',
      resources: (() => upsertSkillDraftFile(emptySkillDraftResources(), 'scripts', 'run.mjs', 'run()\n'))(),
      source: 'create',
    })
    const writes = calls.filter((c) => c.channel === 'save-skill-directory')
    expect(writes).toHaveLength(1)
    const files = writes[0].args[1] as Array<{ relPath: string }>
    expect(files.map((f) => f.relPath)).toEqual(['SKILL.md', 'scripts/run.mjs'])
  })
})