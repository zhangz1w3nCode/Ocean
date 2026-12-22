import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { initReviewGit } from '../review-git'
import { saveAssetFromDesktop } from '../../source/desktop/assetSave'

/**
 * P2-1 回归：桌面端 IPC 不得硬编码 source。
 * saveAsset 的推断（线上存在 = update，否则 create）是唯一来源语义，
 * 历史实现里 9 个 IPC 处理器写死 'update'，导致新建资产在审核卡上都显示「更新」。
 */

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-desktop-'))

function readMetaSource(root: string, kind: string, name: string, ts: string): string | undefined {
  const file = path.join(root, '.ocean', 'reviewQueue', kind, name, ts, '.review.json')
  return JSON.parse(fs.readFileSync(file, 'utf-8')).source
}

describe('桌面端保存 source 推断（P2-1）', () => {
  it('桌面新建（线上不存在）→ .review.json source=create', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
    expect(initReviewGit(root).success).toBe(true)

    const res = saveAssetFromDesktop(root, {
      kind: 'nodes',
      name: '新节点',
      files: [{ relPath: '新节点.md', content: '---\nname: 新节点\n---\n\n正文\n' }],
    })
    expect(res).toMatchObject({ success: true, queued: true })
    expect(readMetaSource(root, 'nodes', '新节点', res.timestamp!)).toBe('create')
  })

  it('桌面更新（线上已存在）→ .review.json source=update', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', '旧节点.md'), '---\nname: 旧节点\n---\n\nv1\n')
    expect(initReviewGit(root).success).toBe(true)

    const res = saveAssetFromDesktop(root, {
      kind: 'nodes',
      name: '旧节点',
      files: [{ relPath: '旧节点.md', content: '---\nname: 旧节点\n---\n\nv2\n' }],
    })
    expect(res).toMatchObject({ success: true, queued: true })
    expect(readMetaSource(root, 'nodes', '旧节点', res.timestamp!)).toBe('update')
  })

  it('显式 source 仍然优先（skills 新建路径传 create）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'skills'), { recursive: true })
    fs.mkdirSync(path.join(root, '.ocean', 'skills', 's1'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'skills', 's1', 'SKILL.md'), '---\nname: s1\n---\n')
    expect(initReviewGit(root).success).toBe(true)

    const res = saveAssetFromDesktop(root, {
      kind: 'skills',
      name: 's1',
      files: [{ relPath: 'SKILL.md', content: '---\nname: s1\n---\n\n新\n' }],
      source: 'create',
    })
    expect(res.queued).toBe(true)
    expect(readMetaSource(root, 'skills', 's1', res.timestamp!)).toBe('create')
  })

  it('launch.cjs 的写入处理器不再出现硬编码的 update 实参（静态守卫）', () => {
    const launch = fs.readFileSync(path.resolve(__dirname, '..', '..', 'launch.cjs'), 'utf-8')
    // 只允许 skills 的 exists ? 'update' : 'create' 这种显式推断
    expect(launch).not.toMatch(/,\s*'update'\s*[,)]/)
    expect(launch).toContain('saveAssetFromDesktop')
  })

  // 「新建技能」是 SKILL.md 的另一个 create 入口：正文归一化必须与 CLI / 技能编辑器同一实现，
  // 内联模板会让「新建后再原样保存」因多/少一个换行入队一条空快照（P2-T5-1）。
  it('launch.cjs 的「新建技能」用共享的 SKILL.md 序列化器（静态守卫）', () => {
    const launch = fs.readFileSync(path.resolve(__dirname, '..', '..', 'launch.cjs'), 'utf-8')
    expect(launch).toContain('buildSkillMarkdown')
    expect(launch).not.toMatch(/description: \$\{data\.description/)
  })
})