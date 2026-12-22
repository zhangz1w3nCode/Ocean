// 只做字段级补丁，不做 YAML 序列化往返：资产 md 里有 store 不感知的字段与注释，往返会丢
import { formatYamlScalar, patchFrontmatter, splitFrontmatter } from './frontmatter-patch'

function stripQuotes(value: string): string {
  const v = value.trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1)
  return v
}

function fieldRe(key: string): RegExp {
  return new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`)
}

// 读取 frontmatter 单字段；不存在或整篇无 frontmatter 时返回 null
export function readFrontmatterField(raw: string, key: string): string | null {
  const parts = splitFrontmatter(raw)
  if (!parts.hasFrontmatter) return null
  const re = fieldRe(key)
  const line = parts.fields.split(/\r?\n/).find((l) => re.test(l))
  if (!line) return null
  return stripQuotes(line.slice(line.indexOf(':') + 1))
}

// 只改指定字段，保留注释、字段顺序与未知字段；值传 undefined 表示删除该字段。
// 替换多行字段（块标量 / 嵌套映射）时会把后续缩进残行一并吞掉（见 frontmatter-patch）。
export function setFrontmatterFields(raw: string, fields: Record<string, string | undefined>): string {
  const parts = splitFrontmatter(raw)
  if (!parts.hasFrontmatter) {
    const entries = Object.entries(fields).filter(([, v]) => v !== undefined) as [string, string][]
    const body = entries.map(([k, v]) => `${k}: ${formatYamlScalar(v)}`).join('\n')
    return `---\n${body}\n---\n\n${raw.replace(/^\n+/, '')}`
  }
  const patch: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(fields)) patch[key] = value
  return patchFrontmatter(raw, patch)
}