/**
 * 从知识文件 frontmatter 原文字面量中删除已废弃的 status 行（惰性清理）。
 * 只处理第一个 YAML 头内部的顶格 key，保留其余字段、注释与顺序；
 * 文件在下一次编辑保存时自然去掉旧 status。
 */
export function stripKnowledgeStatusLine(frontmatter: string): string {
  if (!frontmatter.startsWith('---\n')) return frontmatter
  const close = frontmatter.indexOf('\n---\n')
  if (close < 0) return frontmatter
  const head = frontmatter.slice(0, close)
  const tail = frontmatter.slice(close)
  const lines = head.split('\n').filter((line) => !/^status:/.test(line))
  return `${lines.join('\n')}${tail}`
}