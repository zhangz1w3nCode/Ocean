// 知识库全局索引（INDEX.md）内容生成：纯字符串函数，渲染进程与 electron core 共用，
// 避免「页面生成的树」与「审核通过时重算的树」出现两份实现漂移。

export interface KnowledgeIndexEntry {
  name: string
  category?: string
}

// 树形节点结构
interface TreeNode {
  name: string
  children: Map<string, TreeNode>
  files: string[]
}

/**
 * 根据知识库文件列表动态生成树形目录 markdown 内容
 * 根据 category 路径递归构建嵌套树，用 box-drawing 字符渲染
 */
export const generateKnowledgeIndex = (knowledgeFiles: { name: string; category?: string }[]): string => {
  // 构建树形结构
  const root: TreeNode = { name: '', children: new Map(), files: [] }

  for (const file of knowledgeFiles) {
    const category = file.category || ''
    if (!category) {
      root.files.push(file.name)
    } else {
      const parts = category.split('/')
      let current = root
      for (const part of parts) {
        if (!current.children.has(part)) {
          current.children.set(part, { name: part, children: new Map(), files: [] })
        }
        current = current.children.get(part)!
      }
      current.files.push(file.name)
    }
  }

  // 移除与子目录同名且无自定义内容的文件
  // 仅当同名文件是目录的自动概览（无 description/content）时才移除
  // 有实际内容的同名文件（如 zoloz/zoloz.md）应保留展示
  const removeDuplicateFiles = (node: TreeNode) => {
    for (const child of node.children.values()) {
      removeDuplicateFiles(child)
    }
  }
  removeDuplicateFiles(root)

  const lines: string[] = []

  const renderNode = (node: TreeNode, prefix: string, isRoot: boolean) => {
    const sortedChildren = Array.from(node.children.entries()).sort(([a], [b]) => a.localeCompare(b))
    const sortedFiles = [...node.files].sort()

    // 统一排列：先文件后文件夹
    const items: Array<{ type: 'file'; name: string } | { type: 'dir'; name: string; node: TreeNode }> = []
    for (const fileName of sortedFiles) {
      items.push({ type: 'file', name: `${fileName}.md` })
    }
    for (const [childName, childNode] of sortedChildren) {
      items.push({ type: 'dir', name: childName, node: childNode })
    }

    for (let i = 0; i < items.length; i++) {
      const itemIsLast = i === items.length - 1
      const item = items[i]

      if (isRoot) {
        lines.push(`${item.name}`)
        if (item.type === 'dir') {
          renderNode(item.node, '', false)
        }
      } else {
        const connector = itemIsLast ? '└── ' : '├── '
        lines.push(`${prefix}${connector}${item.name}`)
        if (item.type === 'dir') {
          const childPrefix = prefix + (itemIsLast ? '    ' : '│   ')
          renderNode(item.node, childPrefix, false)
        }
      }
    }
  }

  renderNode(root, '', true)

  // 树形内容放到代码块中，保证 MarkdownRenderer 渲染时保留格式
  let result = '```\n'
  result += lines.join('\n')
  result += '\n```'

  return result
}

