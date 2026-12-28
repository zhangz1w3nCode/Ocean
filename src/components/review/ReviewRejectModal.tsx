import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('review')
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
      title={t('reject.title')}
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={submitting}>
            {t('reject.cancel')}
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
            {submitting ? t('reject.submitting') : t('reject.confirm')}
          </Button>
        </div>
      }
    >
      <p className="text-sm text-macos-text-secondary mb-3">
        {t('reject.hint')}
      </p>
      <label className="block text-sm font-medium text-macos-text mb-1.5">{t('reject.reasonLabel')}</label>
      <Textarea
        rows={4}
        value={reason}
        invalid={touched && invalid}
        placeholder={t('reject.reasonPlaceholder')}
        onChange={(e) => setReason(e.target.value)}
        autoFocus
      />
      {touched && invalid && <p className="mt-1 text-xs text-macos-error">{t('reject.reasonRequired')}</p>}
    </Modal>
  )
}