import type { FC, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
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
const RawClassificationNote: FC = () => {
  const { t } = useTranslation('review')
  return <span className="text-macos-text-tertiary">{t('syncPreview.rawNote')}</span>
}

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
  const { t } = useTranslation('review')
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
      title={t('syncPreview.title')}
      size="xl"
      autoHeight
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={syncing}>
            {t('syncPreview.cancel')}
          </Button>
          <Button variant="secondary" size="sm" onClick={onConfirm} disabled={syncing}>
            {syncing ? t('syncPreview.syncing') : t('syncPreview.confirm')}
          </Button>
        </div>
      }
    >
      {plan && (
        <div className="text-xs">
          <div className="font-medium text-macos-text mb-2">
            {t('syncPreview.summary', { total: plan.total, normalize: plan.normalizeFiles.length })}
          </div>
          <div className="space-y-1 text-macos-text-secondary">
            {syncKindRows.map(({ kind, label, count }) => (
              <div key={kind} className="flex flex-wrap gap-x-3">
                <span className="w-12 text-macos-text">{t(label)}</span>
                <span>{t('syncPreview.counts.total', { count: count.total })}</span>
                <span>{t('syncPreview.counts.untracked', { count: count.untracked })}</span>
                <span>{t('syncPreview.counts.modified', { count: count.modified })}</span>
                <span>{t('syncPreview.counts.normalize', { count: count.normalize })}</span>
                <span>{t('syncPreview.counts.unchanged', { count: count.unchanged })}</span>
              </div>
            ))}
          </div>

          {plan.normalizeFiles.length > 0 && (
            <section className="mt-3">
              <div className="text-macos-text-secondary mb-1">
                {t('syncPreview.normalizeFiles', { count: plan.normalizeFiles.length })}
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
                {t('syncPreview.untrackedFiles', { count: plan.untrackedFiles.length })} <RawClassificationNote />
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
                {t('syncPreview.modifiedFiles', { count: plan.modifiedFiles.length })} <RawClassificationNote />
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
                {t('syncPreview.binaryFiles', { count: plan.binaryFiles.length })}
              </div>
              <FileList>
                {plan.binaryFiles.map((p) => (
                  <li key={p} className="break-all">{p}</li>
                ))}
              </FileList>
            </section>
          )}

          <div className="mt-3 text-macos-text-secondary">
            {t('syncPreview.stalePending', { count: plan.stalePending })}
          </div>

          {plan.skipped.length > 0 && (
            <section className="mt-3">
              <div className="text-macos-text-secondary mb-1">
                {t('syncPreview.skipped', { count: plan.skipped.length, summary: syncSkipSummary(plan.skippedCounts) })}
              </div>
              <FileList muted>
                {plan.skipped.map((file) => (
                  <li key={`${file.path}:${file.reason}`} className="break-all">
                    {t('syncPreview.fileReason', { path: file.path, reason: t(SYNC_SKIP_LABELS[file.reason]) })}
                  </li>
                ))}
              </FileList>
            </section>
          )}

          <div className="mt-3 text-amber-600">
            {t('syncPreview.finalHint')}
          </div>
        </div>
      )}
    </Modal>
  )
}
