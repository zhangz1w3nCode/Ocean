import type { KnowledgeFile } from '../types'

/**
 * 知识列表过滤（桌面端唯一过滤入口）：排除全局索引 INDEX.md，只保留命中搜索词的知识。
 * 线上知识即已通过，不按任何审核状态过滤；审核只发生在队列（pending/rejected）里。
 */
export function filterKnowledgeFiles(
  knowledgeFiles: KnowledgeFile[],
  searchQuery: string,
): KnowledgeFile[] {
  const query = searchQuery.toLowerCase()
  return knowledgeFiles
    .filter((k) => k.name.toLowerCase() !== 'index') // 排除全局索引
    .filter((knowledge) => {
      return (
        knowledge.name.toLowerCase().includes(query) ||
        knowledge.summary?.toLowerCase().includes(query) ||
        knowledge.content?.toLowerCase().includes(query) ||
        knowledge.category?.toLowerCase().includes(query) ||
        knowledge.tags?.some((tag) => tag.toLowerCase().includes(query))
      )
    })
}