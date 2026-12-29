import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Search, FolderOpen } from 'lucide-react'
import { Button, ConfirmModal } from '../components/ui'
import { WorkflowCard, CreateWorkflowModal, WorkflowDetailModal } from '../components/workflow'
import { LegacyWorkflowNotice } from '../components/workflow/LegacyWorkflowNotice'
import { useWorkflowStore } from '../stores/workflowStore'
import { loadLegacyWorkflows } from '../utils/storage'
import { useAppStore } from '../stores/appStore'
import { useToastStore } from '../stores/toastStore'
import { AssetHistoryModal } from '../components/review/AssetHistoryModal'
import { useReviewStore } from '../stores/reviewStore'
import { useState, useEffect, useRef } from 'react'
import type { Workflow } from '../types'
import { useRequestedAssetDetail } from '../hooks/useRequestedAssetDetail'
import { useAssetSearch } from '../hooks/useAssetSearch'
import { useInfiniteScroll } from '../hooks/useInfiniteScroll'
import { AssetListFooter } from '../components/asset/AssetListFooter'

export const WorkflowsPage: FC<{ nested?: boolean }> = ({ nested = false }) => {
  const { t } = useTranslation('workflows')
  const {
    workflows, addWorkflow, deleteWorkflow, isLoaded, dataSource, total: listTotal, nextCursor, isLoadingMore,
    loadWorkflows, loadMore: loadListMore,
  } = useWorkflowStore()
  const { startEditing } = useAppStore()
  const { addToast } = useToastStore()
  // 变更历史弹窗（卡片 hover 的「历史版本」按钮打开）
  const [historyTarget, setHistoryTarget] = useState<{ name: string } | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)

  // 旧单文件工作流（.ocean/workflows/*.md）迁移提示：可关闭（P2-24）
  const LEGACY_NOTICE_KEY = 'ocean.legacyWorkflowNotice.dismissed'
  const [legacyWorkflows, setLegacyWorkflows] = useState<string[]>([])
  const [legacyDismissed, setLegacyDismissed] = useState(() => {
    try { return localStorage.getItem(LEGACY_NOTICE_KEY) === '1' } catch { return false }
  })

  // 详情弹窗状态
  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const [viewingWorkflow, setViewingWorkflow] = useState<Workflow | null>(null)

  // 删除确认弹窗状态
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deletingWorkflowId, setDeletingWorkflowId] = useState<string | null>(null)
  const [deletingWorkflowName, setDeletingWorkflowName] = useState<string>('')

  // 组件挂载时加载本地数据
  useEffect(() => {
    if (!isLoaded) {
      loadWorkflows()
    }
  }, [isLoaded, loadWorkflows])

  // 旧单文件工作流只检测一次（只读 IPC，网页端返回空数组）
  useEffect(() => {
    let cancelled = false
    loadLegacyWorkflows()
      .then((files) => { if (!cancelled) setLegacyWorkflows(files) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  const dismissLegacyNotice = () => {
    setLegacyDismissed(true)
    try { localStorage.setItem(LEGACY_NOTICE_KEY, '1') } catch {}
  }

  // 过滤工作流：索引开 → IPC 分页（防抖 80ms）；索引关 → 原同步 filter
  const {
    results: filteredWorkflows, paged, searching, total, hasMore, loadingMore, loadMore: loadMoreResults,
  } = useAssetSearch<Workflow>({
    kind: 'workflows',
    items: workflows,
    query: searchQuery,
    dataSource,
    listPaging: { total: listTotal, hasMore: nextCursor !== null, loadMore: loadListMore, loadingMore: isLoadingMore },
    localFilter: (wf) =>
      wf.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      !!wf.description?.toLowerCase().includes(searchQuery.toLowerCase()),
  })

  useInfiniteScroll({
    rootRef: scrollRef,
    sentinelRef: footerRef,
    enabled: paged && hasMore && !loadingMore,
    onLoadMore: loadMoreResults,
  })

  // 新建工作流：不写盘、不入队，直接进入画布的编辑会话（编辑器是唯一写入口）
  const handleCreateWorkflow = (name: string, description: string) => {
    setIsCreateModalOpen(false)
    setTimeout(() => {
      startEditing(null, { name, description })
    }, 100)
  }

  // 点击删除
  const handleDeleteClick = (workflowId: string, workflowName: string) => {
    // 托管开启时删除入口关闭（入队模型下做不到「先审后删」），仍按原按钮行为给一句说明
    if (useReviewStore.getState().status.managed) {
      addToast(t('page.managedDeleteBlocked'), 'warning')
      return
    }
    setDeletingWorkflowId(workflowId)
    setDeletingWorkflowName(workflowName)
    setDeleteConfirmOpen(true)
  }

  // 确认删除
  const handleConfirmDelete = async () => {
    if (deletingWorkflowId) {
      const success = await deleteWorkflow(deletingWorkflowId)
      if (success) {
        addToast(t('page.deleteSuccess'), 'success')
      } else {
        addToast(t('page.deleteFailed'), 'error')
      }
    }
    setDeleteConfirmOpen(false)
    setDeletingWorkflowId(null)
    setDeletingWorkflowName('')
  }

  // 取消删除
  const handleCancelDelete = () => {
    setDeleteConfirmOpen(false)
    setDeletingWorkflowId(null)
    setDeletingWorkflowName('')
  }

  // 点击卡片 - 查看详情
  const handleCardClick = (workflow: Workflow) => {
    setViewingWorkflow(workflow)
    setIsDetailOpen(true)
  }

  useRequestedAssetDetail('workflows', isLoaded, workflows, handleCardClick, undefined, { hasMore: nextCursor !== null, loadMore: loadListMore })

  // 关闭详情弹窗
  const handleDetailClose = () => {
    setIsDetailOpen(false)
    setViewingWorkflow(null)
  }

  // 从详情弹窗进入编辑
  const handleEditFromDetail = () => {
    if (viewingWorkflow) {
      setIsDetailOpen(false)
      startEditing(viewingWorkflow.id)
    }
  }

  const innerContent = (
    <>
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
              data-testid="asset-search" data-asset-page="workflows"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 pr-4 py-2 w-56 text-sm bg-white border border-gray-200 rounded-lg
                         placeholder:text-macos-text-tertiary focus:outline-none
                         hover:border-gray-300 focus:border-gray-400
                         focus:shadow-[0_4px_12px_rgba(0,0,0,0.08)]
                         transition-[border-color,box-shadow] duration-200"
            />
          </div>

          <Button
            variant="outline"
            onClick={() => setIsCreateModalOpen(true)}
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
      <div ref={scrollRef} data-testid="asset-scroll" data-asset-page="workflows" className="flex-1 p-6 overflow-y-auto">
        {!legacyDismissed && (
          <LegacyWorkflowNotice files={legacyWorkflows} onDismiss={dismissLegacyNotice} />
        )}
        {filteredWorkflows.length > 0 ? (
          <div className="max-w-6xl mx-auto">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" data-testid="asset-list" data-asset-page="workflows">
              {filteredWorkflows.map((workflow) => (
                <WorkflowCard
                  key={workflow.id}
                  workflow={workflow}
                  onClick={() => handleCardClick(workflow)}
                  onEdit={() => startEditing(workflow.id)}
                  onDelete={() => handleDeleteClick(workflow.id, workflow.name)}
                  onHistory={() => setHistoryTarget({ name: workflow.name })}
                />
              ))}
            </div>
            {paged ? (
              <AssetListFooter
                kind="workflows"
                loaded={filteredWorkflows.length}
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
              <FolderOpen size={32} className="text-macos-text-tertiary" />
            </div>
          </div>
        )}
      </div>

      {/* 创建弹窗 */}
      <CreateWorkflowModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onConfirm={handleCreateWorkflow}
        existingNames={workflows.map((wf) => wf.name)}
      />

      {/* 删除确认弹窗 */}
      <ConfirmModal
        isOpen={deleteConfirmOpen}
        title={t('page.deleteTitle')}
        message={t('page.deleteMessage', { name: deletingWorkflowName })}
        confirmText={t('common:confirm.delete')}
        cancelText={t('common:confirm.cancel')}
        onConfirm={handleConfirmDelete}
        onCancel={handleCancelDelete}
      />

      {/* 工作流详情弹窗 */}
      <WorkflowDetailModal
        isOpen={isDetailOpen}
        onClose={handleDetailClose}
        onEdit={handleEditFromDetail}
        workflow={viewingWorkflow}
      />

      {/* 变更历史弹窗 */}
      <AssetHistoryModal
        isOpen={!!historyTarget}
        onClose={() => setHistoryTarget(null)}
        kind="workflows"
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
  )}
