import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import ReactDiffViewer from 'react-diff-viewer-continued'
import { Clock, GitCommitHorizontal, Loader2 } from 'lucide-react'
import type { AssetKind, ReviewAssetCommit, ReviewAssetDiffFile } from '../../types'
import { loadAssetCommitDiff, loadAssetHistory } from '../../utils/storage'
import { formatRelativeTime } from '../../utils/reviewFilters'

interface AssetHistorySectionProps {
  kind: AssetKind
  name: string
}

/**
 * 单个资产的变更历史：列出托管分支上触及该资产的提交，点某条展开该次提交的逐文件 diff。
 * 未托管时显示引导文案；样式沿用弹窗内既有区块（text-sm 标题 + text-xs 说明）。
 */
export const AssetHistorySection: FC<AssetHistorySectionProps> = ({ kind, name }) => {
  const { t } = useTranslation('review')
  const [loading, setLoading] = useState(true)
  const [managed, setManaged] = useState(false)
  const [commits, setCommits] = useState<ReviewAssetCommit[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [diffFiles, setDiffFiles] = useState<ReviewAssetDiffFile[]>([])
  const [diffLoading, setDiffLoading] = useState(false)
  const [activePath, setActivePath] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    loadAssetHistory(kind, name)
      .then((res) => {
        if (cancelled) return
        setManaged(res.managed)
        setCommits(res.commits)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [kind, name])

  const toggleCommit = async (hash: string) => {
    if (expanded === hash) {
      setExpanded(null)
      setDiffFiles([])
      setActivePath('')
      return
    }
    setExpanded(hash)
    setDiffLoading(true)
    setDiffFiles([])
    setActivePath('')
    try {
      const files = await loadAssetCommitDiff(kind, name, hash)
      setDiffFiles(files)
      setActivePath(files[0]?.path || '')
    } finally {
      setDiffLoading(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-macos-text-tertiary">
        <Loader2 size={14} className="animate-spin" />
        {t('history.loading')}
      </div>
    )
  }

  if (!managed) {
    return (
      <div className="text-xs text-macos-text-tertiary">
        {t('history.notManaged')}
      </div>
    )
  }

  if (commits.length === 0) {
    return <div className="text-xs text-macos-text-tertiary">{t('history.empty')}</div>
  }

  const activeFile = diffFiles.find((f) => f.path === activePath) || diffFiles[0] || null

  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs text-macos-text-tertiary">
        {t('history.fromBranch', { count: commits.length })}
      </div>
      <div className="rounded-lg border border-gray-100 divide-y divide-gray-100">
        {commits.map((commit) => (
          <div key={commit.hash}>
            <button
              onClick={() => toggleCommit(commit.hash)}
              className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-gray-50 transition-colors"
            >
              <span className="inline-flex items-center gap-1 font-mono text-xs text-macos-text-secondary">
                <GitCommitHorizontal size={12} />
                {commit.hash.slice(0, 7)}
              </span>
              <span className="flex-1 truncate text-xs text-macos-text">{commit.message}</span>
              <span className="inline-flex items-center gap-1 text-xs text-macos-text-tertiary whitespace-nowrap">
                <Clock size={12} />
                {formatRelativeTime(commit.date)}
              </span>
            </button>
            {expanded === commit.hash && (
              <div className="px-3 pb-3">
                {diffLoading ? (
                  <div className="flex items-center gap-2 text-xs text-macos-text-tertiary py-2">
                    <Loader2 size={14} className="animate-spin" />
                    {t('history.loadingCommit')}
                  </div>
                ) : diffFiles.length === 0 ? (
                  <div className="text-xs text-macos-text-tertiary py-2">{t('history.noChanges')}</div>
                ) : (
                  <>
                    {diffFiles.length > 1 && (
                      <div className="flex flex-wrap items-center gap-1.5 mb-2">
                        {diffFiles.map((file) => (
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
                    <div className="h-64 overflow-auto rounded-lg border border-gray-100">
                      <ReactDiffViewer
                        oldValue={activeFile?.before ?? ''}
                        newValue={activeFile?.after ?? ''}
                        splitView={true}
                        useDarkTheme={false}
                        hideLineNumbers={false}
                        styles={{ contentText: { fontSize: '12px', fontFamily: 'monospace' } }}
                      />
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
