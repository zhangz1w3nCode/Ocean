import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { buildSkillAssetFiles, buildSkillMarkdown } from './skillDraft'
import { patchFrontmatter } from '../../electron/core/frontmatter-patch'
import * as skill from '../../electron/core/skill'

/**
 * SKILL.md 的正文序列化只有一处实现（electron/core/frontmatter-patch 的 renderBodyBlock /
 * buildSkillMarkdown）。桌面端技能编辑器（本文件的 buildSkillMarkdown → buildSkillAssetFiles）、
 * 桌面端「新建技能」IPC（launch.cjs 引用同一函数）、CLI `ocean skill create`（core/skill.ts）
 * 三处 create 必须与 update 侧（patchFrontmatter 的 body 选项）逐字节一致 ——
 * 否则「同内容再保存」会被 snapshotMatchesLive 判为有变更、白入队一条空快照（P2-T5-1）。
 */

const tmpRoots: string[] = []

const tmpRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-skillDraft-'))
  tmpRoots.push(root)
  return root
}

afterEach(() => {
  for (const root of tmpRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const VARIANTS: Array<{ label: string; content: string }> = [
  { label: '不带结尾换行', content: '正文 v1' },
  { label: '带一个结尾换行', content: '正文 v1\n' },
  { label: '带两个结尾空行', content: '正文 v1\n\n' },
  { label: '带前导与结尾换行', content: '\n\n正文 v1\n' },
  { label: '空正文', content: '' },
]

describe('buildSkillMarkdown 与 update 侧同一口径', () => {
  for (const { label, content } of VARIANTS) {
    it(`${label}：create 序列化 == update 序列化（逐字节）`, () => {
      const created = buildSkillMarkdown('sk', 'd', content)
      // update 侧：拿 create 写出的文件再保存一次同一份正文
      const updated = patchFrontmatter(created, {}, { body: content })
      expect(updated).toBe(created)
    })
  }

  it('正文段落只有一个结尾换行（不会因为输入已带换行而多出空行）', () => {
    expect(buildSkillMarkdown('sk', 'd', '正文 v1\n\n')).toBe('---\nname: sk\ndescription: d\n---\n正文 v1\n')
  })

  it('buildSkillAssetFiles 的 SKILL.md 与 buildSkillMarkdown 相同', () => {
    const files = buildSkillAssetFiles({
      name: 'sk',
      description: 'd',
      content: '正文 v1\n',
      resources: { scripts: [], references: [], examples: [] },
    })
    expect(files[0]).toEqual({ relPath: 'SKILL.md', content: buildSkillMarkdown('sk', 'd', '正文 v1\n') })
  })
})

describe('CLI skill.create 与桌面端 create 写出的 SKILL.md 逐字节相同', () => {
  for (const { label, content } of VARIANTS) {
    it(`${label}`, () => {
      const root = tmpRoot()
      // 未托管态：create 直写线上，可直接对比字节
      skill.create(root, 'sk', content, 'd')
      const live = fs.readFileSync(path.join(root, '.ocean', 'skills', 'sk', 'SKILL.md'), 'utf-8')
      expect(live).toBe(buildSkillMarkdown('sk', 'd', content))
    })
  }
})