// 项目级锚点词表（<root>/.ocean/setting/anchors.json）。
// 缺失、不可读、JSON 损坏或字段类型不对时一律回落内置默认；显式空数组保留为空。
// 该文件属于项目设置，不是审核托管资产，不参与 reference doctor 的资产统计。
import fs from 'node:fs'
import path from 'node:path'
import {
  defaultAnchorVocabulary,
  normalizeAnchorVocabulary,
  type AnchorVocabulary,
} from './run-anchor'

export function anchorsConfigPath(root: string): string {
  return path.join(root, '.ocean', 'setting', 'anchors.json')
}

export function readAnchorVocabulary(root: string): AnchorVocabulary {
  try {
    const file = anchorsConfigPath(root)
    if (!fs.existsSync(file)) return defaultAnchorVocabulary()
    return normalizeAnchorVocabulary(JSON.parse(fs.readFileSync(file, 'utf-8')))
  } catch {
    return defaultAnchorVocabulary()
  }
}
