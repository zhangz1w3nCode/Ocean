import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { initReviewGit, isManaged, managedState, readReviewConfig, writeReviewConfig, DEFAULT_BRANCH } from '../review-git'
import { saveAsset, structuralWriteBlock } from '../asset-write'
import { listQueue, readEntry } from '../review-queue'
import { approveEntry, getEntryDetail, rejectEntry } from '../review-actions'
import { nextTimestamp } from '../review-paths'
import * as wf from '../workflow'
import { readDraft, workflowDraftPath } from '../workflow-draft'

/**
 * 审核链路加固回归（P1-1 / P1-2 / P1-3 / P2-4 / P2-5 / P2-6 / P2-9 / P2-10 / P2-12 / P2-13）。
 * 全部落在真实 tmp 项目 + 真实 git 仓库，断言的是「用户能看到的结果」而不是函数被调用。
 */

const tmpRoot = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-hardening-'))
const md5 = (buf: Buffer): string => createHash('md5').update(buf).digest('hex')

function seedNode(root: string, name: string, content: string): void {
  fs.mkdirSync(path.join(root, '.ocean', 'nodes'), { recursive: true })
  fs.writeFileSync(path.join(root, '.ocean', 'nodes', `${name}.md`), content, 'utf-8')
}

function managedRoot(): string {
  const root = tmpRoot()
  fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
  expect(initReviewGit(root).success).toBe(true)
  return root
}

function nodeFiles(name: string, content: string) {
  return [{ relPath: `${name}.md`, content }]
}

describe('P1-1 目录型资产：二进制不进快照、通过后线上原文件不变', () => {
  it('技能目录里的 PNG 不参与 diff，approve 后 md5 与字节完全一致', () => {
    const root = tmpRoot()
    const skillDir = path.join(root, '.ocean', 'skills', 's1')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: s1\ndescription: d\n---\n\n正文\n', 'utf-8')
    // 13 字节 PNG 头 + 非 UTF-8 字节（历史上会被 UTF-8 读写破坏成 21 字节）
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x01, 0x02])
    const pngPath = path.join(skillDir, 'logo.png')
    fs.writeFileSync(pngPath, png)
    const beforeMd5 = md5(png)

    expect(initReviewGit(root).success).toBe(true)
    const res = saveAsset(root, {
      kind: 'skills',
      name: 's1',
      files: [{ relPath: 'SKILL.md', content: '---\nname: s1\ndescription: d\n---\n\n新正文\n' }],
    })
    expect(res.queued).toBe(true)

    // 快照只含文本文件
    const entry = readEntry(root, 'skills', 's1', res.timestamp!)!
    expect(entry.files.map((f) => f.relPath)).toEqual(['SKILL.md'])

    // 详情：二进制文件单独标注，不进 diff
    const detail = getEntryDetail(root, 'skills', 's1', res.timestamp!)
    expect(detail.success).toBe(true)
    expect(detail.files!.map((f) => f.path)).toEqual(['SKILL.md'])
    expect(detail.binaryFiles).toEqual(['logo.png'])

    expect(approveEntry(root, 'skills', 's1', res.timestamp!).success).toBe(true)
    const after = fs.readFileSync(pngPath)
    expect(after.length).toBe(png.length)
    expect(md5(after)).toBe(beforeMd5)
    expect(after.equals(png)).toBe(true)

    // 通过只提交该资产里的文本文件，PNG 不进提交
    const names = execFileSync(
      'git', ['-C', path.join(root, '.ocean'), 'show', '--name-only', '--format=', 'HEAD'], { encoding: 'utf-8' },
    ).split('\n').filter(Boolean).sort()
    expect(names).toEqual(['skills/s1/SKILL.md'])
  })

  it('调用方把二进制当文本传进来时被丢弃（skippedBinaryFiles），线上文件不变', () => {
    const root = tmpRoot()
    const skillDir = path.join(root, '.ocean', 'skills', 's3')
    fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: s3\n---\n\n正文\n', 'utf-8')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x01])
    const pngPath = path.join(skillDir, 'scripts', 'logo.png')
    fs.writeFileSync(pngPath, png)
    expect(initReviewGit(root).success).toBe(true)

    // 技能编辑器草稿会把目录里的文件读成字符串再提交：PNG 变成替换字符
    const res = saveAsset(root, {
      kind: 'skills',
      name: 's3',
      files: [
        { relPath: 'SKILL.md', content: '---\nname: s3\n---\n\n改\n' },
        { relPath: 'scripts/logo.png', content: '\uFFFD\uFFFDgarbage' },
        { relPath: 'scripts/run.mjs', content: 'export const x = 1\n' },
      ],
      replaceScopes: ['scripts'],
    })
    expect(res.queued).toBe(true)
    expect(res.skippedBinaryFiles).toEqual(['scripts/logo.png'])
    const entry = readEntry(root, 'skills', 's3', res.timestamp!)!
    expect(entry.files.map((f) => f.relPath).sort()).toEqual(['SKILL.md', 'scripts/run.mjs'])

    expect(approveEntry(root, 'skills', 's3', res.timestamp!).success).toBe(true)
    expect(fs.readFileSync(pngPath).equals(png)).toBe(true)
    expect(fs.readFileSync(path.join(skillDir, 'scripts', 'run.mjs'), 'utf-8')).toBe('export const x = 1\n')
  })

  it('扩展名是 .md 但内容不是合法 UTF-8 的文件同样按二进制处理', () => {
    const root = tmpRoot()
    const skillDir = path.join(root, '.ocean', 'skills', 's2')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: s2\n---\n\n正文\n', 'utf-8')
    const broken = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0x42])
    const brokenPath = path.join(skillDir, 'notes.md')
    fs.writeFileSync(brokenPath, broken)
    expect(initReviewGit(root).success).toBe(true)

    const res = saveAsset(root, {
      kind: 'skills',
      name: 's2',
      files: [{ relPath: 'SKILL.md', content: '---\nname: s2\n---\n\n改\n' }],
    })
    expect(res.queued).toBe(true)
    expect(readEntry(root, 'skills', 's2', res.timestamp!)!.files.map((f) => f.relPath)).toEqual(['SKILL.md'])
    expect(approveEntry(root, 'skills', 's2', res.timestamp!).success).toBe(true)
    expect(fs.readFileSync(brokenPath).equals(broken)).toBe(true)
  })
})

describe('P1-2 git 不可用/仓库损坏不得静默降级为未托管', () => {
  const originalPath = process.env.PATH
  afterEach(() => {
    process.env.PATH = originalPath
  })

  it('PATH 里没有 git 时 saveAsset 失败且线上文件未变', () => {
    const root = managedRoot()
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    // 基线之后写入的线上内容（模拟用户已经看到的版本）
    fs.writeFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), '---\nname: a\n---\n\nv1\n')
    const before = fs.readFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), 'utf-8')

    process.env.PATH = '/nonexistent-bin'
    expect(managedState(root)).toBe('error')
    const res = saveAsset(root, { kind: 'nodes', name: 'a', files: nodeFiles('a', '---\nname: a\n---\n\nv2\n') })

    process.env.PATH = originalPath
    expect(res.success).toBe(false)
    expect(res.error).toContain('托管仓库不可用')
    expect(res.queued).toBeUndefined()
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), 'utf-8')).toBe(before)
    expect(listQueue(root, 'pending')).toHaveLength(0)
  })

  it('结构性守卫（CLI/IPC 共用）：未托管放行，托管拒绝，仓库损坏时带 git 错误', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    expect(structuralWriteBlock(root, '删除')).toBeNull()

    expect(initReviewGit(root).success).toBe(true)
    expect(structuralWriteBlock(root, '删除')).toContain('审核托管中暂不支持删除')

    const gitDir = path.join(root, '.ocean', '.git')
    fs.rmSync(gitDir, { recursive: true, force: true })
    fs.writeFileSync(gitDir, 'garbage', 'utf-8')
    const blocked = structuralWriteBlock(root, '删除')
    expect(blocked).toContain('托管仓库不可用')
    expect(blocked).toContain('已拒绝删除')
  })

  it('.ocean/.git 损坏时 save/approve/reject 全部失败（不直写线上）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    expect(initReviewGit(root).success).toBe(true)
    // 先正常入队一条，再把仓库弄坏
    const queued = saveAsset(root, { kind: 'nodes', name: 'a', files: nodeFiles('a', '---\nname: a\n---\n\nv2\n') })
    expect(queued.queued).toBe(true)

    const gitDir = path.join(root, '.ocean', '.git')
    fs.rmSync(gitDir, { recursive: true, force: true })
    fs.writeFileSync(gitDir, 'garbage', 'utf-8')

    expect(isManaged(root)).toBe(false)
    expect(managedState(root)).toBe('error')

    const saveRes = saveAsset(root, { kind: 'nodes', name: 'a', files: nodeFiles('a', '---\nname: a\n---\n\nv3\n') })
    expect(saveRes.success).toBe(false)
    expect(saveRes.error).toContain('托管仓库不可用')

    const approveRes = approveEntry(root, 'nodes', 'a', queued.timestamp!)
    expect(approveRes.success).toBe(false)
    expect(approveRes.error).toContain('托管仓库不可用')

    const rejectRes = rejectEntry(root, 'nodes', 'a', queued.timestamp!, '不合格')
    expect(rejectRes.success).toBe(false)
    expect(rejectRes.error).toContain('托管仓库不可用')

    // 线上仍是基线内容，没被直写
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), 'utf-8')).toContain('v1')
  })
})

describe('P2-4 同毫秒并发入队拿到不同时间戳目录', () => {
  it('Date.now 被冻结时两次入队仍得到两个目录', () => {
    const root = managedRoot()
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1796000000000)
    try {
      const a = saveAsset(root, { kind: 'nodes', name: 'x', files: nodeFiles('x', '---\nname: x\n---\n\n1\n') })
      const b = saveAsset(root, { kind: 'nodes', name: 'x', files: nodeFiles('x', '---\nname: x\n---\n\n2\n') })
      expect(a.timestamp).toBe('1796000000000')
      expect(b.timestamp).toBe('1796000000001')
      expect(listQueue(root, 'pending')).toHaveLength(2)
    } finally {
      spy.mockRestore()
    }
  })

  it('nextTimestamp 用 mkdir 占位：目录已存在时递增重试', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocean-ts-'))
    expect(nextTimestamp(dir, 1000)).toBe('1000')
    expect(nextTimestamp(dir, 1000)).toBe('1001')
    expect(fs.existsSync(path.join(dir, '1001'))).toBe(true)
  })
})

describe('P2-5 全数字资产名仍能在队列里看到并通过', () => {
  it('nodes/1234567890 的 pending 快照可见且可 approve', () => {
    const root = managedRoot()
    const res = saveAsset(root, {
      kind: 'nodes',
      name: '1234567890',
      files: nodeFiles('1234567890', '---\nname: 1234567890\n---\n\n正文\n'),
    })
    expect(res.queued).toBe(true)
    const pending = listQueue(root, 'pending')
    expect(pending.map((e) => e.name)).toEqual(['1234567890'])
    expect(approveEntry(root, 'nodes', '1234567890', res.timestamp!).success).toBe(true)
    expect(fs.existsSync(path.join(root, '.ocean', 'nodes', '1234567890.md'))).toBe(true)
  })
})

describe('P2-6 越序通过不得静默回退内容', () => {
  it('先通过新快照再通过旧快照被拒绝，force 才放行', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    seedNode(root, 'a', '---\nname: a\n---\n\nv1\n')
    expect(initReviewGit(root).success).toBe(true)
    const t1 = saveAsset(root, { kind: 'nodes', name: 'a', files: nodeFiles('a', '---\nname: a\n---\n\nv2\n') }).timestamp!
    const t2 = saveAsset(root, { kind: 'nodes', name: 'a', files: nodeFiles('a', '---\nname: a\n---\n\nv3\n') }).timestamp!
    expect(Number(t2)).toBeGreaterThan(Number(t1))

    const blocked = approveEntry(root, 'nodes', 'a', t1)
    expect(blocked.success).toBe(false)
    expect(blocked.error).toContain(t2)

    // 通过最新快照正常
    expect(approveEntry(root, 'nodes', 'a', t2).success).toBe(true)
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), 'utf-8')).toContain('v3')

    // 旧快照已被 force 允许（显式覆盖）
    const forced = approveEntry(root, 'nodes', 'a', t1, { force: true })
    expect(forced.success).toBe(true)
    expect(fs.readFileSync(path.join(root, '.ocean', 'nodes', 'a.md'), 'utf-8')).toContain('v2')
  })
})

describe('P2-9 分支名在写配置处统一校验', () => {
  it('writeReviewConfig 拒绝非法分支名且不落盘', () => {
    const root = tmpRoot()
    const res = writeReviewConfig(root, { ...readReviewConfig(root), branch: 'bad..name' })
    expect(res.success).toBe(false)
    expect(res.error).toContain('非法的分支名')
    expect(fs.existsSync(path.join(root, '.ocean', 'review-git.json'))).toBe(false)
    expect(readReviewConfig(root).branch).toBe(DEFAULT_BRANCH)
  })

  it('配置文件里已有非法分支名时 init 直接失败（不执行 git init -b）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean'), { recursive: true })
    fs.writeFileSync(
      path.join(root, '.ocean', 'review-git.json'),
      JSON.stringify({ branch: '--upload-pack=evil' }),
      'utf-8',
    )
    const res = initReviewGit(root)
    expect(res.success).toBe(false)
    expect(res.error).toContain('非法的分支名')
    expect(fs.existsSync(path.join(root, '.ocean', '.git'))).toBe(false)
  })
})

describe('P2-10 嵌套仓库递归检测', () => {
  it('深层 .git（skills/x/vendor/.git）会被拦截并报出路径', () => {
    const root = tmpRoot()
    const nested = path.join(root, '.ocean', 'skills', 'x', 'vendor', '.git')
    fs.mkdirSync(nested, { recursive: true })
    const res = initReviewGit(root)
    expect(res.success).toBe(false)
    expect(res.error).toContain('.ocean/skills/x/vendor/.git')
  })

  it('workflows/*/instance 下的 .git 不算嵌套仓库（运行期目录不入库）', () => {
    const root = tmpRoot()
    fs.mkdirSync(path.join(root, '.ocean', 'workflows', 'w1', 'instance', '.git'), { recursive: true })
    fs.mkdirSync(path.join(root, '.ocean', 'workflows', 'w1', 'meta-data'), { recursive: true })
    fs.writeFileSync(path.join(root, '.ocean', 'workflows', 'w1', 'WORKFLOW.md'), '---\nname: w1\n---\n')
    const res = initReviewGit(root)
    expect(res.success).toBe(true)
  })
})

describe('P2-12 只有知识允许名字里带 /', () => {
  it('nodes 的 a/b 被拒绝并给出清晰错误', () => {
    const root = tmpRoot()
    const res = saveAsset(root, { kind: 'nodes', name: 'a/b', files: [{ relPath: 'b.md', content: '# b\n' }] })
    expect(res.success).toBe(false)
    expect(res.error).toContain('/')
    expect(fs.existsSync(path.join(root, '.ocean', 'nodes', 'a', 'b.md'))).toBe(false)
  })

  it('workflow create a/b 被拒绝', () => {
    const root = tmpRoot()
    expect(() => wf.create(root, 'a/b')).toThrow(/非法工作流名/)
  })

  it('knowledges 的 a/b 仍可写入子目录', () => {
    const root = tmpRoot()
    const res = saveAsset(root, {
      kind: 'knowledges',
      name: 'a/b',
      files: [{ relPath: 'a/b.md', content: '---\nname: b\n---\n\n正文\n' }],
    })
    expect(res.success).toBe(true)
    expect(fs.existsSync(path.join(root, '.ocean', 'knowledges', 'a', 'b.md'))).toBe(true)
  })
})

describe('P2-13 workflow id 不漂移（桌面旧 flow.json → CLI 编辑 → 保存）', () => {
  it('flow.json 缺 id/name 时用 WORKFLOW.md 的 id 回填，保存后 md/json 的 id 都不变', () => {
    const root = tmpRoot()
    const dir = path.join(root, '.ocean', 'workflows', 'wf1')
    fs.mkdirSync(path.join(dir, 'meta-data'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'WORKFLOW.md'),
      '---\nid: wf-1\nname: wf1\ndescription: 旧流程\n---\n\n# wf1\n',
      'utf-8',
    )
    // 桌面端旧版本生成的 flow.json：只有 nodes/edges
    fs.writeFileSync(
      path.join(dir, 'meta-data', 'flow.json'),
      JSON.stringify({
        nodes: [
          { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { label: '开始' } },
          { id: 'end-1', type: 'end', position: { x: 1, y: 0 }, data: { label: '结束' } },
        ],
        edges: [{ id: 'e1', source: 'start-1', target: 'end-1', type: 'default' }],
      }, null, 2),
      'utf-8',
    )
    expect(initReviewGit(root).success).toBe(true)

    // 任意一次编辑都从 ensureDraft 派生草稿；id 必须在派生时就固化（generate 只做布局，不改图结构）
    wf.generate(root, 'wf1')
    const draft = readDraft(root, 'wf1')!
    expect(draft.flow.id).toBe('wf-1')
    expect(draft.flow.name).toBe('wf1')

    const saved = wf.save(root, 'wf1')
    expect(saved.queued).toBe(true)
    const queued = listQueue(root, 'pending')[0]
    const snapMd = queued.files.find((f) => f.relPath === 'WORKFLOW.md')!.content
    const snapFlow = JSON.parse(queued.files.find((f) => f.relPath === 'meta-data/flow.json')!.content)
    expect(snapMd).toContain('id: wf-1')
    expect(snapFlow.id).toBe('wf-1')
    expect(snapFlow.name).toBe('wf1')

    expect(approveEntry(root, 'workflows', 'wf1', queued.timestamp).success).toBe(true)
    const liveMd = fs.readFileSync(path.join(dir, 'WORKFLOW.md'), 'utf-8')
    expect(liveMd).toContain('id: wf-1')
    expect(wf.workflowId(root, 'wf1')).toBe('wf-1')
    expect(fs.existsSync(workflowDraftPath(root, 'wf1'))).toBe(false)
  })
})