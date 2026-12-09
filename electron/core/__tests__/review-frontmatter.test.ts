import { describe, expect, it } from 'vitest'
import { readFrontmatterField, setFrontmatterFields } from '../review-frontmatter'

const raw = `---\nname: 巡检\ndescription: 检查一切\n---\n\n# 正文\n`

describe('review-frontmatter', () => {
  it('替换已有字段，保留其他字段与正文', () => {
    const out = setFrontmatterFields(raw, { reviewStatus: 'pending' })
    expect(out).toContain('name: 巡检')
    expect(out).toContain('description: 检查一切')
    expect(out).toContain('reviewStatus: pending')
    expect(out).toContain('# 正文')
  })

  it('覆盖同名字段而不是重复追加', () => {
    const once = setFrontmatterFields(raw, { reviewStatus: 'pending' })
    const twice = setFrontmatterFields(once, { reviewStatus: 'rejected' })
    expect(twice.match(/reviewStatus:/g)?.length).toBe(1)
    expect(readFrontmatterField(twice, 'reviewStatus')).toBe('rejected')
  })

  it('没有 frontmatter 时前置一个', () => {
    const out = setFrontmatterFields('# 只有正文\n', { reviewStatus: 'pending' })
    expect(out.startsWith('---\n')).toBe(true)
    expect(out).toContain('reviewStatus: pending')
    expect(out).toContain('# 只有正文')
  })

  it('含冒号的值会加引号', () => {
    const out = setFrontmatterFields(raw, { reviewReason: '描述: 不一致' })
    expect(out).toContain('reviewReason: "描述: 不一致"')
  })

  it('缺失字段返回 null', () => {
    expect(readFrontmatterField(raw, 'reviewStatus')).toBeNull()
  })

  it('删除字段时连同它的缩进块一起移除', () => {
    const withNested = `---\nname: n\nowner:\n  team: alpha\n  contact: x\n---\n\n正文\n`
    const out = setFrontmatterFields(withNested, { owner: undefined })
    expect(out).not.toContain('owner')
    expect(out).not.toContain('team: alpha')
    expect(out).toContain('name: n')
    expect(out).toContain('正文')
  })

  it('替换块标量字段时不留下残留缩进行（P2-2）', () => {
    const withBlock = `---\nname: n\ndescription: |\n  line1\n  line2\nstatus: draft\n---\n\n正文\n`
    const out = setFrontmatterFields(withBlock, { description: 'x' })
    expect(out).toContain('description: x')
    expect(out).not.toContain('line1')
    expect(out).not.toContain('line2')
    // 后续顶层字段保留且位置不变
    expect(out.indexOf('status: draft')).toBeGreaterThan(out.indexOf('description: x'))
    expect(out).toContain('\n---\n\n正文\n')
  })

  it('以 - / { / [ / * 等开头的值会被引号化，避免被 YAML 解析成别的类型（P2-3）', () => {
    const out = setFrontmatterFields(raw, { reviewReason: '- 不合格' })
    expect(out).toContain('reviewReason: "- 不合格"')
    expect(readFrontmatterField(out, 'reviewReason')).toBe('- 不合格')
    for (const value of ['{a: b}', '[1, 2]', '*alias', '&anchor', '!tag', '|block', '>folded', '%dir', '@at', ' 前导空格', '尾随 ']) {
      const single = setFrontmatterFields('---\nname: n\n---\n', { reviewReason: value })
      expect(single).toContain(`reviewReason: ${JSON.stringify(value)}`)
      expect(readFrontmatterField(single, 'reviewReason')).toBe(value)
    }
  })

  it('普通值保持不加引号，空值与 YAML 保留字加引号', () => {
    const out = setFrontmatterFields(raw, { reviewStatus: 'pending', a: '', b: 'true', c: '123', d: 'a b' })
    expect(out).toContain('reviewStatus: pending')
    expect(out).toContain('a: ""')
    expect(out).toContain('b: "true"')
    expect(out).toContain('c: "123"')
    expect(out).toContain('d: a b')
  })

  it('空更新是逐字节幂等的', () => {
    expect(setFrontmatterFields(raw, {})).toBe(raw)
  })
})