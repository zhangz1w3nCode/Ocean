// 只做字段级补丁，不做 YAML 序列化往返：资产 md 里有 store 不感知的字段与注释，往返会丢
const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

function escapeValue(value: string): string {
  return /[:#"\n]/.test(value) ? JSON.stringify(value) : value
}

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
  const m = FM_RE.exec(raw)
  if (!m) return null
  const re = fieldRe(key)
  const line = m[1].split(/\r?\n/).find((l) => re.test(l))
  if (!line) return null
  return stripQuotes(line.slice(line.indexOf(':') + 1))
}

// 只改指定字段，保留注释、字段顺序与未知字段；值传 undefined 表示不设置
export function setFrontmatterFields(raw: string, fields: Record<string, string | undefined>): string {
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined) as [string, string][]
  const m = FM_RE.exec(raw)
  if (!m) {
    const body = entries.map(([k, v]) => `${k}: ${escapeValue(v)}`).join('\n')
    return `---\n${body}\n---\n\n${raw.replace(/^\n+/, '')}`
  }
  const lines = m[1].split(/\r?\n/)
  for (const [key, value] of entries) {
    const re = fieldRe(key)
    const idx = lines.findIndex((l) => re.test(l))
    if (idx >= 0) lines[idx] = `${key}: ${escapeValue(value)}`
    else lines.push(`${key}: ${escapeValue(value)}`)
  }
  return `---\n${lines.join('\n')}\n---\n${raw.slice(m[0].length)}`
}

// 删除 frontmatter 字段（同名字段一律移除），字段不存在时原样返回
export function removeFrontmatterFields(raw: string, keys: string[]): string {
  const m = FM_RE.exec(raw)
  if (!m) return raw
  const res = keys.map(fieldRe)
  const lines = m[1].split(/\r?\n/).filter((l) => !res.some((re) => re.test(l)))
  return `---\n${lines.join('\n')}\n---\n${raw.slice(m[0].length)}`
}