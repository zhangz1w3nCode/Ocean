import { describe, expect, it, beforeAll } from 'vitest'
import { initI18n } from '../i18n'
import { assetSaveReferenceNotices } from './assetSaveReferenceNotice'

beforeAll(async () => {
  await initI18n('zh-CN')
})

describe('assetSaveReferenceNotices', () => {
  it('展示 unresolved/non-asset，跳过 malformed warning 与设计内 ignored，并按展示文案去重', () => {
    const notices = assetSaveReferenceNotices({
      referenceUnresolved: [
        { raw: 'unknown', reason: 'unknown-bare-name' },
        { raw: '[[unclosed', reason: 'malformed-wikilink' },
        // IPC 兜底：即使上游按 relation 留下两条，展示层也只提示一次。
        { raw: 'unknown', reason: 'unknown-bare-name', relation: 'r1' },
      ],
      referenceIgnored: [
        { raw: 'weird/thing', reason: 'non-asset' },
        { raw: 'nodes/local.md', reason: 'local-workflow-node' },
      ],
      referenceWarnings: [
        { code: 'malformed-wikilink', message: '不应展示的重复 malformed' },
        { code: 'invalid-reference-field', message: 'reference 字段不是合法 YAML' },
      ],
    })
    expect(notices).toEqual([
      'reference 字段不是合法 YAML',
      '引用未进入引用图: unknown（未知裸名（技能/流程名称索引中没有））',
      '引用未进入引用图: [[unclosed（畸形 WikiLink）',
      '未识别的引用（不进入引用图）: weird/thing',
    ])
  })
})
