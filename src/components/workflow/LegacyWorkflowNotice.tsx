import type { FC } from 'react'
import { AlertTriangle, X } from 'lucide-react'

interface LegacyWorkflowNoticeProps {
  files: string[]
  onDismiss: () => void
}

/**
 * 旧单文件工作流迁移提示（P2-24）。
 * 旧版把工作流存成 .ocean/workflows/<name>.md，新版本只认文件夹结构 ⇒ 列表里看不到。
 * 这里提示用户运行 `ocean workflow migrate-legacy`，并提供关闭按钮（记忆在 localStorage）。
 */
export const LegacyWorkflowNotice: FC<LegacyWorkflowNoticeProps> = ({ files, onDismiss }) => {
  if (files.length === 0) return null
  return (
    <div className="max-w-6xl mx-auto mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
      <AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-amber-500" />
      <div className="flex-1 text-xs text-amber-800">
        <div className="font-medium mb-0.5">
          检测到 {files.length} 个旧单文件工作流（.ocean/workflows/*.md）
        </div>
        <div className="text-amber-700">
          {files.join('、')}　不再显示在列表中。请在终端执行
          <code className="mx-1 rounded bg-amber-100 px-1">ocean workflow migrate-legacy</code>
          迁移为文件夹结构（原 md 内容保持不变）。
        </div>
      </div>
      <button
        onClick={onDismiss}
        className="flex-shrink-0 rounded p-1 text-amber-500 hover:bg-amber-100 hover:text-amber-700"
        aria-label="关闭提示"
      >
        <X size={14} />
      </button>
    </div>
  )
}