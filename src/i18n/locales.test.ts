import { describe, expect, it } from 'vitest'
import zhCNCommon from './locales/zh-CN/common.json'
import zhCNSettings from './locales/zh-CN/settings.json'
import enUSCommon from './locales/en-US/common.json'
import enUSSettings from './locales/en-US/settings.json'

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

const leafPaths = (node: Json, prefix = ''): { path: string; value: Json }[] => {
  if (Array.isArray(node)) return [{ path: prefix, value: node }]
  if (node && typeof node === 'object') {
    return Object.keys(node).flatMap((key) =>
      leafPaths((node as { [key: string]: Json })[key], prefix ? `${prefix}.${key}` : key),
    )
  }
  return [{ path: prefix, value: node }]
}

const pathsOf = (node: Json) => leafPaths(node).map((leaf) => leaf.path)

const expectParity = (zh: Json, en: Json) => {
  expect(pathsOf(en).sort()).toEqual(pathsOf(zh).sort())
  for (const leaf of leafPaths(en)) {
    if (Array.isArray(leaf.value)) {
      expect(leaf.value.length, leaf.path).toBeGreaterThan(0)
      for (const item of leaf.value) expect(String(item).trim(), leaf.path).not.toBe('')
    } else {
      expect(String(leaf.value).trim(), leaf.path).not.toBe('')
    }
  }
}

// zh / en 两份资源的 key 必须逐一对齐，避免漏翻后英文界面回落到中文 key。
describe('i18n 资源 zh-CN / en-US 对齐', () => {
  it('common 命名空间 key 一致且无空文案', () => {
    expectParity(zhCNCommon as Json, enUSCommon as Json)
  })

  it('settings 命名空间 key 一致且无空文案', () => {
    expectParity(zhCNSettings as Json, enUSSettings as Json)
  })
})
