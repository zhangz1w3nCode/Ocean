import type { FC } from 'react'
import { useTranslation } from 'react-i18next'

export const OtherSettings: FC = () => {
  const { t } = useTranslation('settings')
  return (
    <div className="h-full flex flex-col">
      {/* 页面头部 */}
      <div className="h-16 px-6 flex items-center border-b border-gray-200">
        <h1 className="text-xl font-semibold text-gray-900">{t('other.title')}</h1>
      </div>

      {/* 内容区域 */}
      <div className="flex-1 p-6 overflow-y-auto">
        <div className="flex flex-col items-center justify-center h-full text-gray-500">
          <p className="text-base mb-2">{t('other.wip')}</p>
          <p className="text-sm text-gray-400">{t('other.hint')}</p>
        </div>
      </div>
    </div>
  )
}