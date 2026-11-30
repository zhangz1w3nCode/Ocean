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
})