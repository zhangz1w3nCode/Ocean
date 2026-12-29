import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Search, Bot } from 'lucide-react'
import { Button } from '../components/ui/Button'
import { ConfirmModal } from '../components/ui/ConfirmModal'
import { AgentCard } from '../components/agent/AgentCard'
import { useAgentStore } from '../stores/agentStore'
import { lazy, Suspense, useState, useEffect, useRef } from 'react'
import type { AgentFile } from '../types'
import { useToastStore } from '../stores/toastStore'
import { useReviewStore } from '../stores/reviewStore'
import { useRequestedAssetDetail } from '../hooks/useRequestedAssetDetail'
import { useAssetSearch } from '../hooks/useAssetSearch'
import { useInfiniteScroll } from '../hooks/useInfiniteScroll'
import { AssetListFooter } from '../components/asset/AssetListFooter'

// 弹窗（含 MarkdownRenderer / 编辑器 / 历史 diff）只在真正打开时加载：
// 它们不属于首屏卡片内容，留在页面 chunk 里会把默认页内容渲染推迟 200 ms 以上。
const AgentModal = lazy(() => import('../components/agent/AgentModal').then((m) => ({ default: m.AgentModal })))
const AgentDetailModal = lazy(() => import('../components/agent/AgentDetailModal').then((m) => ({ default: m.AgentDetailModal })))
const AssetHistoryModal = lazy(() => import('../components/review/AssetHistoryModal').then((m) => ({ default: m.AssetHistoryModal })))

export const AgentsPage: FC = () => {
  const { t } = useTranslation('agents')
  const {
    agentFiles, isLoaded, dataSource, total: listTotal, nextCursor, isLoadingMore,
    addAgentFile, updateAgentFile, deleteAgentFile, loadAgentFiles, loadMore: loadListMore,
  } = useAgentStore()
  const { addToast } = useToastStore()
  // 变更历史弹窗（卡片 hover 的「历史版本」按钮打开）
  const [historyTarget, setHistoryTarget] = useState<{ name: string } | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)

  // 详情弹窗状态
  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const [viewingAgent, setViewingAgent] = useState<AgentFile | null>(null)

  // 编辑弹窗状态
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create')
  const [editingAgent, setEditingAgent] = useState<AgentFile | undefined>()

  // 删除确认弹窗状态
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deletingAgentId, setDeletingAgentId] = useState<string | null>(null)

  // 首次加载时从本地读取智能体数据
  useEffect(() => {
    loadAgentFiles()
  }, [loadAgentFiles])

  // 打开创建弹窗
  const handleCreateClick = () => {
    setModalMode('create')
    setEditingAgent(undefined)
    setIsModalOpen(true)
  }

  // 点击卡片 - 查看详情
  const handleCardClick = (agent: AgentFile) => {
    setViewingAgent(agent)
    setIsDetailOpen(true)
  }

  useRequestedAssetDetail('agents', isLoaded, agentFiles, handleCardClick, undefined, { hasMore: nextCursor !== null, loadMore: loadListMore })

  // 关闭详情弹窗
  const handleDetailClose = () => {
    setIsDetailOpen(false)
    setViewingAgent(null)
  }

  // 从详情弹窗进入编辑
  const handleEditFromDetail = () => {
    if (viewingAgent) {
      setIsDetailOpen(false)
      setModalMode('edit')
      setEditingAgent(viewingAgent)
      setIsModalOpen(true)
    }
  }

  // 打开编辑弹窗
  const handleEditClick = (agent: AgentFile) => {
    setModalMode('edit')
    setEditingAgent(agent)
    setIsModalOpen(true)
  }

  // 关闭编辑弹窗
  const handleModalClose = () => {
    setIsModalOpen(false)
    setEditingAgent(undefined)
  }

  // 确认创建/编辑
  const handleModalConfirm = async (agentData: Omit<AgentFile, 'id' | 'createdAt' | 'updatedAt' | 'type'>) => {
    const now = new Date().toISOString()

    if (modalMode === 'create') {
      // 创建新智能体
      const newAgent: AgentFile = {
        ...agentData,
        id: `agent-${Date.now()}`,
        type: 'sub-agent',
        createdAt: now,
        updatedAt: now,
      }
      return await addAgentFile(newAgent)
    } else if (modalMode === 'edit' && editingAgent) {
      // 更新智能体
      return await updateAgentFile(editingAgent.id, {
        ...agentData,
        updatedAt: now,
      })
    }
    return { success: false }
  }

  // 点击删除
  const handleDeleteClick = (agentId: string) => {
    // 托管开启时删除入口关闭（入队模型下做不到「先审后删」），仍按原按钮行为给一句说明
    if (useReviewStore.getState().status.managed) {
      addToast(t('page.managedDeleteBlocked'), 'warning')
      return
    }
    setDeletingAgentId(agentId)
    setDeleteConfirmOpen(true)
  }

  // 确认删除
  const handleConfirmDelete = async () => {
    if (deletingAgentId) {
      const success = await deleteAgentFile(deletingAgentId)
      if (success) {
        addToast(t('page.deleteSuccess'), 'success')
      } else {
        addToast(t('page.deleteFailed'), 'error')
      }
    }
    setDeleteConfirmOpen(false)
    setDeletingAgentId(null)
  }

  // 取消删除
  const handleCancelDelete = () => {
    setDeleteConfirmOpen(false)
    setDeletingAgentId(null)
  }

  // 过滤智能体文件：索引开 → IPC 分页（防抖 80ms）；索引关 → 原同步 filter
  const {
    results: filteredAgents, paged, searching, total, hasMore, loadingMore, loadMore: loadMoreResults,
  } = useAssetSearch<AgentFile>({
    kind: 'agents',
    items: agentFiles,
    query: searchQuery,
    dataSource,
    listPaging: { total: listTotal, hasMore: nextCursor !== null, loadMore: loadListMore, loadingMore: isLoadingMore },
    localFilter: (agent) =>
      agent.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      agent.description?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      agent.content?.toLowerCase().includes(searchQuery.toLowerCase()),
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
                data-testid="asset-search" data-asset-page="agents"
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
        <div ref={scrollRef} data-testid="asset-scroll" data-asset-page="agents" className="flex-1 p-6 overflow-y-auto">
          {filteredAgents.length > 0 ? (
            <div className="max-w-6xl mx-auto">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3" data-testid="asset-list" data-asset-page="agents">
                {filteredAgents.map((agent) => (
                  <AgentCard
                    key={agent.id}
                    agent={agent}
                    onClick={() => handleCardClick(agent)}
                    onEdit={() => handleEditClick(agent)}
                    onDelete={() => handleDeleteClick(agent.id)}
                    onHistory={() => setHistoryTarget({ name: agent.name })}
                  />
                ))}
              </div>
              {paged ? (
                <AssetListFooter
                  kind="agents"
                  loaded={filteredAgents.length}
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
                <Bot size={32} className="text-macos-text-tertiary" />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 创建/编辑智能体弹窗（按需挂载 + 懒加载） */}
      {isModalOpen && (
        <Suspense fallback={null}>
          <AgentModal
            isOpen={isModalOpen}
            onClose={handleModalClose}
            onConfirm={handleModalConfirm}
            mode={modalMode}
            initialData={editingAgent}
            existingNames={agentFiles.map((a) => a.name)}
          />
        </Suspense>
      )}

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

      {/* 智能体详情弹窗（按需挂载 + 懒加载） */}
      {isDetailOpen && (
        <Suspense fallback={null}>
          <AgentDetailModal
            isOpen={isDetailOpen}
            onClose={handleDetailClose}
            onEdit={handleEditFromDetail}
            agent={viewingAgent}
          />
        </Suspense>
      )}

      {/* 变更历史弹窗（按需挂载 + 懒加载） */}
      {historyTarget && (
        <Suspense fallback={null}>
          <AssetHistoryModal
            isOpen={!!historyTarget}
            onClose={() => setHistoryTarget(null)}
            kind="agents"
            name={historyTarget.name}
          />
        </Suspense>
      )}
    </div>
  )
}
