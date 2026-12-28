// 项目级界面语言（<root>/.ocean/setting/general.json 的 language）。
// 主进程侧生成「产品内置内容」（如 WORKFLOW.md 模板）时用它选语言；渲染层另有一份
// src/utils/storage.ts 的读取实现（走 IPC），两边共享同一份语义：缺失/非法一律 zh-CN。
import fs from 'node:fs'
import path from 'node:path'

export type ProjectLanguage = 'zh-CN' | 'en-US'

export const normalizeProjectLanguage = (value: unknown): ProjectLanguage =>
  value === 'en-US' ? 'en-US' : 'zh-CN'

export function readProjectLanguage(root: string): ProjectLanguage {
  try {
    const file = path.join(root, '.ocean', 'setting', 'general.json')
    if (!fs.existsSync(file)) return 'zh-CN'
    return normalizeProjectLanguage(JSON.parse(fs.readFileSync(file, 'utf-8'))?.language)
  } catch {
    return 'zh-CN'
  }
}
