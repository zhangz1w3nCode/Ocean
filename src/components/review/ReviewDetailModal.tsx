import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactDiffViewer from 'react-diff-viewer-continued'
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Files,
  History,
  Loader2,
  ShieldCheck,
  ShieldX,
  X,
} from 'lucide-react'
import { Modal, Button } from '../ui'
import type { AssetKind, ReviewEntry, ReviewFileDiff } from '../../types'
import { reviewKindLabel, formatRelativeTime } from '../../utils/reviewFilters'
import {
  REVIEW_SIDEBAR_DEFAULT_WIDTH,
  REVIEW_SIDEBAR_MAX_WIDTH,
  REVIEW_SIDEBAR_MIN_WIDTH,
  type ReviewFileViewMode,
  type ReviewNavRow,
  buildReviewFileListRows,
  buildReviewFileTreeRows,
  clampReviewSidebarWidth,
  getContinuousDiffGuard,
  persistReviewFileViewMode,
  persistReviewSidebarWidth,
  readReviewFileViewMode,
  readReviewSidebarWidth,
  reviewDrawerWidth,
  reviewFileStatusBadge,
} from '../../utils/reviewDiffNavigation'
import { loadReviewDetail } from '../../utils/storage'
import { ReviewReferenceImpact } from '../reference/ReviewReferenceImpact'
// review-text 是纯文本模块，无 node 依赖才能进渲染进程。桌面端只复用审核字段剥离；
// CLI 的 deletedFilesSummary 文案不再进入 UI，改由 review 命名空间本地化。
import { stripReviewFields } from '../../../electron/core/review-text'

interface ReviewDetailModalProps {
  isOpen: boolean
  onClose: () => void
  entry: ReviewEntry | null
  onApprove: () => Promise<void> | void
  onReject: () => void
}

const kindTone: Record<AssetKind, string> = {
  nodes: 'bg-blue-50 text-blue-600',
  resources: 'bg-emerald-50 text-emerald-600',
  agents: 'bg-violet-50 text-violet-600',
  knowledges: 'bg-amber-50 text-amber-600',
  skills: 'bg-cyan-50 text-cyan-600',
  workflows: 'bg-indigo-50 text-indigo-600',
}

/**
 * 文件清单提示块的统一形状：默认**单行摘要**（标题 + 数量 + 首个文件名 + 「展开」）。
 * 弹窗 body 高度有限，多条提示块把 diff 挤到看不见了（1280×800 实测只剩 118px），
 * 这四项改为一句话一行；展开后才是完整清单（内容不被藏起来，只是默认收起）。
 */
type NoteTone = 'neutral' | 'warning'

const noteToneStyles: Record<NoteTone, { box: string; title: string; file: string }> = {
  neutral: {
    box: 'border-gray-100 bg-gray-50',
    title: 'text-macos-text-secondary',
    file: 'text-macos-text-tertiary',
  },
  warning: {
    box: 'border-orange-100 bg-orange-50',
    title: 'text-orange-700',
    file: 'text-orange-700',
  },
}

/** 单行摘要 + 可展开清单（折叠时只露出首个文件名）。defaultExpanded 供单测渲染展开态。 */
export const FileListNote: FC<{
  tone: NoteTone
  summary: string
  files: string[]
  defaultExpanded?: boolean
}> = ({ tone, summary, files, defaultExpanded = false }) => {
  const { t } = useTranslation('review')
  const [expanded, setExpanded] = useState(defaultExpanded)
  if (files.length === 0) return null
  const toneStyles = noteToneStyles[tone]
  const multi = files.length > 1
  return (
    <div className={`mb-1.5 rounded-lg border px-2.5 py-1.5 ${toneStyles.box}`}>
      <div className="flex items-center gap-2 min-w-0 leading-4">
        <span className={`text-xs font-medium whitespace-nowrap shrink-0 ${toneStyles.title}`}>
          {summary}
        </span>
        {/* 折叠态：只列首个文件名（过长则截断），一行高度 */}
        {!expanded && (
          <span className={`flex-1 min-w-0 truncate text-xs font-mono ${toneStyles.file}`}>
            {multi ? t('detail.multiFiles', { name: files[0], count: files.length }) : files[0]}
          </span>
        )}
        {expanded && <span className="flex-1" />}
        {multi && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className={`shrink-0 text-xs underline decoration-dotted underline-offset-2 ${toneStyles.file}`}
          >
            {expanded ? t('detail.collapse') : t('detail.expand')}
          </button>
        )}
      </div>
      {/* 展开态：完整清单（不截断，过长换行） */}
      {expanded && (
        <div className={`mt-1 flex flex-col gap-0.5 text-xs font-mono break-all ${toneStyles.file}`}>
          {files.map((p) => (
            <span key={p}>{p}</span>
          ))}
        </div>
      )}
    </div>
  )
}

/** 二进制文件提示：不进快照、不参与 diff，通过时也不会被改写或删除 */
export const BinaryFilesNote: FC<{ files: string[] }> = ({ files }) => {
  const { t } = useTranslation('review')
  if (files.length === 0) return null
  return (
    <FileListNote
      tone="neutral"
      summary={t('detail.binarySummary')}
      files={files}
    />
  )
}

/** 快照之外的线上文件：不会被删，只给一行说明，不新建 UI */
export const KeptFilesNote: FC<{ files: string[] }> = ({ files }) => {
  const { t } = useTranslation('review')
  if (files.length === 0) return null
  return (
    <FileListNote
      tone="neutral"
      summary={t('detail.notInSnapshot', { count: files.length })}
      files={files}
    />
  )
}

/**
 * 本次通过会删除的已跟踪文件：删除不可逆，点「通过」之前必须看得见（P1-T3-1）。
 * 与通过时的 prune 同一份判定（getEntryDetail 的 deletedFiles）。
 *
 * stale（基线已落后）条目现在通过会被后端拒绝，删除只会在 --force 强过时发生：
 * 桌面端措辞必须区分，并通过 review i18n 按当前界面语言展示。
 * 色彩仍用 warning：无论能不能过，删文件都是不可逆的，不用颜色淡它的严重性，靠文字说清条件。
 */
export const DeleteFilesNote: FC<{ files: string[]; stale?: boolean }> = ({ files, stale = false }) => {
  const { t } = useTranslation('review')
  if (files.length === 0) return null
  const summary = t(
    stale ? 'detail.deleteFilesSummaryStale' : 'detail.deleteFilesSummary',
    { count: files.length },
  )
  return (
    <FileListNote
      tone="warning"
      summary={`${summary}:`}
      files={files}
    />
  )
}

export const DIFF_SPLIT_MIN_WIDTH = 900

/** 只有量到容器宽度且足够宽才用 split（左右两段）；未量到（SSR/首帧）按窄处理 */
export const shouldUseSplitView = (containerWidth: number | null): boolean =>
  containerWidth !== null && containerWidth >= DIFF_SPLIT_MIN_WIDTH

/**
 * 单文件 diff。
 *
 * 两侧都先剥审核字段（reviewStatus / reviewedAt / reviewReason）再比：pending → approved 是流程状态，
 * 不是待审内容；但 description / tags 这类真实元信息变更必须仍然出现在 diff 里，所以只剥这三个字段，
 * 不整段剥 frontmatter。剥离函数与 CLI 的 `ocean review diff` 是同一份（stripReviewFields）。
 * 剥完完全相同（只改了审核字段）时给出明确文案，而不是一片空白。
 */
export const ReviewFileDiffView: FC<{ file: ReviewFileDiff }> = ({ file }) => {
  const { t } = useTranslation('review')
  // 用「自己的容器宽度」判断，而不是 window.innerWidth：弹窗宽度不等于窗口宽度
  const [containerWidth, setContainerWidth] = useState<number | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const measureRef = useCallback((el: HTMLDivElement | null) => {
    observerRef.current?.disconnect()
    observerRef.current = null
    if (!el) return
    // ref 回调在 commit 阶段同步跑：先量一次再起 ResizeObserver，避免宽窗口先闪一帧 unified
    setContainerWidth(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setContainerWidth(el.clientWidth))
    ro.observe(el)
    observerRef.current = ro
  }, [])

  const before = stripReviewFields(file.liveContent ?? '')
  const after = stripReviewFields(file.snapshotContent)
  if (file.binary) {
    return (
      <div className="flex min-h-[120px] flex-col items-center justify-center gap-1 px-4 py-8 text-center">
        <span className="text-sm font-medium text-macos-text-secondary">{t('detail.binaryPreviewTitle')}</span>
        <span className="text-xs text-macos-text-tertiary">{t('detail.binaryPreviewHint')}</span>
      </div>
    )
  }
  if (before === after) {
    return (
      <div className="flex min-h-[120px] items-center justify-center px-4 text-sm text-macos-text-tertiary">
        {t('detail.noContentChange')}
      </div>
    )
  }

  // 未量到（SSR / 首帧）时按窄处理：宁可默认 unified，也不默认把新增行推到可视区外
  const splitView = shouldUseSplitView(containerWidth)

  return (
    <div
      ref={measureRef}
      className="w-full"
      data-review-split-view={String(splitView)}
      data-review-diff-content
    >
      <ReactDiffViewer
        oldValue={before}
        newValue={after}
        splitView={splitView}
        useDarkTheme={false}
        hideLineNumbers={false}
        // 审核详情不要库自带的变更统计条（owner 明确点名绿色方块），也不要 long
        // unchanged block 折叠后的 `@@ -x,y +x,y @@` 指示行。两处都从 prop 关掉，
        // 不依赖脆弱的 DOM/CSS 黑名单；行号与增删行底色仍由 diff 表正常渲染。
        hideSummary
        showDiffOnly={false}
        styles={{
          contentText: { fontSize: '12px', fontFamily: 'monospace' },
          // 库默认给 table 加了 min-width:1000px（只在视口 ≤768px 时失效），弹窗内容区只有
          // 622px 时它就会横向溢出。去掉后 table 贴合容器宽度，长行走 contentText 自带的
          // white-space:pre-wrap / line-break:anywhere 软换行；父容器的 overflow-auto 仍在，
          // 长行自身换行，表格贴合 section 宽度，不把新增列推到可视区外。
          diffContainer: { minWidth: 'unset', width: '100%' },
        }}
      />
    </div>
  )
}

const ReviewStatusBadge: FC<{ file: ReviewFileDiff }> = ({ file }) => {
  const { t } = useTranslation('review')
  const badge = reviewFileStatusBadge(file)
  const label = t(`detail.fileStatus.${badge.status}`)
  return (
    <span
      className={`inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-md px-1 text-[10px] font-semibold leading-none ${badge.className}`}
      title={label}
      aria-label={label}
      data-review-status={badge.status}
    >
      {badge.code}
    </span>
  )
}

const DiffStat: FC<{ adds: number; dels: number; className?: string }> = ({ adds, dels, className = '' }) => (
  <span className={`shrink-0 font-mono text-[10px] tabular-nums ${className}`}>
    <span className="text-emerald-600">+{adds}</span>
    <span className="ml-1 text-red-500">−{dels}</span>
  </span>
)

/** 左栏导航：Tree/List 共用同一文件集合；窄窗抽屉也复用它。 */
const ReviewFileNavigator: FC<{
  files: ReviewFileDiff[]
  activePath: string
  mode: ReviewFileViewMode
  collapsed: ReadonlySet<string>
  onModeChange: (mode: ReviewFileViewMode) => void
  onToggleDirectory: (path: string) => void
  onSelect: (path: string) => void
}> = ({ files, activePath, mode, collapsed, onModeChange, onToggleDirectory, onSelect }) => {
  const { t } = useTranslation('review')
  const rows: ReviewNavRow[] = useMemo(
    () => mode === 'tree' ? buildReviewFileTreeRows(files, collapsed) : buildReviewFileListRows(files),
    [files, mode, collapsed],
  )
  return (
    <div className="flex h-full min-h-0 flex-col bg-gray-50" data-review-file-navigator data-review-nav-mode={mode}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-gray-100 px-3 py-2">
        <span className="truncate text-[11px] text-macos-text-tertiary">
          {t('detail.fileCount', { count: files.length })}
        </span>
        <span className="inline-flex shrink-0 rounded-md bg-gray-100 p-0.5" role="group" aria-label={t('detail.fileViewMode')}>
          <button
            type="button"
            onClick={() => onModeChange('tree')}
            aria-pressed={mode === 'tree'}
            className={`rounded px-2 py-0.5 text-[10px] ${mode === 'tree' ? 'bg-white font-medium text-macos-text shadow-sm' : 'text-macos-text-secondary hover:text-macos-text'}`}
            data-review-view-mode="tree"
          >
            {t('detail.tree')}
          </button>
          <button
            type="button"
            onClick={() => onModeChange('list')}
            aria-pressed={mode === 'list'}
            className={`rounded px-2 py-0.5 text-[10px] ${mode === 'list' ? 'bg-white font-medium text-macos-text shadow-sm' : 'text-macos-text-secondary hover:text-macos-text'}`}
            data-review-view-mode="list"
          >
            {t('detail.list')}
          </button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5" data-review-file-nav-list>
        {rows.map((row) => {
          const indent = 6 + row.depth * 12
          if (row.kind === 'directory') {
            return (
              <button
                type="button"
                key={`dir:${row.path}`}
                onClick={() => onToggleDirectory(row.path)}
                aria-expanded={!row.collapsed}
                className="flex w-full items-center gap-1 rounded-md py-1 pr-1.5 text-left text-[11px] text-macos-text-secondary hover:bg-[#E8EAED]"
                style={{ paddingLeft: indent }}
                title={row.path}
                data-review-directory-path={row.path}
              >
                {row.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                <span className="shrink-0 text-[10px] text-macos-text-tertiary">{row.fileCount}</span>
                <DiffStat adds={row.adds} dels={row.dels} />
              </button>
            )
          }
          const active = row.path === activePath
          return (
            <button
              type="button"
              key={`file:${row.path}`}
              onClick={() => onSelect(row.path)}
              className={`flex w-full items-center gap-1.5 rounded-md py-1 pr-1.5 text-left text-[11px] transition-colors ${
                active
                  ? 'bg-[#E5E7EB] font-medium text-macos-text'
                  : 'text-macos-text-secondary hover:bg-[#E8EAED]'
              }`}
              style={{ paddingLeft: indent }}
              title={row.path}
              data-review-file-path={row.path}
              data-active={String(active)}
            >
              <ReviewStatusBadge file={row.file} />
              <span className="min-w-0 flex-1 truncate font-mono">{row.name}</span>
              <DiffStat adds={row.file.adds || 0} dels={row.file.dels || 0} />
            </button>
          )
        })}
      </div>
    </div>
  )
}

const ReviewFileSectionHeader: FC<{ file: ReviewFileDiff }> = ({ file }) => {
  const { t } = useTranslation('review')
  const badge = reviewFileStatusBadge(file)
  return (
    <div
      className="sticky top-0 z-10 flex min-h-9 items-center gap-2 border-b border-gray-100 bg-gray-50/95 px-3 py-2 backdrop-blur-sm"
      data-review-file-header={file.path}
    >
      <ReviewStatusBadge file={file} />
      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-macos-text" title={file.path}>
        {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
      </span>
      <span className="shrink-0 text-[10px] text-macos-text-tertiary">{t(`detail.fileStatus.${badge.status}`)}</span>
      <DiffStat adds={file.adds || 0} dels={file.dels || 0} />
    </div>
  )
}

/** 审核详情：逐文件 diff（与旧知识审核弹窗一致的 react-diff-viewer-continued） */
export const ReviewDetailModal: FC<ReviewDetailModalProps> = ({
  isOpen,
  onClose,
  entry,
  onApprove,
  onReject,
}) => {
  const { t } = useTranslation('review')
  const [files, setFiles] = useState<ReviewFileDiff[]>([])
  const [binaryFiles, setBinaryFiles] = useState<string[]>([])
  // 快照之内 → 会被写盘；快照之外不会被删的线上文件 → 一行说明；
  // 快照之外且已跟踪 → 本次通过会被删除，点「通过」之前先列出
  const [keptFiles, setKeptFiles] = useState<string[]>([])
  const [deletedFiles, setDeletedFiles] = useState<string[]>([])
  const [activePath, setActivePath] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [approving, setApproving] = useState(false)
  const [viewMode, setViewMode] = useState<ReviewFileViewMode>(() => readReviewFileViewMode())
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set())
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readReviewSidebarWidth())
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [workbenchWidth, setWorkbenchWidth] = useState<number | null>(null)
  const workbenchObserverRef = useRef<ResizeObserver | null>(null)
  const diffScrollRef = useRef<HTMLDivElement | null>(null)
  const sectionRefs = useRef(new Map<string, HTMLElement>())
  const scrollFrameRef = useRef<number | null>(null)
  const splitterCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!isOpen || !entry) return
    let cancelled = false
    setViewMode(readReviewFileViewMode())
    setCollapsedDirs(new Set())
    setSidebarWidth(readReviewSidebarWidth())
    setDrawerOpen(false)
    setLoading(true)
    setFiles([])
    setBinaryFiles([])
    setKeptFiles([])
    setDeletedFiles([])
    loadReviewDetail(entry.kind, entry.name, entry.timestamp)
      .then((loaded) => {
        if (cancelled) return
        setFiles(loaded.files)
        setBinaryFiles(loaded.binaryFiles)
        setKeptFiles(loaded.skippedPruneFiles)
        setDeletedFiles(loaded.deletedFiles)
        setActivePath(loaded.files[0]?.path || '')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [isOpen, entry])

  const activeFile = useMemo(
    () => files.find((f) => f.path === activePath) || files[0] || null,
    [files, activePath],
  )
  const continuousGuard = useMemo(() => getContinuousDiffGuard(files), [files])
  const continuous = continuousGuard.allowed
  const renderedFiles = continuous ? files : activeFile ? [activeFile] : []
  const showSidebar = workbenchWidth === null || workbenchWidth >= 760
  const activeStatus = activeFile ? reviewFileStatusBadge(activeFile) : null

  const setWorkbenchNode = useCallback((el: HTMLDivElement | null) => {
    workbenchObserverRef.current?.disconnect()
    workbenchObserverRef.current = null
    if (!el) return
    setWorkbenchWidth(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWorkbenchWidth(el.clientWidth))
    observer.observe(el)
    workbenchObserverRef.current = observer
  }, [])

  useEffect(() => {
    if (showSidebar && drawerOpen) setDrawerOpen(false)
  }, [drawerOpen, showSidebar])

  useEffect(() => () => {
    workbenchObserverRef.current?.disconnect()
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current)
    splitterCleanupRef.current?.()
  }, [])

  useEffect(() => {
    if (!isOpen && splitterCleanupRef.current) {
      splitterCleanupRef.current()
      splitterCleanupRef.current = null
    }
  }, [isOpen])

  const changeViewMode = useCallback((mode: ReviewFileViewMode) => {
    setViewMode(mode)
    persistReviewFileViewMode(mode)
  }, [])

  const toggleDirectory = useCallback((path: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const handleSplitterMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!showSidebar) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidth = sidebarWidth
    let latestWidth = startWidth
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const handleMove = (moveEvent: MouseEvent) => {
      latestWidth = clampReviewSidebarWidth(startWidth + moveEvent.clientX - startX)
      setSidebarWidth(latestWidth)
    }
    const handleUp = () => {
      setSidebarWidth(persistReviewSidebarWidth(latestWidth))
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      document.removeEventListener('mousemove', handleMove)
      document.removeEventListener('mouseup', handleUp)
      splitterCleanupRef.current = null
    }
    splitterCleanupRef.current = handleUp
    document.addEventListener('mousemove', handleMove)
    document.addEventListener('mouseup', handleUp)
  }, [showSidebar, sidebarWidth])

  const resetSidebarWidth = useCallback(() => {
    setSidebarWidth(persistReviewSidebarWidth(REVIEW_SIDEBAR_DEFAULT_WIDTH))
  }, [])

  const scrollToFile = useCallback((path: string) => {
    setActivePath(path)
    setDrawerOpen(false)
    if (!continuous) return
    const container = diffScrollRef.current
    const section = sectionRefs.current.get(path)
    if (!container || !section) return
    const top = section.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
    container.scrollTo({ top, behavior: 'auto' })
  }, [continuous])

  const handleDiffScroll = useCallback(() => {
    if (!continuous || scrollFrameRef.current !== null) return
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null
      const container = diffScrollRef.current
      if (!container || files.length === 0) return
      if (container.scrollTop + container.clientHeight >= container.scrollHeight - 4) {
        setActivePath(files[files.length - 1].path)
        return
      }
      const containerTop = container.getBoundingClientRect().top
      let nextPath = files[0].path
      for (const file of files) {
        const section = sectionRefs.current.get(file.path)
        if (!section) continue
        const offset = section.getBoundingClientRect().top - containerTop
        if (offset <= 8) nextPath = file.path
        else break
      }
      setActivePath(nextPath)
    })
  }, [continuous, files])

  const fallbackReason = continuousGuard.reason === 'files'
    ? t('detail.continuousFileLimit', { count: continuousGuard.fileCount })
    : continuousGuard.reason === 'text'
      ? t('detail.continuousSizeLimit')
      : ''

  if (!entry) return null

  return (
    <Modal
      layoutKey="review-detail"
      isOpen={isOpen}
      onClose={onClose}
      title=""
      size="xl"
      initialWidth={1160}
      // 审核详情需要看足量 diff：不再用 size="xl" 的 600px 档位，改为 min(视口高 - 80, 760)。
      // 1280×800 下 = 720（body 从 432 → 592），四类提示块全齐时 diff 仍有 ≥240px；
      // 用户手动拖过/最大化过的高度优先，其它弹窗行为不变。（80 而非 96：实测 96 时最挤场景
      // diff 卡片只有 235px，差 5px 不到 240 的目标，而 80 上下各留 40px 仍不贴屏幕边）
      initialMaxHeight={760}
      initialViewportGap={80}
      bodyScroll
      footer={
        <div className="flex justify-between" data-review-footer>
          <Button variant="ghost" size="sm" onClick={onClose}>{t('detail.close')}</Button>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={approving}
              onClick={onReject}
              className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
            >
              <ShieldX size={14} className="mr-1" />
              {t('detail.reject')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={approving}
              onClick={async () => {
                setApproving(true)
                try {
                  await onApprove()
                } finally {
                  setApproving(false)
                }
              }}
              className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
            >
              {approving ? (
                <>
                  <Loader2 size={14} className="mr-1 animate-spin" />
                  {t('detail.processing')}
                </>
              ) : (
                <>
                  <ShieldCheck size={14} className="mr-1" />
                  {t('detail.approve')}
                </>
              )}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex items-center gap-4 pb-3 mb-3 border-b border-gray-100">
        <div className="w-14 h-14 rounded-xl flex items-center justify-center flex-shrink-0 bg-amber-50">
          <FileText size={28} className="text-amber-500" />
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-semibold text-macos-text mb-1 truncate">{entry.name}</h2>
          <div className="flex flex-wrap items-center gap-3 text-xs text-macos-text-tertiary">
            <span className={`inline-flex items-center px-2.5 py-1 rounded-lg text-sm font-medium ${kindTone[entry.kind]}`}>
              {reviewKindLabel(entry.kind)}
            </span>
            {/* 基线落后于线上：标出来（通过时后端会拒绝并给出原文错误，不做静默禁用） */}
            {entry.stale && (
              <span
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium bg-orange-50 text-orange-600"
                title={t('detail.staleTitle')}
              >
                <History size={12} />
                {t('detail.stale')}
              </span>
            )}
            <span className="inline-flex items-center gap-1">
              <Clock size={12} />
              {formatRelativeTime(entry.timestamp)}
            </span>
            <span>{entry.source === 'create' ? t('detail.create') : t('detail.update')}</span>
            <span>{t('detail.fileCount', { count: files.length || entry.files.length })}</span>
          </div>
        </div>
      </div>

      <ReviewReferenceImpact kind={entry.kind} name={entry.name} />

      {/* 二进制文件：不进快照、不参与 diff，通过时也不会被改写或删除 */}
      <BinaryFilesNote files={binaryFiles} />

      {/* 基线已落后：给出原因，不把「点了没反应」当交互。文案压到两行以内（原来三行左右，白吃 diff 的高度） */}
      {entry.stale && (
        <div className="mb-1 rounded-lg border border-orange-100 bg-orange-50 px-2.5 py-1.5 text-xs leading-4 text-orange-700">
          {t('detail.staleHint')}
        </div>
      )}

      {/* 快照之外的线上（HEAD）文件：不在快照内，通过时保留（只删 HEAD 里快照域内的文本文件） */}
      <KeptFilesNote files={keptFiles} />

      {/* 本次通过会删除的文件：删除不可逆，审核前必须看得见；已过时的条目标注为「--force 才会删」 */}
      <DeleteFilesNote files={deletedFiles} stale={entry.stale === true} />

      {/* 左栏与右侧 diff 各自滚动；整个 workbench 保留 min-h-[120px]。极端矮窗时
          Modal body 自己滚动，底栏是 footer 的 flex-shrink-0，不会被挤出或裁掉。 */}
      <div
        ref={setWorkbenchNode}
        className="relative flex min-h-[120px] flex-1"
        data-review-workbench-width={workbenchWidth ?? ''}
      >
        {loading ? (
          <div className="flex h-full min-h-[120px] w-full items-center justify-center text-sm text-macos-text-tertiary">
            {t('detail.loading')}
          </div>
        ) : files.length === 0 ? (
          <div className="flex h-full min-h-[120px] w-full items-center justify-center text-sm text-macos-text-tertiary">
            {t('detail.emptySnapshot')}
          </div>
        ) : (
          <>
            {showSidebar && (
              <>
                <div
                  className="shrink-0 overflow-hidden rounded-macos border border-gray-100 bg-gray-50"
                  style={{ width: sidebarWidth }}
                  data-review-sidebar
                >
                  <ReviewFileNavigator
                    files={files}
                    activePath={activeFile?.path || ''}
                    mode={viewMode}
                    collapsed={collapsedDirs}
                    onModeChange={changeViewMode}
                    onToggleDirectory={toggleDirectory}
                    onSelect={scrollToFile}
                  />
                </div>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t('detail.resizeFilesPane')}
                  aria-valuemin={REVIEW_SIDEBAR_MIN_WIDTH}
                  aria-valuemax={REVIEW_SIDEBAR_MAX_WIDTH}
                  aria-valuenow={sidebarWidth}
                  tabIndex={-1}
                  onMouseDown={handleSplitterMouseDown}
                  onDoubleClick={resetSidebarWidth}
                  className="h-full w-2.5 shrink-0 cursor-col-resize select-none"
                  data-review-pane-splitter
                />
              </>
            )}

            <div
              className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-macos border border-gray-100 bg-white"
              data-review-diff-pane
            >
              <div className="flex h-10 shrink-0 items-center gap-2 border-b border-gray-100 bg-white px-2.5">
                {!showSidebar && (
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(true)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-gray-200 px-2 py-1 text-xs text-macos-text-secondary hover:bg-gray-50"
                    data-review-open-files
                  >
                    <Files size={13} />
                    {t('detail.filesButton', { count: files.length })}
                  </button>
                )}
                <span className="shrink-0 text-xs font-medium text-macos-text">{t('detail.diffTitle')}</span>
                {!continuous && (
                  <span className="shrink-0 rounded bg-orange-50 px-1.5 py-0.5 text-[10px] text-orange-600">
                    {t('detail.singleFileMode')}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-right font-mono text-[10px] text-macos-text-tertiary">
                  {activeFile?.path || ''}
                </span>
                {activeStatus && <span className="shrink-0 text-[10px] text-macos-text-tertiary">{t(`detail.fileStatus.${activeStatus.status}`)}</span>}
              </div>
              {!continuous && fallbackReason && (
                <div className="shrink-0 border-b border-orange-100 bg-orange-50 px-3 py-1.5 text-[11px] leading-4 text-orange-700" data-review-fallback-reason>
                  {fallbackReason}
                </div>
              )}
              <div
                ref={diffScrollRef}
                onScroll={handleDiffScroll}
                className="min-h-0 flex-1 overflow-y-auto"
                data-review-diff-scroll
              >
                {renderedFiles.map((file) => (
                  <section
                    key={file.path}
                    ref={(node) => {
                      if (node) sectionRefs.current.set(file.path, node)
                      else sectionRefs.current.delete(file.path)
                    }}
                    className="border-b border-gray-100 last:border-b-0"
                    data-review-file-section={file.path}
                  >
                    <ReviewFileSectionHeader file={file} />
                    <ReviewFileDiffView file={file} />
                  </section>
                ))}
              </div>
            </div>

            {!showSidebar && drawerOpen && (
              <div className="absolute inset-0 z-30 flex" data-review-files-drawer>
                <div
                  className="flex h-full flex-col overflow-hidden rounded-r-xl border-r border-gray-200 bg-white shadow-xl"
                  style={{ width: reviewDrawerWidth(sidebarWidth), maxWidth: 'calc(100% - 36px)' }}
                  data-review-files-drawer-sheet
                >
                  <div className="flex h-9 shrink-0 items-center justify-between border-b border-gray-100 px-3">
                    <span className="text-xs font-medium text-macos-text">{t('detail.filesButton', { count: files.length })}</span>
                    <button
                      type="button"
                      onClick={() => setDrawerOpen(false)}
                      className="rounded p-1 text-macos-text-tertiary hover:bg-gray-100"
                      aria-label={t('detail.close')}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="min-h-0 flex-1">
                    <ReviewFileNavigator
                      files={files}
                      activePath={activeFile?.path || ''}
                      mode={viewMode}
                      collapsed={collapsedDirs}
                      onModeChange={changeViewMode}
                      onToggleDirectory={toggleDirectory}
                      onSelect={scrollToFile}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="min-w-0 flex-1 bg-black/10"
                  aria-label={t('detail.close')}
                />
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
