import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isSnapshotTextFile, readSnapshotTextFile } from '../review-paths'
import { collectLiveAssetFiles, saveAsset } from '../asset-write'
import { approveEntry, getEntryDetail } from '../review-actions'
import { readEntry } from '../review-queue'
import { initReviewGit } from '../review-git'
import { listSkillResourceFiles } from '../../source/desktop/skillResources'

/**
 * P1-A：「文本文件」判定统一。
 *
 * 历史问题：saveAsset 的写入门禁只看扩展名白名单，collectLiveAssetFiles / pruneLiveToSnapshot 用
 * UTF-8 严格判定 —— 同一个 GBK 编码的 `.md` 在一条链路上被当二进制（不动），在另一条链路上被当
 * 文本（用替换字符覆盖），5 字节变成 10 字节且不可逆。同时纯文本的 Makefile/.env/无扩展名脚本
 * 因为没有「文本扩展名」被静默排除在快照之外，编辑被丢弃。
 *
 * 本文件的断言全部落在「磁盘字节 / 快照内容 / skippedBinaryFiles」这些用户可见结果上。
 */

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-text-'))
const md5 = (buf: Buffer): string => createHash('md5').update(buf).digest('hex')

const GBK_NIHAO = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]) // 「你好\n」的 GBK 字节
const INVALID_80 = Buffer.from([0x23, 0x20, 0x80, 0x0a]) // 含 0x80（非法 UTF-8）

function writeSkillFile(root: string, rel: string, content: string | Buffer): string {
  const full = path.join(root, '.ocean', 'skills', 's1', ...rel.split('/'))
  fs.mkdirSync(path.dirname(full), { recursive: true })
  if (Buffer.isBuffer(content)) fs.writeFileSync(full, content)
  else fs.writeFileSync(full, content, 'utf-8')
  return full
}

function seedSkill(root: string): void {
  writeSkillFile(root, 'SKILL.md', '---\nname: s1\ndescription: d\n---\n\n正文\n')
}

describe('P1-A 单一判定 isSnapshotTextFile（扩展名 + 内容）', () => {
  it('扩展名是 .md 但内容不是合法 UTF-8 → 不是文本（0x80 / GBK / NUL 三种）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-detect-'))
    const bad80 = path.join(dir, 'a80.md')
    const gbk = path.join(dir, 'gbk.md')
    const nul = path.join(dir, 'nul.md')
    fs.writeFileSync(bad80, INVALID_80)
    fs.writeFileSync(gbk, GBK_NIHAO)
    fs.writeFileSync(nul, Buffer.from([0x61, 0x00, 0x62]))
    expect(isSnapshotTextFile('a80.md', bad80)).toBe(false)
    expect(isSnapshotTextFile('gbk.md', gbk)).toBe(false)
    expect(isSnapshotTextFile('nul.md', nul)).toBe(false)
    expect(readSnapshotTextFile('gbk.md', gbk)).toBeNull()
  })

  it('正常 UTF-8 的 .md 是文本，BOM 也算文本（字节可无损往返）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-detect-'))
    const ok = path.join(dir, 'ok.md')
    const bom = path.join(dir, 'bom.md')
    fs.writeFileSync(ok, '---\nname: ok\n---\n\n正文\n', 'utf-8')
    fs.writeFileSync(bom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# bom\n', 'utf-8')]))
    expect(isSnapshotTextFile('ok.md', ok)).toBe(true)
    expect(isSnapshotTextFile('bom.md', bom)).toBe(true)
    expect(readSnapshotTextFile('ok.md', ok)).toBe('---\nname: ok\n---\n\n正文\n')
  })

  it('Makefile / .env / 无扩展名脚本按内容判定为文本（白名单修正的重点）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-detect-'))
    const cases: Array<[string, string]> = [
      ['Makefile', 'all:\n\techo hi\n'],
      ['.env', 'FOO=1\n'],
      ['scripts/tool', '#!/bin/sh\necho hi\n'],
      ['Dockerfile', 'FROM node:24\n'],
      ['.gitignore', 'node_modules/\n'],
    ]
    for (const [rel, content] of cases) {
      const full = path.join(dir, path.basename(rel))
      fs.writeFileSync(full, content, 'utf-8')
      expect(isSnapshotTextFile(rel, full), rel).toBe(true)
    }
  })

  it('已知二进制扩展名即便内容是 ASCII 也不当文本；新建文件按扩展名', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-detect-'))
    const fakePng = path.join(dir, 'fake.png')
    fs.writeFileSync(fakePng, 'not really a png\n', 'utf-8')
    expect(isSnapshotTextFile('fake.png', fakePng)).toBe(false)
    // 文件还不存在（新建）：无扩展名 / 已知文本扩展名 → 文本；未知扩展名 → 不是
    expect(isSnapshotTextFile('nodes/a.md', path.join(dir, 'missing.md'))).toBe(true)
    expect(isSnapshotTextFile('scripts/tool', path.join(dir, 'missing-tool'))).toBe(true)
    expect(isSnapshotTextFile('scripts/x.bin', path.join(dir, 'missing.bin'))).toBe(false)
  })
})

describe('P1-A saveAsset 收口：非 UTF-8 的文本扩展名不写、不进快照', () => {
  it('技能目录里含 0x80 的 .md：快照不含它，线上字节不变（md5 相同）', () => {
    const root = tmpRoot()
    seedSkill(root)
    const brokenPath = writeSkillFile(root, 'notes.md', INVALID_80)
    const before = md5(fs.readFileSync(brokenPath))
    expect(initReviewGit(root).success).toBe(true)

    // 模拟技能编辑器草稿：把文件读成字符串（替换字符）后连同其它文件一起提交
    const res = saveAsset(root, {
      kind: 'skills',
      name: 's1',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: s1\ndescription: d\n---\n\n改过的正文\n' },
        { relPath: 'notes.md', content: '\uFFFD\n' },
        { relPath: 'scripts/run.mjs', content: 'export const x = 1\n' },
      ],
      replaceScopes: ['scripts'],
    })
    expect(res.queued).toBe(true)
    // 写入门禁把它挡下来并如实回报（P2-R2 的字段从此有消费方）
    expect(res.skippedBinaryFiles).toEqual(['notes.md'])
    const entry = readEntry(root, 'skills', 's1', res.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort()).toEqual(['SKILL.md', 'scripts/run.mjs'])

    // 审核详情也不把它当快照文件
    const detail = getEntryDetail(root, 'skills', 's1', res.timestamp!)
    expect(detail.files!.map((f) => f.path).sort()).toEqual(['SKILL.md', 'scripts/run.mjs'])

    expect(approveEntry(root, 'skills', 's1', res.timestamp!).success).toBe(true)
    // 线上原文件一个字节都没变（历史上这里会从 4 字节变成 7 字节）
    expect(md5(fs.readFileSync(brokenPath))).toBe(before)
    expect(fs.readFileSync(brokenPath).equals(INVALID_80)).toBe(true)
  })

  it('GBK 编码的 .md 同样被挡下（5B「你好\\n」不会被写成替换字符）', () => {
    const root = tmpRoot()
    seedSkill(root)
    const gbkPath = writeSkillFile(root, 'scripts/notes.md', GBK_NIHAO)
    const before = md5(fs.readFileSync(gbkPath))
    expect(initReviewGit(root).success).toBe(true)

    const res = saveAsset(root, {
      kind: 'skills',
      name: 's1',
      files: [
        // 主文件带真实正文改动：否则「唯一变化只有被跳过的非文本文件」会按无差异不入队
        // （见 review-noop-save.test.ts 的「只改非文本文件」用例）
        { relPath: 'SKILL.md', content: '---\nname: s1\ndescription: d\n---\n\n正文改过\n' },
        { relPath: 'scripts/notes.md', content: '\uFFFD\uFFFD\uFFFD\n' },
      ],
      replaceScopes: ['scripts'],
    })
    expect(res.queued).toBe(true)
    expect(res.skippedBinaryFiles).toEqual(['scripts/notes.md'])
    expect(readEntry(root, 'skills', 's1', res.timestamp!)!.files.map((f) => f.relPath)).toEqual(['SKILL.md'])
    expect(approveEntry(root, 'skills', 's1', res.timestamp!).success).toBe(true)
    expect(md5(fs.readFileSync(gbkPath))).toBe(before)
    expect(fs.readFileSync(gbkPath).length).toBe(GBK_NIHAO.length)
  })

  it('未托管直写路径同样遵守判定：不覆盖非 UTF-8 文件，并回报 skippedBinaryFiles', () => {
    const root = tmpRoot()
    seedSkill(root)
    const brokenPath = writeSkillFile(root, 'notes.md', INVALID_80)
    const res = saveAsset(root, {
      kind: 'skills',
      name: 's1',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: s1\n---\n\n正文\n' },
        { relPath: 'notes.md', content: '\uFFFD\n' },
      ],
    })
    expect(res).toMatchObject({ success: true, queued: false })
    expect(res.skippedBinaryFiles).toEqual(['notes.md'])
    expect(fs.readFileSync(brokenPath).equals(INVALID_80)).toBe(true)
  })

  it('单文件资产同样受判定保护：GBK 的 nodes/a.md 被拒绝覆盖，原文件字节不变', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
    const target = path.join(root, '.ocean', 'nodes', 'a.md')
    fs.writeFileSync(target, GBK_NIHAO)
    expect(initReviewGit(root).success).toBe(true)
    const before = md5(fs.readFileSync(target))

    const res = saveAsset(root, {
      kind: 'nodes',
      name: 'a',
      files: [{ relPath: 'a.md', content: '---\nname: a\n---\n\n\uFFFD\uFFFD\uFFFD\n' }],
    })
    expect(res.success).toBe(false)
    expect(res.error).toContain('不是合法 UTF-8')
    expect(fs.readFileSync(target).equals(GBK_NIHAO)).toBe(true)
    expect(md5(fs.readFileSync(target))).toBe(before)
  })

  it('正常 UTF-8 的 .md 不受影响：照常进快照并通过审核落盘', () => {
    const root = tmpRoot()
    seedSkill(root)
    const okPath = writeSkillFile(root, 'scripts/notes.md', '正文 v1\n')
    expect(initReviewGit(root).success).toBe(true)

    const res = saveAsset(root, {
      kind: 'skills',
      name: 's1',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: s1\ndescription: d\n---\n\n正文\n' },
        { relPath: 'scripts/notes.md', content: '正文 v2\n' },
      ],
      replaceScopes: ['scripts'],
    })
    expect(res.queued).toBe(true)
    expect(res.skippedBinaryFiles).toBeUndefined()
    expect(readEntry(root, 'skills', 's1', res.timestamp!)!.files.map((f) => f.relPath).sort())
      .toEqual(['SKILL.md', 'scripts/notes.md'])
    expect(approveEntry(root, 'skills', 's1', res.timestamp!).success).toBe(true)
    expect(fs.readFileSync(okPath, 'utf-8')).toBe('正文 v2\n')
  })

  it('Makefile / .env / 无扩展名脚本按内容进快照，编辑能通过审核落盘', () => {
    const root = tmpRoot()
    seedSkill(root)
    writeSkillFile(root, 'Makefile', 'all:\n\techo hi\n')
    writeSkillFile(root, '.env', 'FOO=1\n')
    writeSkillFile(root, 'scripts/tool', '#!/bin/sh\necho hi\n')
    expect(initReviewGit(root).success).toBe(true)

    // collect 路径：只提交 SKILL.md，线上其它文本文件必须补齐进快照
    const collected = collectLiveAssetFiles(root, 'skills', 's1').map((f) => f.relPath).sort()
    expect(collected).toEqual(['.env', 'Makefile', 'SKILL.md', 'scripts/tool'])

    const res = saveAsset(root, {
      kind: 'skills',
      name: 's1',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: s1\ndescription: d\n---\n\n正文\n' },
        { relPath: 'Makefile', content: 'all:\n\techo EDITED\n' },
      ],
    })
    expect(res.queued).toBe(true)
    const entry = readEntry(root, 'skills', 's1', res.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort()).toEqual(['.env', 'Makefile', 'scripts/tool', 'SKILL.md'].sort())

    expect(approveEntry(root, 'skills', 's1', res.timestamp!).success).toBe(true)
    // 编辑没有被静默丢弃，且提交里含这个「没有文本扩展名」的文件
    expect(fs.readFileSync(path.join(root, '.ocean', 'skills', 's1', 'Makefile'), 'utf-8')).toBe('all:\n\techo EDITED\n')
    const names = execFileSync(
      'git', ['-C', path.join(root, '.ocean'), 'show', '--name-only', '--format=', 'HEAD'], { encoding: 'utf-8' },
    ).split('\n').filter(Boolean).sort()
    // 未改动的 .env / scripts/tool 已在基线提交里，本次提交只含真正变化的两个文件
    expect(names).toEqual(['skills/s1/Makefile', 'skills/s1/SKILL.md'])
    expect(fs.readFileSync(path.join(root, '.ocean', 'skills', 's1', '.env'), 'utf-8')).toBe('FOO=1\n')
    expect(fs.readFileSync(path.join(root, '.ocean', 'skills', 's1', 'scripts', 'tool'), 'utf-8')).toBe('#!/bin/sh\necho hi\n')
  })
})

describe('P1-A 桌面技能草稿加载：文本判定在主进程完成', () => {
  it('listSkillResourceFiles 用同一判定区分文本 / 非文本（含 GBK 的 .md）', () => {
    const root = tmpRoot()
    const skillDir = path.join(root, '.ocean', 'skills', 's1')
    writeSkillFile(root, 'scripts/run.mjs', 'export const x = 1\n')
    writeSkillFile(root, 'scripts/notes.md', GBK_NIHAO)
    writeSkillFile(root, 'scripts/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]))
    writeSkillFile(root, 'scripts/.env', 'FOO=1\n')

    const listing = listSkillResourceFiles(skillDir, 'scripts')
    expect(listing.files).toEqual(['.env', 'logo.png', 'notes.md', 'run.mjs'])
    expect(listing.textFiles).toEqual(['.env', 'run.mjs'])
    expect(listing.nonTextFiles).toEqual(['logo.png', 'notes.md'])
  })
})