import type { FC } from 'react'
import { Settings } from 'lucide-react'

/**
 * 资产设置占位页（预留）。
 * 空态样式与知识图谱空态一致：居中图标 + 标题 + 一行说明。
 */
export const AssetsSettingsPage: FC = () => (
  <div className="h-full flex items-center justify-center">
    <div className="text-center">
      <Settings size={48} className="text-gray-300 mx-auto mb-4" />
      <p className="text-gray-500">资产设置</p>
      <p className="text-sm text-gray-400 mt-1">该页面预留</p>
    </div>
  </div>
)
