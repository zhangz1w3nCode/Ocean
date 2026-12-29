import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Search, FileText } from 'lucide-react'
import { Button, ConfirmModal } from '../components/ui'
import { ResourceCard, ResourceModal, ResourceDetailModal } from '../components/resource'
import { useResourceStore } from '../stores/resourceStore'
import { useState, useEffect, useRef } from 'react'
import type { ResourceFile } from '../types'
import { useToastStore } from '../stores/toastStore'
import { AssetHistoryModal } from '../components/review/AssetHistoryModal'
import { useReviewStore } from '../stores/reviewStore'
import { useRequestedAssetDetail } from '../hooks/useRequestedAssetDetail'
import { useAssetSearch } from '../hooks/useAssetSearch'
import { useInfiniteScroll } from '../hooks/useInfiniteScroll'
import { AssetListFooter } from '../components/asset/AssetListFooter'

export const ResourcesPage: FC = () => {
  const { t } = useTranslation('resources')
  const {
    resourceFiles, isLoaded, dataSource, total: listTotal, nextCursor, isLoadingMore,
    addResourceFile, updateResourceFile, deleteResourceFile, loadResourceFiles, loadMore: loadListMore,
  } = useResourceStore()
  const { addToast } = useToastStore()
  // 变更历史弹窗（卡片 hover 的「历史版本」按钮打开）
  const [historyTarget, setHistoryTarget] = useState<{ name: string } | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)

  // 详情弹窗状态
  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const [viewingResource, setViewingResource] = useState<ResourceFile | null>(null)

  // 编辑弹窗状态
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create')
  const [editingResource, setEditingResource] = useState<ResourceFile | undefined>()

  // 删除确认弹窗状态
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deletingResourceId, setDeletingResourceId] = useState<string | null>(null)

  // 首次加载时从本地读取资源数据
  useEffect(() => {
    loadResourceFiles()
  }, [loadResourceFiles])

  // 打开创建弹窗
  const handleCreateClick = () => {
    setModalMode('create')
    setEditingResource(undefined)
    setIsModalOpen(true)
  }

  // 点击卡片 - 查看详情
  const handleCardClick = (resource: ResourceFile) => {
    setViewingResource(resource)
    setIsDetailOpen(true)
  }

  useRequestedAssetDetail('resources', isLoaded, resourceFiles, handleCardClick, undefined, { hasMore: nextCursor !== null, loadMore: loadListMore })

  // 关闭详情弹窗
  const handleDetailClose = () => {
    setIsDetailOpen(false)
    setViewingResource(null)
  }

  // 从详情弹窗进入编辑
  const handleEditFromDetail = () => {
    if (viewingResource) {
      setIsDetailOpen(false)
      setModalMode('edit')
      setEditingResource(viewingResource)
      setIsModalOpen(true)
    }
  }

  // 打开编辑弹窗
  const handleEditClick = (resource: ResourceFile) => {
    setModalMode('edit')
    setEditingResource(resource)
    setIsModalOpen(true)
  }

  // 关闭编辑弹窗
  const handleModalClose = () => {
    setIsModalOpen(false)
    setEditingResource(undefined)
  }

  // 确认创建/编辑
  const handleModalConfirm = async (resourceData: Omit<ResourceFile, 'id' | 'createdAt' | 'updatedAt'>) => {
    const now = new Date().toISOString()

    if (modalMode === 'create') {
      // 创建新资源
      const newResource: ResourceFile = {
        ...resourceData,
        id: `resource-${Date.now()}`,
        createdAt: now,
        updatedAt: now,
      }
      return await addResourceFile(newResource)
    } else if (modalMode === 'edit' && editingResource) {
      // 更新资源
      return await updateResourceFile(editingResource.id, {
        ...resourceData,
        updatedAt: now,
      })
    }
    return { success: false }
  }

  // 点击删除
  const handleDeleteClick = (resourceId: string) => {
    // 托管开启时删除入口关闭（入队模型下做不到「先审后删」），仍按原按钮行为给一句说明
    if (useReviewStore.getState().status.managed) {
      addToast(t('page.managedDeleteBlocked'), 'warning')
      return
    }
    setDeletingResourceId(resourceId)
    setDeleteConfirmOpen(true)
  }

  // 确认删除
  const handleConfirmDelete = async () => {
    if (deletingResourceId) {
      const success = await deleteResourceFile(deletingResourceId)
      if (success) {
        addToast(t('page.deleteSuccess'), 'success')
      } else {
        addToast(t('page.deleteFailed'), 'error')
      }
    }
    setDeleteConfirmOpen(false)
    setDeletingResourceId(null)
  }

  // 取消删除
  const handleCancelDelete = () => {
    setDeleteConfirmOpen(false)
    setDeletingResourceId(null)
  }

  // 过滤资源文件：索引开 → IPC 分页（防抖 80ms）；索引关 → 原同步 filter
  const {
    results: filteredResources, paged, searching, total, hasMore, loadingMore, loadMore: loadMoreResults,
  } = useAssetSearch<ResourceFile>({
    kind: 'resources',
    items: resourceFiles,
    query: searchQuery,
    dataSource,
    listPaging: { total: listTotal, hasMore: nextCursor !== null, loadMore: loadListMore, loadingMore: isLoadingMore },
    localFilter: (resource) =>
      resource.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      !!resource.description?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      !!resource.content?.toLowerCase().includes(searchQuery.toLowerCase()),
  })

  useInfiniteScroll({
    rootRef: scrollRef,
    sentinelRef: footerRef,
    enabled: paged && hasMore && !loadingMore,
    onLoadMore: loadMoreResults,
  })

  return (
    <div className="h-full pl-4 pr-4 pt-4 pb-4">
      {/* 白色圆角卡片容器 */}
      <div className="h-full bg-white rounded-2xl shadow-sm flex flex-col overflow-hidden">
        {/* 页面头部 */}
        <div className="h-16 px-6 flex items-center justify-end">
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
                data-testid="asset-search" data-asset-page="resources"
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
        <div ref={scrollRef} data-testid="asset-scroll" data-asset-page="resources" className="flex-1 p-6 overflow-y-auto">
          {filteredResources.length > 0 ? (
            <div className="max-w-6xl mx-auto">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3" data-testid="asset-list" data-asset-page="resources">
                {filteredResources.map((resource) => (
                  <ResourceCard
                    key={resource.id}
                    resource={resource}
                    onClick={() => handleCardClick(resource)}
                    onEdit={() => handleEditClick(resource)}
                    onDelete={() => handleDeleteClick(resource.id)}
                    onHistory={() => setHistoryTarget({ name: resource.name })}
                  />
                ))}
              </div>
              {paged ? (
                <AssetListFooter
                  kind="resources"
                  loaded={filteredResources.length}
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
                <FileText size={32} className="text-macos-text-tertiary" />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 创建/编辑资源弹窗 */}
      <ResourceModal
        isOpen={isModalOpen}
        onClose={handleModalClose}
        onConfirm={handleModalConfirm}
        mode={modalMode}
        initialData={editingResource}
        existingNames={resourceFiles.map((r) => r.name)}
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

      {/* 资源详情弹窗 */}
      <ResourceDetailModal
        isOpen={isDetailOpen}
        onClose={handleDetailClose}
        onEdit={handleEditFromDetail}
        resource={viewingResource}
      />

      {/* 变更历史弹窗 */}
      <AssetHistoryModal
        isOpen={!!historyTarget}
        onClose={() => setHistoryTarget(null)}
        kind="resources"
        name={historyTarget?.name || ''}
      />
    </div>
  )
}
