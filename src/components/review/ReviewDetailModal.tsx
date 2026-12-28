import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactDiffViewer from 'react-diff-viewer-continued'
import { Clock, FileText, History, Loader2, ShieldCheck, ShieldX } from 'lucide-react'
import { Modal, Button } from '../ui'
import type { AssetKind, ReviewEntry, ReviewFileDiff } from '../../types'
import { reviewKindLabel, formatRelativeTime } from '../../utils/reviewFilters'
import { loadReviewDetail } from '../../utils/storage'
import { ReviewReferenceImpact } from '../reference/ReviewReferenceImpact'
// 与 CLI 同一份实现（review-text 是纯文本模块，无 node 依赖才能进渲染进程；
// review-diff 要读 git 历史，只能在主进程用）
import { deletedFilesSummary, stripReviewFields } from '../../../electron/core/review-text'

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
 * 措辞必须区分（与 CLI 文本输出共用同一句常量，不搞两套口径）。
 * 色彩仍用 warning：无论能不能过，删文件都是不可逆的，不用颜色淡它的严重性，靠文字说清条件。
 */
export const DeleteFilesNote: FC<{ files: string[]; stale?: boolean }> = ({ files, stale = false }) => {
  if (files.length === 0) return null
  return (
    <FileListNote
      tone="warning"
      summary={`${deletedFilesSummary(files.length, stale)}：`}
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
  if (before === after) {
    return (
      <div className="h-full flex items-center justify-center text-sm text-macos-text-tertiary">
        {t('detail.noContentChange')}
      </div>
    )
  }

  // 未量到（SSR / 首帧）时按窄处理：宁可默认 unified，也不默认把新增行推到可视区外
  const splitView = shouldUseSplitView(containerWidth)

  return (
    <div ref={measureRef} className="w-full">
      <ReactDiffViewer
        oldValue={before}
        newValue={after}
        splitView={splitView}
        useDarkTheme={false}
        hideLineNumbers={false}
        styles={{
          contentText: { fontSize: '12px', fontFamily: 'monospace' },
          // 库默认给 table 加了 min-width:1000px（只在视口 ≤768px 时失效），弹窗内容区只有
          // 622px 时它就会横向溢出。去掉后 table 贴合容器宽度，长行走 contentText 自带的
          // white-space:pre-wrap / line-break:anywhere 软换行；父容器的 overflow-auto 仍在，
          // 万一还有溢出也能横向滚动，不用 overflow:hidden 把内容藏起来。
          diffContainer: { minWidth: 'unset' },
        }}
      />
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

  useEffect(() => {
    if (!isOpen || !entry) return
    let cancelled = false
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

  if (!entry) return null

  return (
    <Modal
      layoutKey="review-detail"
      isOpen={isOpen}
      onClose={onClose}
      title=""
      size="xl"
      // 审核详情需要看足量 diff：不再用 size="xl" 的 600px 档位，改为 min(视口高 - 80, 760)。
      // 1280×800 下 = 720（body 从 432 → 592），四类提示块全齐时 diff 仍有 ≥240px；
      // 用户手动拖过/最大化过的高度优先，其它弹窗行为不变。（80 而非 96：实测 96 时最挤场景
      // diff 卡片只有 235px，差 5px 不到 240 的目标，而 80 上下各留 40px 仍不贴屏幕边）
      initialMaxHeight={760}
      initialViewportGap={80}
      bodyScroll
      footer={
        <div className="flex justify-between">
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
      {/* Modal 的 body 在非 autoHeight 下是 overflow-hidden 的定高 flex 列：附加说明块
          （二进制 / 已过时 / 保留 / 删除）多起来时，固定高度的 diff 会把 body 撑破，
          下沿被直接裁掉。bodyScroll 让 body 自己可滚（先让 diff 收缩到 min-h-[120px]，
          极端情况下仍放不下就整块滚动），不允许出现被切掉的下沿。 */}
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

      {/* 多文件切换 */}
      {files.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-2">
          {files.map((file) => (
            <button
              key={file.path}
              onClick={() => setActivePath(file.path)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                file.path === activeFile?.path
                  ? 'bg-[#E5E7EB] border border-gray-300 text-macos-text'
                  : 'text-macos-text-secondary hover:bg-[#E8EAED]'
              }`}
            >
              {file.path}
            </button>
          ))}
        </div>
      )}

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

      {/* diff 区域：高度随弹窗可用空间自适应（min-h-[120px] ≈ 6 行，保证能看到若干行），
          长内容在容器内部滚动；不再写死 420px（内容少时留白、附加块多时被裁）。
          max-h-fit：内容很短时卡片按内容高度收缩（不再在卡片里留一大片空白），
          长内容时 fit-content 远大于可用高度 → 照旧吃满可用高度、内部滚动。
          标题行与 diff 容器是 body 的直接 flex 子项（中间不套一层 flex 包装）：
          套一层 shrink 得比内容矮的包装，会让 diff 容器溢出包装、而溢出量不计入
          body 的 scrollHeight，底部就变成真的滚不出来（被裁）。 */}
      <div className="flex shrink-0 items-center justify-between mb-2">
        <span className="text-sm font-medium text-macos-text">{t('detail.diffTitle')}</span>
        <span className="text-xs text-macos-text-tertiary">{activeFile?.path || ''}</span>
      </div>
      <div className="flex-1 min-h-[120px] max-h-fit overflow-auto rounded-lg border border-gray-100">
        {loading ? (
          <div className="h-full flex items-center justify-center text-sm text-macos-text-tertiary">
            {t('detail.loading')}
          </div>
        ) : activeFile ? (
          <ReviewFileDiffView file={activeFile} />
        ) : (
          <div className="h-full flex items-center justify-center text-sm text-macos-text-tertiary">
            {t('detail.emptySnapshot')}
          </div>
        )}
      </div>
    </Modal>
  )
}
