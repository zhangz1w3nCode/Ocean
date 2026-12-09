import type { FC } from 'react'
import { useEffect, useState } from 'react'
import { Modal, Button, Textarea } from '../ui'
import { isValidRejectReason } from '../../utils/reviewFilters'

interface ReviewRejectModalProps {
  isOpen: boolean
  onClose: () => void
  /** 拒绝原因必填（纯空白不接受） */
  onConfirm: (reason: string) => Promise<void> | void
}

/** 拒绝原因弹窗：与原知识审核的 ConfirmModal 风格一致，但强制填写文本 */
export const ReviewRejectModal: FC<ReviewRejectModalProps> = ({ isOpen, onClose, onConfirm }) => {
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (isOpen) {
      setReason('')
      setTouched(false)
      setSubmitting(false)
    }
  }, [isOpen])

  const invalid = !isValidRejectReason(reason)

  return (
    <Modal
      layoutKey="review-reject"
      isOpen={isOpen}
      onClose={onClose}
      title="拒绝该审核"
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={submitting}
            onClick={async () => {
              setTouched(true)
              if (invalid) return
              setSubmitting(true)
              try {
                await onConfirm(reason.trim())
              } finally {
                setSubmitting(false)
              }
            }}
            className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
          >
            {submitting ? '提交中…' : '确认拒绝'}
          </Button>
        </div>
      }
    >
      <p className="text-sm text-macos-text-secondary mb-3">
        拒绝只影响审核队列（快照保留供追溯），不会改动线上内容，也不会产生 git 提交。
      </p>
      <label className="block text-sm font-medium text-macos-text mb-1.5">拒绝原因</label>
      <Textarea
        rows={4}
        value={reason}
        invalid={touched && invalid}
        placeholder="说明为什么拒绝这次变更（必填）"
        onChange={(e) => setReason(e.target.value)}
        autoFocus
      />
      {touched && invalid && <p className="mt-1 text-xs text-macos-error">拒绝原因不能为空</p>}
    </Modal>
  )
}