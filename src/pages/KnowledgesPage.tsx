import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Search, BookOpen, FileSearch, FolderOpen } from 'lucide-react'
import { Button, ConfirmModal } from '../components/ui'
import { KnowledgeCard, KnowledgeModal, KnowledgeDetailModal, GlobalIndexModal } from '../components/knowledge'
import { useKnowledgeStore } from '../stores/knowledgeStore'
import { useToastStore } from '../stores/toastStore'
import { AssetHistoryModal } from '../components/review/AssetHistoryModal'
import { useReviewStore } from '../stores/reviewStore'
import { shouldShowAssetWriteSuccessToast } from '../utils/reviewFeedback'
import { assetSaveReferenceNotices } from '../utils/assetSaveReferenceNotice'
import { useState, useEffect, useMemo, useRef } from 'react'
import type { AssetSaveOutcome, KnowledgeFile } from '../types'
import { generateIndexContent } from '../utils/storage'
import { useRequestedAssetDetail } from '../hooks/useRequestedAssetDetail'
import { useAssetSearch } from '../hooks/useAssetSearch'
import { useInfiniteScroll } from '../hooks/useInfiniteScroll'
import { AssetListFooter } from '../components/asset/AssetListFooter'

export const KnowledgesPage: FC<{ nested?: boolean }> = ({ nested = false }) => {
  const { t } = useTranslation('knowledge')
  const {
    knowledgeFiles, isLoaded, dataSource, total: listTotal, nextCursor, isLoadingMore,
    addKnowledgeFile, updateKnowledgeFile, deleteKnowledgeFile, loadKnowledgeFiles, loadMore: loadListMore,
  } = useKnowledgeStore()
  const { addToast } = useToastStore()
  // 变更历史弹窗（卡片 hover 的「历史版本」按钮打开）
  const [historyTarget, setHistoryTarget] = useState<{ name: string } | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)

  // 详情弹窗状态
  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const [viewingKnowledge, setViewingKnowledge] = useState<KnowledgeFile | null>(null)

  // 编辑弹窗状态
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create')
  const [editingKnowledge, setEditingKnowledge] = useState<KnowledgeFile | undefined>()

  // 删除确认弹窗状态
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deletingKnowledgeId, setDeletingKnowledgeId] = useState<string | null>(null)

  // 全局索引弹窗状态
  const [isGlobalIndexOpen, setIsGlobalIndexOpen] = useState(false)

  // 获取全局索引文件（INDEX.md）
  const globalIndexKnowledge = useMemo(() => {
    return knowledgeFiles.find(
      (k) => k.name.toLowerCase() === 'index'
    )
  }, [knowledgeFiles])

  // 动态生成索引内容（当 INDEX.md 不存在时使用）
  const generatedIndexContent = useMemo(() => {
    // 使用排除 INDEX 的线上知识文件列表来生成树形目录
    const nonIndexFiles = knowledgeFiles.filter((k) => k.name.toLowerCase() !== 'index')
    if (nonIndexFiles.length === 0) return null
    return generateIndexContent(nonIndexFiles)
  }, [knowledgeFiles])

  // 过滤知识文件（排除 INDEX.md，支持标签/category 搜索）
  // 索引开 → IPC 分页（防抖 80ms，主进程对 knowledge 把 summary/category/tags 纳入搜索）；
  // 索引关 → 原 filterKnowledgeFiles 同步语义。
  const {
    results: filteredKnowledges, paged, searching, total, hasMore, loadingMore, loadMore: loadMoreResults,
  } = useAssetSearch<KnowledgeFile>({
    kind: 'knowledges',
    items: knowledgeFiles,
    query: searchQuery,
    dataSource,
    listPaging: { total: listTotal, hasMore: nextCursor !== null, loadMore: loadListMore, loadingMore: isLoadingMore },
    localFilter: (knowledge) =>
      knowledge.name.toLowerCase() !== 'index' &&
      (knowledge.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        knowledge.summary?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        knowledge.content?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        knowledge.category?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        knowledge.tags?.some((tag) => tag.toLowerCase().includes(searchQuery.toLowerCase()))),
  })

  useInfiniteScroll({
    rootRef: scrollRef,
    sentinelRef: footerRef,
    enabled: paged && hasMore && !loadingMore,
    onLoadMore: loadMoreResults,
  })

  // 按分类分组
  const groupedKnowledges = useMemo(() => {
    const groups = new Map<string, KnowledgeFile[]>()
    for (const knowledge of filteredKnowledges) {
      const category = knowledge.category || ''
      if (!groups.has(category)) {
        groups.set(category, [])
      }
      groups.get(category)!.push(knowledge)
    }
    // 排序：无分类在前，然后按分类名排序
    const sortedEntries = Array.from(groups.entries()).sort(([a], [b]) => {
      if (a === '' && b !== '') return -1
      if (a !== '' && b === '') return 1
      return a.localeCompare(b)
    })
    return sortedEntries
  }, [filteredKnowledges])

  // 首次加载时从本地读取知识库数据
  useEffect(() => {
    loadKnowledgeFiles()
  }, [loadKnowledgeFiles])

  // 打开创建弹窗
  const handleCreateClick = () => {
    setModalMode('create')
    setEditingKnowledge(undefined)
    setIsModalOpen(true)
  }

  // 点击卡片 - 查看详情
  const handleCardClick = (knowledge: KnowledgeFile) => {
    setViewingKnowledge(knowledge)
    setIsDetailOpen(true)
  }

  useRequestedAssetDetail(
    'knowledges',
    isLoaded,
    knowledgeFiles,
    handleCardClick,
    (knowledge) => knowledge.filepath || knowledge.name,
    { hasMore: nextCursor !== null, loadMore: loadListMore },
  )

  // 关闭详情弹窗
  const handleDetailClose = () => {
    setIsDetailOpen(false)
    setViewingKnowledge(null)
  }

  // 从详情弹窗进入编辑
  const handleEditFromDetail = () => {
    if (viewingKnowledge) {
      setIsDetailOpen(false)
      setModalMode('edit')
      setEditingKnowledge(viewingKnowledge)
      setIsModalOpen(true)
    }
  }

  // 打开编辑弹窗
  const handleEditClick = (knowledge: KnowledgeFile) => {
    setModalMode('edit')
    setEditingKnowledge(knowledge)
    setIsModalOpen(true)
  }

  // 关闭编辑弹窗
  const handleModalClose = () => {
    setIsModalOpen(false)
    setEditingKnowledge(undefined)
  }

  // 确认创建/编辑
  const handleModalConfirm = async (knowledgeData: Omit<KnowledgeFile, 'id' | 'createdAt' | 'updatedAt' | 'type'>) => {
    const now = new Date().toISOString()

    if (modalMode === 'create') {
      // 创建新知识
      const newKnowledge: KnowledgeFile = {
        ...knowledgeData,
        id: `knowledge-${Date.now()}`,
        type: 'knowledge',
        createdAt: now,
        updatedAt: now,
      }
      return await addKnowledgeFile(newKnowledge)
    } else if (modalMode === 'edit' && editingKnowledge) {
      // 更新知识
      return await updateKnowledgeFile(editingKnowledge.id, {
        ...knowledgeData,
        updatedAt: now,
      })
    }
    return { success: false }
  }

  // 点击删除
  const handleDeleteClick = (knowledgeId: string) => {
    // 托管开启时删除入口关闭（入队模型下做不到「先审后删」），仍按原按钮行为给一句说明
    if (useReviewStore.getState().status.managed) {
      addToast(t('page.managedDeleteBlocked'), 'warning')
      return
    }
    setDeletingKnowledgeId(knowledgeId)
    setDeleteConfirmOpen(true)
  }

  // 确认删除
  const handleConfirmDelete = async () => {
    if (deletingKnowledgeId) {
      const success = await deleteKnowledgeFile(deletingKnowledgeId)
      if (success) {
        addToast(t('page.deleteSuccess'), 'success')
      } else {
        addToast(t('page.deleteFailed'), 'error')
      }
    }
    setDeleteConfirmOpen(false)
    setDeletingKnowledgeId(null)
  }

  // 取消删除
  const handleCancelDelete = () => {
    setDeleteConfirmOpen(false)
    setDeletingKnowledgeId(null)
  }

  // 保存全局索引（将动态生成的内容直接保存为 INDEX.md）
  const handleSaveGlobalIndex = async () => {
    let outcome: AssetSaveOutcome = { success: false }
    if (globalIndexKnowledge) {
      // 已存在则覆盖更新
      outcome = await updateKnowledgeFile(globalIndexKnowledge.id, {
        content: generatedIndexContent || '',
        updatedAt: new Date().toISOString(),
      })
    } else {
      // 不存在则新建
      const now = new Date().toISOString()
      const newKnowledge: KnowledgeFile = {
        id: `knowledge-${Date.now()}`,
        name: 'INDEX',
        type: 'knowledge',
        summary: t('page.globalIndexSummary'),
        content: generatedIndexContent || '',
        tags: ['index'],
        createdAt: now,
        updatedAt: now,
      }
      outcome = await addKnowledgeFile(newKnowledge)
    }
    if (outcome.success) {
      setIsGlobalIndexOpen(false)
      if (!outcome.unchanged && shouldShowAssetWriteSuccessToast(useReviewStore.getState().status.managed)) {
        addToast(t('page.saveSuccess'), 'success')
      }
      for (const notice of assetSaveReferenceNotices(outcome)) addToast(notice, 'warning')
    } else {
      addToast(outcome.error || t('page.saveFailed'), 'error')
    }
  }

  // 刷新全局索引（从磁盘重新加载后再生成目录结构）
  const handleRefreshGlobalIndex = async (): Promise<string | null> => {
    await loadKnowledgeFiles() // 从磁盘重新读取知识库文件
    const latestFiles = useKnowledgeStore.getState().knowledgeFiles
    const nonIndexFiles = latestFiles.filter((k) => k.name.toLowerCase() !== 'index')
    if (nonIndexFiles.length === 0) {
      addToast(t('page.refreshSuccess'), 'success')
      return null
    }
    const freshContent = generateIndexContent(nonIndexFiles)
    addToast(t('page.refreshSuccess'), 'success')
    return freshContent
  }

  const innerContent = (
    <>
      {/* 页面头部 */}
      <div className="h-16 px-6 flex items-center justify-between">
        {/* 左侧：按钮组 */}
        <div className="flex items-center gap-2">
          {/* 全局索引按钮 */}
          <button
            onClick={() => setIsGlobalIndexOpen(true)}
            className="flex items-center gap-1.5 px-3 py-2 text-sm text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <FileSearch size={16} />
            <span>{t('page.globalIndex')}</span>
          </button>
        </div>

          {/* 右侧：搜索和新建 */}
          <div className="flex items-center gap-3">
            {/* 搜索框 */}
            <div className="relative">
              <Search
                size={16}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-macos-text-tertiary"
              />
              <input
                type="text"
                placeholder=""
                data-testid="asset-search" data-asset-page="knowledges"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9 pr-4 py-2 w-48 text-sm bg-white border border-gray-200 rounded-lg
                           placeholder:text-macos-text-tertiary focus:outline-none
                           hover:border-gray-300 focus:border-gray-400
                           focus:shadow-[0_4px_12px_rgba(0,0,0,0.08)]
                           transition-[border-color,box-shadow] duration-200"
              />
            </div>

            <Button
              variant="outline"
              onClick={handleCreateClick}
              className="group bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg py-2 text-sm overflow-hidden"
            >
              <Plus size={16} className="flex-shrink-0" />
              <span className="max-w-0 group-hover:max-w-[80px] overflow-hidden whitespace-nowrap transition-[max-width,margin] duration-500 ease-in-out group-hover:ml-1.5">
                {t('page.create')}
              </span>
            </Button>
          </div>
        </div>

        {/* 页面内容 */}
        <div ref={scrollRef} data-testid="asset-scroll" data-asset-page="knowledges" className="flex-1 p-6 overflow-y-auto">
          {filteredKnowledges.length > 0 ? (
            <div className="max-w-6xl mx-auto space-y-6">
              {groupedKnowledges.map(([category, knowledges]) => (
                <div key={category}>
                  {/* 分类标题 */}
                  {category && (
                    <div className="flex items-center gap-2 mb-3 px-1">
                      <FolderOpen size={14} className="text-gray-400" />
                      <span className="text-sm font-medium text-gray-500">{category}</span>
                      <span className="text-xs text-gray-400">({knowledges.length})</span>
                    </div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3" data-testid="asset-list" data-asset-page="knowledges">
                    {knowledges.map((knowledge) => (
                      <KnowledgeCard
                        key={knowledge.id}
                        knowledge={knowledge}
                        onClick={() => handleCardClick(knowledge)}
                        onEdit={() => handleEditClick(knowledge)}
                        onDelete={() => handleDeleteClick(knowledge.id)}
                        onHistory={() => setHistoryTarget({ name: knowledge.filepath || (knowledge.category ? `${knowledge.category}/${knowledge.name}` : knowledge.name) })}
                      />
                    ))}
                  </div>
                </div>
              ))}
              {paged ? (
                <AssetListFooter
                  kind="knowledges"
                  loaded={filteredKnowledges.length}
                  total={total}
                  loading={loadingMore || searching}
                  sentinelRef={footerRef}
                />
              ) : null}
            </div>
          ) : (
            /* 空状态 */
            <div className="h-full flex flex-col items-center justify-center text-center">
              <div className="w-20 h-20 rounded-full bg-gray-100 flex items-center justify-center">
                <BookOpen size={32} className="text-macos-text-tertiary" />
              </div>
            </div>
          )}
        </div>

      {/* 创建/编辑知识库弹窗 */}
      <KnowledgeModal
        isOpen={isModalOpen}
        onClose={handleModalClose}
        onConfirm={handleModalConfirm}
        mode={modalMode}
        initialData={editingKnowledge}
        existingNames={knowledgeFiles.map((k) => k.name)}
        isNameLocked={false}
      />

      {/* 删除确认弹窗 */}
      <ConfirmModal
        isOpen={deleteConfirmOpen}
        title={t('page.deleteTitle')}
        message={t('page.deleteMessage')}
        confirmText={t('common:confirm.delete')}
        cancelText={t('common:confirm.cancel')}
        onConfirm={handleConfirmDelete}
        onCancel={handleCancelDelete}
      />

      {/* 知识库详情弹窗 */}
      <KnowledgeDetailModal
        isOpen={isDetailOpen}
        onClose={handleDetailClose}
        onEdit={handleEditFromDetail}
        knowledge={viewingKnowledge}
      />

      {/* 全局索引弹窗 */}
      <GlobalIndexModal
        isOpen={isGlobalIndexOpen}
        onClose={() => setIsGlobalIndexOpen(false)}
        content={globalIndexKnowledge?.content || null}
        exists={!!globalIndexKnowledge}
        generatedContent={generatedIndexContent}
        onSave={handleSaveGlobalIndex}
        onRefresh={handleRefreshGlobalIndex}
      />

      {/* 变更历史弹窗 */}
      <AssetHistoryModal
        isOpen={!!historyTarget}
        onClose={() => setHistoryTarget(null)}
        kind="knowledges"
        name={historyTarget?.name || ''}
      />
    </>
  )

  if (nested) {
    return innerContent
  }

  return (
    <div className="h-full pl-4 pr-4 pt-4 pb-4">
      {/* 白色圆角卡片容器 */}
      <div className="h-full bg-white rounded-2xl shadow-sm flex flex-col overflow-hidden">
        {innerContent}
      </div>
    </div>
  )
}
