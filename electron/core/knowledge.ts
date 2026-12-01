import * as fs from 'node:fs'
import * as path from 'node:path'
import { assetDir } from './paths'
import { type SaveAssetResult, assertSaved, saveAsset } from './asset-write'
import { alignToBranchHead, isManaged } from './review-git'

const EXCLUDED_DIRS = new Set(['.git', '.svn', '.hg', '.DS_Store', 'node_modules'])

export function dir(root: string): string {
  return assetDir(root, 'knowledges')
}

export function list(root: string): string[] {
  const d = dir(root)
  if (!fs.existsSync(d)) return []
  const result: string[] = []
  scanDir(d, d, result)
  return result.sort()
}

function scanDir(dir: string, baseDir: string, result: string[]): void {
  if (!fs.existsSync(dir)) return
  for (const item of fs.readdirSync(dir)) {
    if (EXCLUDED_DIRS.has(item) || item.startsWith('.')) continue
    const fullPath = path.join(dir, item)
    const stat = fs.statSync(fullPath)
    if (stat.isDirectory()) {
      scanDir(fullPath, baseDir, result)
    } else if (item.endsWith('.md')) {
      result.push(path.relative(baseDir, fullPath))
    }
  }
}

export function read(root: string, relPath: string): string {
  const filePath = path.join(dir(root), relPath.endsWith('.md') ? relPath : `${relPath}.md`)
  return fs.readFileSync(filePath, 'utf-8')
}

// 托管开启时先对齐 HEAD：读到的编辑基线必须等于托管分支最新（D3）
function ensureBaseline(root: string): void {
  if (!isManaged(root)) return
  const aligned = alignToBranchHead(root)
  if (!aligned.success) throw new Error(aligned.error || '无法对齐托管分支 HEAD')
}

export function create(root: string, relPath: string, content: string, opts?: {
  summary?: string
  tags?: string[]
}): SaveAssetResult {
  const d = dir(root)
  const filePath = path.join(d, relPath.endsWith('.md') ? relPath : `${relPath}.md`)
  if (fs.existsSync(filePath)) throw new Error(`知识已存在: ${relPath}`)
  const name = path.basename(filePath, '.md')
  const domain = path.dirname(path.relative(d, filePath))
  let fm = `---\nname: ${name}\n`
  // domain = 知识所在文件夹（相对 .ocean/knowledges），根目录下的知识无 domain
  if (domain !== '.') fm += `domain: ${domain}\n`
  if (opts?.summary) fm += `summary: ${opts.summary}\n`
  if (opts?.tags && opts.tags.length > 0) {
    fm += `tags: [${opts.tags.join(', ')}]\n`
  }
  fm += `---\n\n${content}\n`
  return assertSaved(saveAsset(root, {
    kind: 'knowledges',
    name: path.relative(d, filePath).replace(/\.md$/, ''),
    files: [{ relPath: path.relative(d, filePath).split(path.sep).join('/'), content: fm }],
    source: 'create',
  }))
}

export function update(root: string, relPath: string, content: string, opts?: {
  summary?: string
  tags?: string[]
}): SaveAssetResult {
  ensureBaseline(root)
  const filePath = path.join(dir(root), relPath.endsWith('.md') ? relPath : `${relPath}.md`)
  if (!fs.existsSync(filePath)) throw new Error(`知识不存在: ${relPath}`)
  const raw = fs.readFileSync(filePath, 'utf-8')
  const { fields } = parseFrontmatter(raw)
  if (opts?.summary !== undefined) {
    if (opts.summary) {
      fields.summary = opts.summary
    } else {
      delete fields.summary
    }
    // 历史 description 字段统一迁移为 summary
    delete fields.description
  }
  if (opts?.tags !== undefined) {
    if (opts.tags.length > 0) {
      fields.tags = `[${opts.tags.join(', ')}]`
    } else {
      delete fields.tags
    }
  }
  // 更新不再改任何审核字段：审核状态只由队列的 reviewStatus 承担（与其它五类资产一致）
  // domain 字段与文件实际位置保持一致（兼容无 domain 字段的历史知识）
  const fileDomain = path.dirname(path.relative(dir(root), filePath))
  if (fileDomain !== '.') {
    fields.domain = fileDomain
  } else {
    delete fields.domain
  }
  const updated = buildFrontmatter(fields, content)
  const d = dir(root)
  return assertSaved(saveAsset(root, {
    kind: 'knowledges',
    name: path.relative(d, filePath).replace(/\.md$/, ''),
    files: [{ relPath: path.relative(d, filePath).split(path.sep).join('/'), content: updated }],
    source: 'update',
  }))
}

export function del(root: string, relPath: string): void {
  const filePath = path.join(dir(root), relPath.endsWith('.md') ? relPath : `${relPath}.md`)
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
}

// --- domain 管理（domain 即 .ocean/knowledges 下的文件夹）---

function resolveDomainDir(root: string, name: string): string {
  const d = path.resolve(dir(root))
  const target = path.resolve(d, name)
  if (target === d || !target.startsWith(d + path.sep)) {
    throw new Error(`非法的 domain 路径: ${name}`)
  }
  return target
}

export function createDomain(root: string, name: string): void {
  const target = resolveDomainDir(root, name)
  if (fs.existsSync(target)) throw new Error(`domain 已存在: ${name}`)
  fs.mkdirSync(target, { recursive: true })
}

export interface DomainInfo {
  domain: string // 相对 .ocean/knowledges 的目录路径
  count: number // 直接位于该目录的知识数
}

function listDomains(root: string): DomainInfo[] {
  const d = dir(root)
  if (!fs.existsSync(d)) return []
  const result: DomainInfo[] = []
  scanDomains(d, d, result)
  return result.sort((a, b) => a.domain.localeCompare(b.domain))
}

function scanDomains(dir: string, baseDir: string, result: DomainInfo[]): void {
  for (const item of fs.readdirSync(dir)) {
    if (EXCLUDED_DIRS.has(item) || item.startsWith('.')) continue
    const fullPath = path.join(dir, item)
    if (!fs.statSync(fullPath).isDirectory()) continue
    const rel = path.relative(baseDir, fullPath)
    let count = 0
    for (const f of fs.readdirSync(fullPath)) {
      if (f.endsWith('.md')) count++
    }
    result.push({ domain: rel, count })
    scanDomains(fullPath, baseDir, result)
  }
}

export function searchDomains(root: string, keyword: string): DomainInfo[] {
  if (!keyword || keyword.trim() === '') return []
  const kw = keyword.trim().toLowerCase()
  return listDomains(root).filter(d => d.domain.toLowerCase().includes(kw))
}

// 列出指定 domain 子树下的全部知识（相对 .ocean/knowledges 的路径，含 .md）
export interface DomainNode {
  domain: string // 相对 .ocean/knowledges 的目录路径
  knowledges: string[] // 直接位于该目录的知识（相对 .ocean/knowledges 完整路径）
  subdomains: DomainNode[] // 子 domain 节点（递归）
}

function buildDomainNode(baseDir: string, domainDir: string): DomainNode {
  const knowledges: string[] = []
  const subdomains: DomainNode[] = []
  for (const item of fs.readdirSync(domainDir)) {
    if (EXCLUDED_DIRS.has(item) || item.startsWith('.')) continue
    const fullPath = path.join(domainDir, item)
    if (fs.statSync(fullPath).isDirectory()) {
      subdomains.push(buildDomainNode(baseDir, fullPath))
    } else if (item.endsWith('.md')) {
      knowledges.push(path.relative(baseDir, fullPath))
    }
  }
  knowledges.sort()
  subdomains.sort((a, b) => a.domain.localeCompare(b.domain))
  return { domain: path.relative(baseDir, domainDir), knowledges, subdomains }
}

export function listDomainTree(root: string): DomainNode[] {
  const d = path.resolve(dir(root))
  if (!fs.existsSync(d)) return []
  const nodes: DomainNode[] = []
  for (const item of fs.readdirSync(d)) {
    if (EXCLUDED_DIRS.has(item) || item.startsWith('.')) continue
    const fullPath = path.join(d, item)
    if (!fs.statSync(fullPath).isDirectory()) continue
    nodes.push(buildDomainNode(d, fullPath))
  }
  return nodes.sort((a, b) => a.domain.localeCompare(b.domain))
}

export function listDomainSubtree(root: string, name: string): DomainNode {
  const d = path.resolve(dir(root))
  const target = resolveDomainDir(root, name)
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
    throw new Error(`domain 不存在: ${name}`)
  }
  return buildDomainNode(d, target)
}

export function updateDomain(root: string, oldName: string, newName: string): void {
  const d = path.resolve(dir(root))
  const oldDir = resolveDomainDir(root, oldName)
  const newDir = resolveDomainDir(root, newName)
  if (!fs.existsSync(oldDir)) throw new Error(`domain 不存在: ${oldName}`)
  if (fs.existsSync(newDir)) throw new Error(`domain 已存在: ${newName}`)
  if (newDir.startsWith(oldDir + path.sep)) throw new Error('新 domain 不能是旧 domain 的子路径')
  if (oldDir.startsWith(newDir + path.sep)) throw new Error('新 domain 不能是旧 domain 的父路径')
  fs.mkdirSync(path.dirname(newDir), { recursive: true })
  fs.renameSync(oldDir, newDir)
  // 刷新受影响知识的 domain 字段与子树内部 wikilink（含子目录）
  refreshDomainFields(d, newDir, oldName, newName)
  // 重写子树外其他知识中指向旧 domain 的 wikilink
  rewriteExternalLinks(root, d, newDir, oldName, newName)
}

function refreshDomainFields(baseDir: string, targetDir: string, oldName: string, newName: string): void {
  for (const item of fs.readdirSync(targetDir)) {
    if (EXCLUDED_DIRS.has(item) || item.startsWith('.')) continue
    const fullPath = path.join(targetDir, item)
    const stat = fs.statSync(fullPath)
    if (stat.isDirectory()) {
      refreshDomainFields(baseDir, fullPath, oldName, newName)
    } else if (item.endsWith('.md')) {
      const raw = fs.readFileSync(fullPath, 'utf-8')
      // 仅改写带合法 frontmatter 的知识文件，非知识 .md 保持原样
      if (!/^---\n[\s\S]*?\n---\n?/.test(raw)) continue
      const fileDomain = path.dirname(path.relative(baseDir, fullPath))
      const { fields, body } = parseFrontmatter(raw)
      fields.domain = fileDomain
      const newBody = rewriteDomainLinks(body, oldName, newName)
      fs.writeFileSync(fullPath, buildFrontmatter(fields, newBody), 'utf-8')
    }
  }
}

// 重写正文中 wikilink 指向旧 domain 的路径前缀（纯文件名引用不受影响）
function rewriteDomainLinks(body: string, oldName: string, newName: string): string {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const prefixRe = new RegExp(`(^|\\/)${esc(oldName)}\\/`)
  return body.replace(/\[\[([^\]|]+?)(\.(?:md|mdx))?(\|[^\]]+)?\]\]/g, (m, rawTarget: string, ext: string, alias: string) => {
    const tick = rawTarget.includes('`')
    const t = rawTarget.trim().replace(/^`+|`+$/g, '')
    if (!prefixRe.test(t)) return m
    const replaced = t.replace(prefixRe, (_mm: string, p1: string) => `${p1}${newName}/`)
    return `[[${tick ? '`' + replaced + '`' : replaced}${ext || ''}${alias || ''}]]`
  })
}

// 重写移动子树之外其他知识中指向旧 domain 的 wikilink
function rewriteExternalLinks(root: string, baseDir: string, movedDir: string, oldName: string, newName: string): void {
  const movedRel = path.relative(baseDir, movedDir)
  for (const relPath of list(root)) {
    if (relPath.startsWith(movedRel + path.sep)) continue
    const filePath = path.join(baseDir, relPath)
    let raw: string
    try {
      raw = fs.readFileSync(filePath, 'utf-8')
    } catch {
      continue
    }
    if (!/^---\n[\s\S]*?\n---\n?/.test(raw)) continue
    const { fields, body } = parseFrontmatter(raw)
    const newBody = rewriteDomainLinks(body, oldName, newName)
    if (newBody === body) continue
    fs.writeFileSync(filePath, buildFrontmatter(fields, newBody), 'utf-8')
  }
}

// --- frontmatter helpers ---

function parseFrontmatter(raw: string): { fields: Record<string, string>, body: string } {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!match) return { fields: {}, body: raw }
  const block = match[1]
  const body = match[2] || ''
  const fields: Record<string, string> = {}
  for (const line of block.split('\n')) {
    const idx = line.indexOf(':')
    if (idx > 0) {
      const key = line.substring(0, idx).trim()
      const val = line.substring(idx + 1).trim()
      if (key) fields[key] = val
    }
  }
  // status 字段已废弃（线上即已通过，审核状态只走 reviewStatus）：
  // 解析即丢弃，检索元数据不再暴露；所有经 buildFrontmatter 回写的保存（update / domain 重命名）也随之清掉旧值
  delete fields.status
  return { fields, body }
}

function buildFrontmatter(fields: Record<string, string>, body: string): string {
  let fm = '---\n'
  for (const [key, val] of Object.entries(fields)) {
    fm += `${key}: ${val}\n`
  }
  fm += `---\n\n${body}\n`
  return fm
}

// --- 知识检索 ---

export interface KnowledgeSearchMatch {
  line: number // 命中行号（正文内，1 起）
  text: string // 命中行原文
  before: string[] // 上下文前 N 行
  after: string[] // 上下文后 N 行
}

export interface KnowledgeSearchResult {
  path: string // 相对 .ocean/knowledges 的路径（含 .md）
  name: string // 文档标题
  metadata: Record<string, string> // yaml 元数据（frontmatter 全字段）
  summary: string // 摘要
  matches: KnowledgeSearchMatch[] // 命中上下文
}

// 全文检索线上全部知识（排除 INDEX.md），返回标题/元数据/摘要/命中上下文，不返回文档原文。
// 线上即已通过，不再按任何 status 过滤。
export function search(root: string, keyword: string, opts?: { top?: number; context?: number }): KnowledgeSearchResult[] {
  if (!keyword || keyword.trim() === '') return []
  const top = typeof opts?.top === 'number' && opts.top >= 0 ? opts.top : 5
  const context = typeof opts?.context === 'number' && opts.context >= 0 ? opts.context : 2
  const d = dir(root)
  const kw = keyword.toLowerCase()
  const results: KnowledgeSearchResult[] = []

  for (const relPath of list(root)) {
    if (path.basename(relPath).toLowerCase() === 'index.md') continue
    const filePath = path.join(d, relPath)
    let raw: string
    try {
      raw = fs.readFileSync(filePath, 'utf-8')
    } catch {
      continue
    }
    const { fields, body } = parseFrontmatter(raw)

    const lines = body.split('\n')
    const matches: KnowledgeSearchMatch[] = []
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(kw)) {
        matches.push({
          line: i + 1,
          text: lines[i],
          before: lines.slice(Math.max(0, i - context), i),
          after: lines.slice(i + 1, i + 1 + context),
        })
      }
    }
    if (matches.length === 0) continue

    results.push({
      path: relPath,
      name: fields.name || path.basename(relPath, '.md'),
      metadata: fields,
      summary: fields.summary || fields.description || '',
      matches,
    })
  }

  results.sort((a, b) => b.matches.length - a.matches.length || a.path.localeCompare(b.path))
  return results.slice(0, top)
}
