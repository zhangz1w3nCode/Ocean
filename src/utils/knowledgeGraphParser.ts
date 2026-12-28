/**
 * 知识图谱解析工具
 * 用于解析知识内容中的链接关系
 * 支持两种格式：
 * 1. [[xxx.md|关系]] - WikiLink 格式
 * 2. `xxx.md` - 反引号格式（@引用生成）
 */
import i18n from '../i18n'

/**
 * 匹配 [[xxx.md|关系]] 或 [[xxx.md]] 或 [[skill-name|关系]] 格式
 * .md/.mdx 扩展名为可选，兼容纯 skill 名称引用
 * 支持以下情况：
 * - [[知识A.md|引用]] - 带关系名称
 * - [[知识A.md]] - 不带关系名称，默认"关联"
 * - [[./知识A.md|引用]] - 带相对路径前缀
 * - [[knowledges/知识A.md|引用]] - 去点形式（相对 .ocean/，新写入约定）
 * - [[.knowledges/知识A.md|引用]] - 带点形式（存量兼容）
 * - [[{资产根目录}/knowledges/知识A.md|引用]] - 带完整路径前缀（历史格式兼容）
 * - [[`xxx.md`|引用]] - 路径包含反引号的混合格式
 * - [[`skill-name`|引用]] - 纯 skill 名称引用
 */
const WIKI_LINK_REGEX = /\[\[([^\]|]+?)(?:\.(?:md|mdx))?`?(?:\|([^\]]+))?\]\]/g

/**
 * 清理路径中的反引号
 * @param path 原始路径
 * @returns 清理后的路径
 */
function cleanBackticks(path: string): string {
  // 去除首尾的反引号
  return path.replace(/^`+|`+$/g, '')
}

/**
 * 匹配反引号格式的引用
 * 支持以下情况：
 * - `知识A.md` - 简单文件名
 * - `./知识A.md` - 相对路径
 * - `knowledges/知识A.md` - 去点形式（相对 .ocean/，新写入约定）
 * - `.knowledges/知识A.md` - 带点形式（存量兼容）
 * - `{资产根目录}/knowledges/知识A.md` - 完整路径（历史格式兼容）
 * - `{资产根目录}/agents/xxx.md` - 其他业务模块引用
 * - `skill-name` - 纯 skill 名称引用
 */
const BACKTICK_LINK_REGEX = /`([^`]+)`/g

/**
 * 知识链接信息
 */
export interface KnowledgeLink {
  /** 目标知识名称（去除路径和扩展名） */
  targetName: string
  /** 关系名称 */
  relation: string
  /** 在原文中的位置（用于高亮等） */
  position: number
}

/**
 * 从链接路径中提取知识目标名称（支持子目录路径）
 * - knowledges/ocean/backend/api.md -> ocean/backend/api（去点，新写入）
 * - .knowledges/ocean/backend/api.md -> ocean/backend/api（带点，存量兼容）
 * - {资产根目录}/knowledges/backend/api.md -> backend/api（历史格式兼容）
 * - ./backend/api.md -> backend/api
 * - backend/api.md -> backend/api
 * - api.md -> api
 */
const extractTargetName = (cleanedPath: string): string => {
  const pathWithoutExt = cleanedPath.replace(/\.(md|mdx)$/, '')

  // 处理去点形式：knowledges/ocean/xxx -> ocean/xxx
  if (pathWithoutExt.startsWith('knowledges/')) {
    return pathWithoutExt.substring('knowledges/'.length)
  }

  // 处理带点形式（存量兼容）：.knowledges/ocean/xxx -> ocean/xxx
  const sharedKnowledgesIdx = pathWithoutExt.indexOf('.knowledges/')
  if (sharedKnowledgesIdx >= 0) {
    return pathWithoutExt.substring(sharedKnowledgesIdx + '.knowledges/'.length)
  }

  // 处理历史格式完整路径：{资产根目录}/knowledges/backend/api -> backend/api
  const knowledgesIdx = pathWithoutExt.indexOf('/knowledges/')
  if (knowledgesIdx >= 0) {
    return pathWithoutExt.substring(knowledgesIdx + '/knowledges/'.length)
  }

  // 处理相对路径前缀：./backend/api -> backend/api
  if (pathWithoutExt.startsWith('./')) {
    return pathWithoutExt.substring(2)
  }

  return pathWithoutExt
}

/**
 * 解析知识内容中的链接关系
 * 支持两种格式：
 * 1. [[xxx.md|关系]] - WikiLink 格式，支持自定义关系
 * 2. `xxx.md` - 反引号格式（@引用生成），默认关系为"引用"
 * @param content 知识内容
 * @returns 解析出的链接列表
 */
export function parseKnowledgeLinks(content: string): KnowledgeLink[] {
  const links: KnowledgeLink[] = []
  const wikiLinkRanges: Array<{ start: number; end: number }> = []
  let match: RegExpExecArray | null

  // 1. 解析 WikiLink 格式 [[xxx.md|关系]]
  WIKI_LINK_REGEX.lastIndex = 0
  while ((match = WIKI_LINK_REGEX.exec(content)) !== null) {
    const rawPath = match[1].trim()
    const relation = match[2]?.trim() || i18n.t('reference:edge.related')

    // 清理路径中可能存在的反引号（混合格式如 [[`xxx.md`|关系]]）
    const cleanedPath = cleanBackticks(rawPath)
    const targetName = extractTargetName(cleanedPath)

    links.push({
      targetName,
      relation,
      position: match.index,
    })

    // 记录 WikiLink 的位置范围，防止重复解析
    wikiLinkRanges.push({
      start: match.index,
      end: match.index + match[0].length,
    })
  }

  // 2. 解析反引号格式 `xxx.md`（排除已在 WikiLink 中的）
  BACKTICK_LINK_REGEX.lastIndex = 0
  while ((match = BACKTICK_LINK_REGEX.exec(content)) !== null) {
    // 检查这个位置是否在某个 WikiLink 范围内
    const isInWikiLink = wikiLinkRanges.some(
      range => match!.index >= range.start && match!.index < range.end
    )
    if (isInWikiLink) {
      continue // 跳过，已在 WikiLink 中解析
    }

    const rawPath = match[1].trim()
    const cleanedPath = cleanBackticks(rawPath)
    const targetName = extractTargetName(cleanedPath)

    // 检查是否已经解析过相同的目标（避免重复）
    const isDuplicate = links.some(link => link.targetName === targetName)
    if (!isDuplicate) {
      // 根据路径判断关系类型
      // 同时支持带点（.nodes/）与去点（nodes/）两种前缀写法
      let relation = i18n.t('reference:edge.reference')
      if (rawPath.includes('/agents/') || cleanedPath.startsWith('agents/')) {
        relation = i18n.t('reference:edge.agent')
      } else if (rawPath.includes('/nodes/') || rawPath.includes('.nodes/') || cleanedPath.startsWith('nodes/')) {
        relation = i18n.t('reference:edge.node')
      } else if (rawPath.includes('/workflows/') || rawPath.includes('.workflows/') || cleanedPath.startsWith('workflows/')) {
        relation = i18n.t('reference:edge.workflow')
      } else if (rawPath.includes('/resources/') || rawPath.includes('.resources/') || cleanedPath.startsWith('resources/')) {
        relation = i18n.t('reference:edge.resource')
      } else if (rawPath.includes('/abilities/') || cleanedPath.startsWith('abilities/')) {
        relation = i18n.t('reference:edge.ability')
      } else if (rawPath.includes('/skills/') || cleanedPath.startsWith('skills/')) {
        relation = i18n.t('reference:edge.skill')
      } else if (rawPath.includes('/knowledges/') || rawPath.includes('.knowledges/') || cleanedPath.startsWith('knowledges/')) {
        relation = i18n.t('reference:edge.knowledge')
      } else if (!cleanedPath.includes('/') && !cleanedPath.match(/\.(?:md|mdx)$/)) {
        // 纯名称引用（无路径分隔符且无 .md 扩展名）视为技能引用
        relation = i18n.t('reference:edge.skill')
      }

      links.push({
        targetName,
        relation,
        position: match.index,
      })
    }
  }

  return links
}

/**
 * 从链接路径中提取知识名称（支持子目录路径）
 * @param linkPath 链接路径，如 `./知识A.md`、`{资产根目录}/knowledges/知识A.md` 或 `backend/api.md`
 * @returns 知识名称（含子目录路径，如 "backend/api" 或 "知识A"）
 */
export function extractKnowledgeName(linkPath: string): string {
  const cleanedPath = cleanBackticks(linkPath)
  return extractTargetName(cleanedPath)
}