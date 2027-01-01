import { useState, useEffect, useMemo, useCallback, useRef, type FC } from 'react'
import { useTranslation } from 'react-i18next'
import {
  FolderOpen, FolderClosed, FileText,
  Eye, PencilLine, Save, FileQuestion, Code,
  Network,
} from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { MarkdownEditor, MarkdownRenderer } from '../components/ui'
import { mermaidBlocks } from '../components/ui/MarkdownRenderer/mermaidEditorExtension'
import { AtomicCodeMirrorEditor, wikiLinks } from '@atomic-editor/editor'
import { languages as codeLanguages } from '@codemirror/language-data'
import '@atomic-editor/editor/styles.css'
import { useKnowledgeStore } from '../stores/knowledgeStore'
import { useKnowledgeGraph } from '../hooks/useKnowledgeGraph'
import { RelatedKnowledgePanel } from '../components/knowledge/RelatedKnowledgePanel'
import { useToastStore } from '../stores/toastStore'
import { notifyQueuedAsset } from '../utils/reviewFeedback'
import { assetSaveReferenceNotices } from '../utils/assetSaveReferenceNotice'
import {
  loadKnowledgeRawFile, saveKnowledgeRawFile, isElectron,
  splitKnowledgeRawFile, joinKnowledgeRawFile,
  type KnowledgeFolder,
} from '../utils/storage'
import { stripKnowledgeStatusLine } from '../utils/knowledgeFrontmatter'

interface TreeNode {
  name: string
  /** 目录为相对 .ocean/knowledges 的路径；文件为去掉 .md 的相对路径（即 KnowledgeFile.filepath） */
  path: string
  kind: 'folder' | 'file'
  children: TreeNode[]
}

/** 把「目录树 + 文件相对路径」合并成一棵可渲染的树 */
function buildTree(folders: KnowledgeFolder[], filePaths: string[]): TreeNode[] {
  const root: TreeNode[] = []

  const ensureFolder = (segments: string[]): TreeNode[] => {
    let level = root
    for (const seg of segments) {
      let found = level.find((n) => n.kind === 'folder' && n.name === seg)
      if (!found) {
        const path = segments.slice(0, segments.indexOf(seg) + 1).join('/')
        found = { name: seg, path, kind: 'folder', children: [] }
        level.push(found)
      }
      level = found.children
    }
    return level
  }

  const addFolder = (folder: KnowledgeFolder, ancestors: string[]) => {
    const level = ensureFolder([...ancestors, folder.name])
    for (const child of folder.children) addFolder(child, [...ancestors, folder.name])
  }
  for (const f of folders) addFolder(f, [])

  for (const fp of filePaths) {
    const lastSlash = fp.lastIndexOf('/')
    const dir = lastSlash > 0 ? fp.substring(0, lastSlash) : ''
    const fileName = lastSlash > 0 ? fp.substring(lastSlash + 1) : fp
    const level = dir ? ensureFolder(dir.split('/')) : root
    if (!level.some((n) => n.kind === 'file' && n.path === fp)) {
      level.push({ name: fileName, path: fp, kind: 'file', children: [] })
    }
  }

  const sortRecursive = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    nodes.forEach((n) => sortRecursive(n.children))
  }
  sortRecursive(root)
  return root
}

/** 「相关知识」栏宽度：默认与拖拽范围，以及拖得足够窄时自动收起的阈值 */
const RELATED_DEFAULT_WIDTH = 380
const RELATED_MIN_WIDTH = 300
const RELATED_MAX_WIDTH = 760
const RELATED_CLOSE_WIDTH = 140

interface TreeRowProps {
  node: TreeNode
  depth: number
  expanded: Set<string>
  selectedPath: string | null
  onToggle: (path: string) => void
  onSelectFile: (path: string) => void
}

const TreeRow: FC<TreeRowProps> = ({
  node, depth, expanded, selectedPath, onToggle, onSelectFile,
}) => {
  const isFolder = node.kind === 'folder'
  const isOpen = expanded.has(node.path)
  const isSelected = !isFolder && selectedPath === node.path

  return (
    <>
      <button
        onClick={() => (isFolder ? onToggle(node.path) : onSelectFile(node.path))}
        style={{ paddingLeft: 8 + depth * 12 }}
        className={`w-full flex items-center gap-1.5 pr-2 py-1 rounded text-left text-sm transition-colors ${
          isSelected
            ? 'bg-[#E5E7EB] text-macos-text'
            : 'text-macos-text-secondary hover:bg-[#E8EAED] hover:text-macos-text'
        }`}
      >
        {isFolder ? (
          <>
            {isOpen ? (
              <FolderOpen size={14} className="flex-shrink-0 text-macos-text-tertiary" />
            ) : (
              <FolderClosed size={14} className="flex-shrink-0 text-macos-text-tertiary" />
            )}
          </>
        ) : (
          <FileText size={14} className="flex-shrink-0 text-macos-text-tertiary" />
        )}
        <span className="truncate">{node.name}</span>
      </button>

      {isFolder &&
        isOpen &&
        node.children.map((child) => (
          <TreeRow
            key={child.path}
            node={child}
            depth={depth + 1}
            expanded={expanded}
            selectedPath={selectedPath}
            onToggle={onToggle}
            onSelectFile={onSelectFile}
          />
        ))}
    </>
  )
}

/**
 * 知识目录：左侧 .ocean/knowledges 文件树 + 右侧 Markdown 编辑区（Obsidian 式）
 * 读写均走文件原文，绕开 frontmatter 解析，保证回写逐字节保真。
 */
export const KnowledgeCatalogPage: FC = () => {
  const { t } = useTranslation('knowledge')
  const { knowledgeFiles, loadKnowledgeFiles } = useKnowledgeStore()
  // 图谱数据及其自带的线上知识列表：与 graphData 出自同一次 memo，
  // 节点 id 天然一致，用于反查邻居知识的 filepath 做跳转
  const { graphData, knowledgeFiles: graphKnowledges } = useKnowledgeGraph()
  const { addToast } = useToastStore()

  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [body, setBody] = useState('')
  // 当前文件开头 YAML 头的**原文字面量**：编辑区不展示它，写盘时原样拼回
  const frontmatterRef = useRef('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [viewMode, setViewMode] = useState<'edit' | 'preview' | 'wysiwyg'>('wysiwyg')
  // 「相关知识」图谱面板默认关闭
  const [showRelatedGraph, setShowRelatedGraph] = useState(false)
  // 「相关知识」栏宽度，可由左边缘拖拽调整；向右拖过窄则收起并复位为该默认宽度
  const [relatedWidth, setRelatedWidth] = useState(RELATED_DEFAULT_WIDTH)
  const [treeWidth, setTreeWidth] = useState(224)

  const startTreeResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const container = (e.currentTarget as HTMLElement).parentElement
    if (!container) return
    const left = container.getBoundingClientRect().left
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const onMove = (ev: MouseEvent) => {
      setTreeWidth(Math.max(160, Math.min(480, ev.clientX - left)))
    }
    const onUp = () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [])

  // 「相关知识」栏左边缘拖拽：右边缘固定，向左拖变宽；向右拖过窄则收起侧栏
  const startRelatedResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const panel = (e.currentTarget as HTMLElement).parentElement
    if (!panel) return
    const right = panel.getBoundingClientRect().right
    let lastWidth = relatedWidth
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const onMove = (ev: MouseEvent) => {
      // 允许拖到 0，配合列上的 overflow-hidden 形成「拖拽收起」手势
      lastWidth = Math.max(0, Math.min(RELATED_MAX_WIDTH, right - ev.clientX))
      setRelatedWidth(lastWidth)
    }
    const onUp = () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      if (lastWidth < RELATED_CLOSE_WIDTH) {
        setShowRelatedGraph(false)
        // 复位宽度，下次点「相关知识」仍是正常宽度
        setRelatedWidth(RELATED_DEFAULT_WIDTH)
      } else {
        setRelatedWidth(Math.max(RELATED_MIN_WIDTH, Math.min(RELATED_MAX_WIDTH, lastWidth)))
      }
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [relatedWidth])

  const tree = useMemo(() => {
    // 知识目录展示线上全部知识（线上即已通过，不再按任何审核状态过滤）
    const filePaths = Array.from(
      new Set(
        knowledgeFiles
          .map((k) => k.filepath)
          .filter((p): p is string => !!p),
      ),
    )
    return buildTree([], filePaths)
  }, [knowledgeFiles])

  // 目录树与文件列表都来自磁盘，切回本 tab 时重新拉取
  useEffect(() => {
    if (!isElectron()) return
    loadKnowledgeFiles()
  }, [loadKnowledgeFiles])

  const handleToggle = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const handleSelectFile = useCallback(async (path: string) => {
    // 先把内容读到位再切选中项：实时编辑器只在挂载那一刻读 markdownSource，
    // 先 setSelectedPath 会让编辑器拿到上一个文件（首次则是空）的内容
    const { content } = await loadKnowledgeRawFile(path)
    const { frontmatter, body: bodyOnly } = splitKnowledgeRawFile(content ?? '')
    frontmatterRef.current = frontmatter
    setBody(bodyOnly.replace(/^\n+/, ''))
    setSelectedPath(path)
    setDirty(false)
  }, [])

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setBody(e.target.value)
    setDirty(true)
  }, [])

  const handleSave = useCallback(async () => {
    if (!selectedPath) return
    setSaving(true)
    // 保存即清理已废弃的 status 行：线上即已通过，审核状态只由队列（reviewStatus）承担
    const nextFrontmatter = stripKnowledgeStatusLine(frontmatterRef.current)
    const outcome = await saveKnowledgeRawFile(
      selectedPath,
      joinKnowledgeRawFile(nextFrontmatter, body),
    )
    frontmatterRef.current = nextFrontmatter
    setSaving(false)
    if (outcome.success) {
      setDirty(false)
      // 托管开启时内容只进队列：提示入队并刷新审核列表，线上仍是已审版本（D1）
      if (outcome.queued) notifyQueuedAsset('knowledges', selectedPath)
      else addToast(t('catalog.saved'), 'success')
      for (const notice of assetSaveReferenceNotices(outcome)) addToast(notice, 'warning')
      // 让知识库/知识图谱 tab 与本 tab 数据一致
      await loadKnowledgeFiles()
    } else {
      addToast(t('catalog.saveFailed'), 'error')
    }
  }, [selectedPath, body, addToast, loadKnowledgeFiles])

  const hasTree = tree.length > 0

  return (
    <div className="flex-1 flex min-h-0 gap-1 p-4 overflow-hidden">
      {/* 左侧文件树 */}
      <div className="flex-shrink-0 h-full overflow-y-auto py-2 px-2 rounded-lg [&::-webkit-scrollbar]:hidden" style={{ width: treeWidth }}>
        {hasTree ? (
          tree.map((node) => (
            <TreeRow
              key={node.path}
              node={node}
              depth={0}
              expanded={expanded}
              selectedPath={selectedPath}
              onToggle={handleToggle}
              onSelectFile={handleSelectFile}
            />
          ))
        ) : (
          <div className="h-full flex items-center justify-center">
            <FileQuestion size={28} className="text-macos-text-tertiary" />
          </div>
        )}
      </div>
      <div
        className="w-px flex-shrink-0 bg-gray-200 hover:bg-gray-300 transition-colors cursor-col-resize relative group"
        onMouseDown={startTreeResize}
      >
        <div className="absolute inset-y-0 -left-1.5 -right-1.5" />
      </div>

      {/* 右侧编辑区 */}
      <div className="flex-1 flex flex-col min-h-0 rounded-lg overflow-hidden">
        <div className="h-12 px-4 flex items-center justify-end flex-shrink-0">
          {selectedPath && (
            <div className="flex items-center gap-1 flex-shrink-0">
              {([
                { mode: 'edit' as const, icon: PencilLine, label: 'catalog.edit' },
                { mode: 'wysiwyg' as const, icon: Code, label: 'catalog.liveEdit' },
                { mode: 'preview' as const, icon: Eye, label: 'catalog.preview' },
              ]).map(({ mode, icon: Icon, label }) => (
                <button
                  key={mode}
                  onClick={() => setViewMode(mode)}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 text-sm rounded-lg transition-colors ${
                    viewMode === mode
                      ? 'bg-[#E5E7EB] border border-gray-300 text-gray-700'
                      : 'text-gray-500 hover:text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  <Icon size={15} />
                  <span>{t(label)}</span>
                </button>
              ))}
              <button
                onClick={() => setShowRelatedGraph((prev) => !prev)}
                title={showRelatedGraph ? t('catalog.collapseRelated') : t('catalog.expandRelated')}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-sm rounded-lg transition-colors ${
                  showRelatedGraph
                    ? 'bg-[#E5E7EB] border border-gray-300 text-gray-700'
                    : 'text-gray-500 hover:text-gray-700 hover:bg-gray-100'
                }`}
              >
                <Network size={15} />
                <span>{t('catalog.related')}</span>
              </button>
              <button
                onClick={handleSave}
                disabled={!dirty || saving}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-sm rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200"
              >
                <Save size={15} />
                <span>{t('catalog.save')}</span>
              </button>
            </div>
          )}
        </div>

        {/* 整块滚动，编辑器不固定高度 */}
        <div className={`flex-1 min-h-0 ${viewMode === 'wysiwyg' ? 'overflow-hidden px-4' : 'overflow-y-auto px-4 pb-4'}`}>
          {!selectedPath ? (
            <div className="h-full flex items-center justify-center">
              <FileQuestion size={32} className="text-macos-text-tertiary" />
            </div>
          ) : viewMode === 'wysiwyg' ? (
            <div className="h-full knowledge-wysiwyg" data-theme="light">
              <AtomicCodeMirrorEditor
                key={selectedPath}
                markdownSource={body}
                documentId={selectedPath}
                onMarkdownChange={(md) => { setBody(md); setDirty(true) }}
                extensions={[wikiLinks({
                  suggest: async (q) =>
                    knowledgeFiles
                      .filter(k => (k.filepath || k.name).toLowerCase().includes(q.toLowerCase()))
                      .slice(0, 20)
                      .map(k => ({ target: k.filepath || k.name, label: k.name })),
                  resolve: async (t) => {
                    const found = knowledgeFiles.find(k => (k.filepath || k.name) === t)
                    return found
                      ? { target: t, label: found.name, status: 'resolved' as const }
                      : { target: t, label: t, status: 'missing' as const }
                  },
                }), mermaidBlocks()]}
                codeLanguages={codeLanguages}
              />
            </div>
          ) : viewMode === 'edit' ? (
            <MarkdownEditor
              value={body}
              onChange={handleChange}
              className="min-h-full"
              placeholder=""
            />
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={selectedPath}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.15 }}
              >
                <MarkdownRenderer content={body} />
              </motion.div>
            </AnimatePresence>
          )}
        </div>

      </div>

      {/* 「相关知识」侧滑栏：与左侧文件树同级，从整页右侧滑出成独立一栏 */}
      <AnimatePresence initial={false}>
        {showRelatedGraph && selectedPath && (
          <motion.div
            key="related-knowledge-panel"
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            transition={{ duration: 0.2, ease: 'easeInOut' }}
            className="flex-shrink-0 h-full flex items-stretch overflow-hidden"
            style={{ width: relatedWidth }}
          >
            {/* 与左侧内容区的分隔线，同时作为拖拽调宽的把手（与文件树分隔条同一写法） */}
            <div
              onMouseDown={startRelatedResize}
              title={t('catalog.dragResize')}
              className="w-px flex-shrink-0 bg-gray-200 hover:bg-gray-300 transition-colors cursor-col-resize relative group"
            >
              <div className="absolute inset-y-0 -left-1.5 -right-1.5" />
            </div>
            <div className="flex-1 min-w-[280px] h-full">
              <RelatedKnowledgePanel
                graphData={graphData}
                knowledgeFiles={graphKnowledges}
                selectedPath={selectedPath}
                onSelectKnowledge={handleSelectFile}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
