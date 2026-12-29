import { describe, expect, it } from 'vitest'
import {
  DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT,
  applyAssetKindToPrompt,
  applyPromptTemplate,
  buildFilesDiff,
  buildUnifiedDiff,
  normalizeCommitScope,
  pickCommitMessage,
  stripFrontmatter,
} from './reviewGit'

describe('reviewGit', () => {
  it('buildUnifiedDiff 输出增删行', () => {
    const diff = buildUnifiedDiff('旧一\n旧二', '旧一\n新二', 'a.md（线上）', 'a.md（待审）')
    const lines = diff.split('\n')
    expect(lines[0]).toBe('--- a.md（线上）')
    expect(lines[1]).toBe('+++ a.md（待审）')
    expect(diff).toContain('  旧一')
    expect(diff).toContain('- 旧二')
    expect(diff).toContain('+ 新二')
  })

  it('空文本一侧不产生空行增量', () => {
    expect(buildUnifiedDiff('', '新增', 'x', 'y')).toBe('--- x\n+++ y\n+ 新增')
    expect(buildUnifiedDiff('删除', '', 'x', 'y')).toBe('--- x\n+++ y\n- 删除')
  })

  it('stripFrontmatter 只去掉 YAML 头', () => {
    expect(stripFrontmatter('---\nname: a\n---\n\n正文')).toBe('\n正文')
    expect(stripFrontmatter('无头部')).toBe('无头部')
  })

  it('buildFilesDiff 逐文件拼接且只看正文', () => {
    const diff = buildFilesDiff([
      {
        path: 'WORKFLOW.md',
        liveContent: '---\nreviewStatus: approved\n---\n旧正文',
        snapshotContent: '---\nreviewStatus: pending\n---\n新正文',
        status: 'modified' as const,
        adds: 1,
        dels: 1,
      },
      {
        path: 'meta-data/flow.json',
        liveContent: null,
        snapshotContent: '{"nodes":[]}',
        status: 'added' as const,
        adds: 1,
        dels: 0,
      },
    ])
    expect(diff).toContain('WORKFLOW.md（线上）')
    expect(diff).toContain('meta-data/flow.json（线上）')
    expect(diff).toContain('- 旧正文')
    expect(diff).toContain('+ 新正文')
    // 审核字段本身不进 diff
    expect(diff).not.toContain('reviewStatus')
    expect(diff).toContain('+ {"nodes":[]}')
  })

  it('applyPromptTemplate 有占位符则替换，无则追加', () => {
    expect(applyPromptTemplate('前\n{{diff}}\n后', 'DIFF')).toBe('前\nDIFF\n后')
    expect(applyPromptTemplate('只有说明', 'DIFF')).toBe('只有说明\n\nDIFF')
    // 默认提示词必须带占位符
    expect(DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT).toContain('{{diff}}')
  })

  it('normalizeCommitScope 把 scope 固定成英文 kind', () => {
    // 模型给了中文 scope → 改成英文 kind
    expect(normalizeCommitScope('docs(节点): 新增待审正文', 'nodes')).toBe('docs(nodes): 新增待审正文')
    // 已是英文则保留 type 与描述
    expect(normalizeCommitScope('feat(nodes): 新增巡检', 'nodes')).toBe('feat(nodes): 新增巡检')
    // 未知 type 回退 chore
    expect(normalizeCommitScope('update(nodes): x', 'skills')).toBe('chore(skills): x')
    // 没有约定前缀 → 整体降级为 chore(kind)
    expect(normalizeCommitScope('新增一段说明', 'workflows')).toBe('chore(workflows): 新增一段说明')
    // 空内容
    expect(normalizeCommitScope('   ', 'knowledges')).toBe('chore(knowledges): 内容变更')
  })

  it('applyAssetKindToPrompt 替换 {{kind}} 并追加英文 scope 要求', () => {
    const prompt = applyAssetKindToPrompt('前\nkind={{kind}}\n后', 'resources')
    expect(prompt).toContain('kind=resources')
    expect(prompt).toContain('（资产类型：resources')
    expect(prompt).toContain('scope 必须写成 resources')
    // 没有占位符时只追加要求
    expect(applyAssetKindToPrompt('说明', 'agents')).toContain('资产类型：agents')
  })

  it('默认提示词要求英文 kind 标识', () => {
    expect(DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT).toContain('nodes / resources / agents / skills / workflows / knowledges')
    expect(DEFAULT_REVIEW_COMMIT_MESSAGE_PROMPT).toContain('不要翻译成中文')
  })

  it('pickCommitMessage 取第一行非空内容并去掉代码块标记', () => {
    expect(pickCommitMessage('```\nfeat(nodes): 新增巡检\n```')).toBe('feat(nodes): 新增巡检')
    expect(pickCommitMessage('\n\n  \nfix(skills): 修正脚本  \n第二行')).toBe('fix(skills): 修正脚本')
    expect(pickCommitMessage('')).toBeNull()
    expect(pickCommitMessage(null)).toBeNull()
    expect(pickCommitMessage('   \n  ')).toBeNull()
  })
})
