import type { FC, ReactNode } from 'react'
import { Modal, Button } from '../ui'
import { SYNC_KINDS, SYNC_SKIP_LABELS, syncSkipSummary } from '../../utils/reviewSync'
import type { ReviewSyncPlan } from '../../types'

interface SyncAssetsPreviewModalProps {
  isOpen: boolean
  /** 同步计划（只读预览）；为 null 时不展示内容 */
  plan: ReviewSyncPlan | null
  /** apply 进行中：确认按钮显示「同步中...」并禁用，且不允许关闭弹窗 */
  syncing: boolean
  onCancel: () => void
  onConfirm: () => void
}

/**
 * 文件清单容器：完整渲染全部条目（不截断），条目多时在区块内滚动，
 * 既能看到全部文件又不把弹窗撑爆。
 */
const FileList: FC<{ children: ReactNode; muted?: boolean }> = ({ children, muted = false }) => (
  <ul
    className={`mt-1 max-h-48 overflow-y-auto overscroll-contain pr-1 space-y-0.5 font-mono ${
      muted ? 'text-macos-text-tertiary' : 'text-macos-text-secondary'
    }`}
  >
    {children}
  </ul>
)

/** plan 原始分类（新增/修改）与「补齐审核标记」清单可能重叠的说明 */
const RawClassificationNote: FC = () => (
  <span className="text-macos-text-tertiary">（plan 原始分类，可与「将补齐审核标记的文件」重叠）</span>
)

/**
 * 同步资产确认弹窗：把原先平铺在设置页「同步资产」卡片里的整块预览收进弹窗提示与选择。
 * 内容（计数表 / 补齐审核标记清单 / 新增与改动清单 / 二进制清单 / 过期待审计数 / 被排除清单 / 琥珀色提示）
 * 与措辞保持原样；弹窗高度随内容自适应（autoHeight），每个文件清单完整列出全部条目并各自在区块内滚动。
 */
export const SyncAssetsPreviewModal: FC<SyncAssetsPreviewModalProps> = ({
  isOpen,
  plan,
  syncing,
  onCancel,
  onConfirm,
}) => {
  // 只列有文件的类型（计数来自 core plan）
  const syncKindRows = plan
    ? SYNC_KINDS
      .filter(({ kind }) => (plan.counts[kind]?.total ?? 0) > 0)
      .map(({ kind, label }) => ({ kind, label, count: plan.counts[kind] }))
    : []

  const handleClose = () => {
    // apply 进行中不允许关闭，避免状态与提交结果错位
    if (syncing) return
    onCancel()
  }

  return (
    <Modal
      layoutKey="review-sync-preview"
      isOpen={isOpen && plan !== null}
      onClose={handleClose}
      title="确认同步资产"
      size="xl"
      autoHeight
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={syncing}>
            取消
          </Button>
          <Button variant="secondary" size="sm" onClick={onConfirm} disabled={syncing}>
            {syncing ? '同步中...' : '确认同步'}
          </Button>
        </div>
      }
    >
      {plan && (
        <div className="text-xs">
          <div className="font-medium text-macos-text mb-2">
            确认同步：共 {plan.total} 个资产文件，其中 {plan.normalizeFiles.length} 个将补齐审核标记
          </div>
          <div className="space-y-1 text-macos-text-secondary">
            {syncKindRows.map(({ kind, label, count }) => (
              <div key={kind} className="flex flex-wrap gap-x-3">
                <span className="w-12 text-macos-text">{label}</span>
                <span>总数 {count.total}</span>
                <span>新增 {count.untracked}</span>
                <span>修改 {count.modified}</span>
                <span>规范化 {count.normalize}</span>
                <span>无变化 {count.unchanged}</span>
              </div>
            ))}
          </div>

          {plan.normalizeFiles.length > 0 && (
            <section className="mt-3">
              <div className="text-macos-text-secondary mb-1">
                将补齐审核标记的文件: {plan.normalizeFiles.length} 个
              </div>
              <FileList>
                {plan.normalizeFiles.map((file) => (
                  <li key={file.path} className="break-all">
                    {file.path}（{file.fields.join('、')}）
                  </li>
                ))}
              </FileList>
            </section>
          )}

          {plan.untrackedFiles.length > 0 && (
            <section className="mt-3">
              <div className="text-macos-text-secondary mb-1">
                新增（未跟踪）文件: {plan.untrackedFiles.length} 个 <RawClassificationNote />
              </div>
              <FileList>
                {plan.untrackedFiles.map((p) => (
                  <li key={p} className="break-all">{p}</li>
                ))}
              </FileList>
            </section>
          )}

          {plan.modifiedFiles.length > 0 && (
            <section className="mt-3">
              <div className="text-macos-text-secondary mb-1">
                已跟踪的改动文件: {plan.modifiedFiles.length} 个 <RawClassificationNote />
              </div>
              <FileList>
                {plan.modifiedFiles.map((p) => (
                  <li key={p} className="break-all">{p}</li>
                ))}
              </FileList>
            </section>
          )}

          {plan.binaryFiles.length > 0 && (
            <section className="mt-3">
              <div className="text-macos-text-secondary mb-1">
                二进制 / 非 UTF-8 文件（不补审核标记，原样入库）: {plan.binaryFiles.length} 个
              </div>
              <FileList>
                {plan.binaryFiles.map((p) => (
                  <li key={p} className="break-all">{p}</li>
                ))}
              </FileList>
            </section>
          )}

          <div className="mt-3 text-macos-text-secondary">
            受影响的过期待审条目: {plan.stalePending} 条（只统计，不删除、不改写队列条目）
          </div>

          {plan.skipped.length > 0 && (
            <section className="mt-3">
              <div className="text-macos-text-secondary mb-1">
                被排除的文件（不写、不提交、不删除）: {plan.skipped.length} 个（{syncSkipSummary(plan.skippedCounts)}）
              </div>
              <FileList muted>
                {plan.skipped.map((file) => (
                  <li key={`${file.path}:${file.reason}`} className="break-all">
                    {file.path}（{SYNC_SKIP_LABELS[file.reason]}）
                  </li>
                ))}
              </FileList>
            </section>
          )}

          <div className="mt-3 text-amber-600">
            确认后将直接提交进托管分支（不再逐条审核）。
          </div>
        </div>
      )}
    </Modal>
  )
}
