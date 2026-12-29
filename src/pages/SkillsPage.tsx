import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Search, Wand2 } from 'lucide-react'
import { Button, ConfirmModal } from '../components/ui'
import { SkillCard, SkillModal, SkillDetailModal } from '../components/skill'
import { useSkillStore } from '../stores/skillStore'
import { useState, useEffect, useRef } from 'react'
import type { SkillFile } from '../types'
import type { SkillDraftInput } from '../utils/skillDraft'
import { useToastStore } from '../stores/toastStore'
import { AssetHistoryModal } from '../components/review/AssetHistoryModal'
import { useReviewStore } from '../stores/reviewStore'
import { useRequestedAssetDetail } from '../hooks/useRequestedAssetDetail'
import { useAssetSearch } from '../hooks/useAssetSearch'
import { useInfiniteScroll } from '../hooks/useInfiniteScroll'
import { AssetListFooter } from '../components/asset/AssetListFooter'

export const SkillsPage: FC = () => {
  const { t } = useTranslation('skills')
  const {
    skillFiles, isLoaded, dataSource, total: listTotal, nextCursor, isLoadingMore,
    saveSkillDraft, deleteSkillFile, loadSkillFiles, loadMore: loadListMore,
  } = useSkillStore()
  const { addToast } = useToastStore()
  // 变更历史弹窗（卡片 hover 的「历史版本」按钮打开）
  const [historyTarget, setHistoryTarget] = useState<{ name: string } | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)

  // 详情弹窗状态
  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const [viewingSkill, setViewingSkill] = useState<SkillFile | null>(null)

  // 编辑弹窗状态
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create')
  const [editingSkill, setEditingSkill] = useState<SkillFile | undefined>()

  // 删除确认弹窗状态
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deletingSkillId, setDeletingSkillId] = useState<string | null>(null)

  // 首次加载时从本地读取技能数据
  useEffect(() => {
    loadSkillFiles()
  }, [loadSkillFiles])

  // 打开创建弹窗
  const handleCreateClick = () => {
    setModalMode('create')
    setEditingSkill(undefined)
    setIsModalOpen(true)
  }

  // 点击卡片 - 查看详情
  const handleCardClick = (skill: SkillFile) => {
    setViewingSkill(skill)
    setIsDetailOpen(true)
  }

  useRequestedAssetDetail('skills', isLoaded, skillFiles, handleCardClick, undefined, { hasMore: nextCursor !== null, loadMore: loadListMore })

  // 关闭详情弹窗
  const handleDetailClose = () => {
    setIsDetailOpen(false)
    setViewingSkill(null)
  }

  // 从详情弹窗进入编辑
  const handleEditFromDetail = () => {
    if (viewingSkill) {
      setIsDetailOpen(false)
      setModalMode('edit')
      setEditingSkill(viewingSkill)
      setIsModalOpen(true)
    }
  }

  // 打开编辑弹窗
  const handleEditClick = (skill: SkillFile) => {
    setModalMode('edit')
    setEditingSkill(skill)
    setIsModalOpen(true)
  }

  // 关闭编辑弹窗
  const handleModalClose = () => {
    setIsModalOpen(false)
    setEditingSkill(undefined)
  }

  // 确认创建/编辑：草稿（技能内容 + 全部资源文件）一次提交
  const handleModalConfirm = async (draft: Omit<SkillDraftInput, 'source'>) => {
    return await saveSkillDraft({
      ...draft,
      source: modalMode === 'create' ? 'create' : 'update',
    })
  }

  // 点击删除
  const handleDeleteClick = (skillId: string) => {
    // 托管开启时删除入口关闭（入队模型下做不到「先审后删」），仍按原按钮行为给一句说明
    if (useReviewStore.getState().status.managed) {
      addToast(t('page.managedDeleteBlocked'), 'warning')
      return
    }
    setDeletingSkillId(skillId)
    setDeleteConfirmOpen(true)
  }

  // 确认删除
  const handleConfirmDelete = async () => {
    if (deletingSkillId) {
      const success = await deleteSkillFile(deletingSkillId)
      if (success) {
        addToast(t('page.deleteSuccess'), 'success')
      } else {
        addToast(t('page.deleteFailed'), 'error')
      }
    }
    setDeleteConfirmOpen(false)
    setDeletingSkillId(null)
  }

  // 取消删除
  const handleCancelDelete = () => {
    setDeleteConfirmOpen(false)
    setDeletingSkillId(null)
  }

  // 过滤技能文件：索引开 → IPC 分页（防抖 80ms）；索引关 → 原同步 filter
  const {
    results: filteredSkills, paged, searching, total, hasMore, loadingMore, loadMore: loadMoreResults,
  } = useAssetSearch<SkillFile>({
    kind: 'skills',
    items: skillFiles,
    query: searchQuery,
    dataSource,
    listPaging: { total: listTotal, hasMore: nextCursor !== null, loadMore: loadListMore, loadingMore: isLoadingMore },
    localFilter: (skill) =>
      skill.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      skill.description?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      skill.content?.toLowerCase().includes(searchQuery.toLowerCase()),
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
                data-testid="asset-search" data-asset-page="skills"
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
        <div ref={scrollRef} data-testid="asset-scroll" data-asset-page="skills" className="flex-1 p-6 overflow-y-auto">
          {filteredSkills.length > 0 ? (
            <div className="max-w-6xl mx-auto">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3" data-testid="asset-list" data-asset-page="skills">
                {filteredSkills.map((skill) => (
                  <SkillCard
                    key={skill.id}
                    skill={skill}
                    onClick={() => handleCardClick(skill)}
                    onEdit={() => handleEditClick(skill)}
                    onDelete={() => handleDeleteClick(skill.id)}
                    onHistory={() => setHistoryTarget({ name: skill.name })}
                  />
                ))}
              </div>
              {paged ? (
                <AssetListFooter
                  kind="skills"
                  loaded={filteredSkills.length}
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
                <Wand2 size={32} className="text-macos-text-tertiary" />
              </div>
              <p className="mt-4 text-sm text-macos-text-secondary">{t('page.emptyTitle')}</p>
              <p className="mt-1 text-xs text-macos-text-tertiary">{t('page.emptyHint')}</p>
            </div>
          )}
        </div>
      </div>

      {/* 创建/编辑技能弹窗 */}
      <SkillModal
        isOpen={isModalOpen}
        onClose={handleModalClose}
        onConfirm={handleModalConfirm}
        mode={modalMode}
        initialData={editingSkill}
        existingNames={skillFiles.map((s) => s.name)}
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

      {/* 技能详情弹窗 */}
      <SkillDetailModal
        isOpen={isDetailOpen}
        onClose={handleDetailClose}
        onEdit={handleEditFromDetail}
        skill={viewingSkill}
      />

      {/* 变更历史弹窗 */}
      <AssetHistoryModal
        isOpen={!!historyTarget}
        onClose={() => setHistoryTarget(null)}
        kind="skills"
        name={historyTarget?.name || ''}
      />
    </div>
  )
}
