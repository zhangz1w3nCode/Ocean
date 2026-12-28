import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { Network, Settings } from 'lucide-react'
import { useAppStore, type AssetsSubPage } from '../../stores/appStore'

const subNavItems: { id: AssetsSubPage; label: string; icon: typeof Network }[] = [
  { id: 'reference-graph', label: 'nav.referenceGraph', icon: Network },
  { id: 'settings', label: 'nav.settings', icon: Settings },
]

export const AssetsSidebar: FC = () => {
  const { t } = useTranslation('assets')
  const { assetsSubPage, setAssetsSubPage } = useAppStore()

  return (
    <nav className="w-44 h-full flex flex-col pt-4 pb-4">
      {subNavItems.map((item) => {
        const isActive = assetsSubPage === item.id
        const Icon = item.icon

        return (
          <div key={item.id} className="px-2 mb-1">
            <motion.button
              onClick={() => setAssetsSubPage(item.id)}
              whileTap={{ scale: 0.98 }}
              className={`
                relative w-full flex items-center gap-3 px-3 py-2.5 rounded-lg
                text-sm font-medium transition-colors duration-200
                ${isActive
                  ? 'text-macos-text bg-[#E5E7EB] border border-gray-300'
                  : 'text-macos-text-secondary hover:text-macos-text hover:bg-[#E8EAED]'
                }
              `}
            >
              {isActive && (
                <div className="absolute left-1 top-1/2 -translate-y-1/2 w-1 h-5 bg-black rounded-full" />
              )}
              {isActive && <div className="w-1" />}
              <Icon size={20} strokeWidth={1.5} />
              <span className="flex-1 text-left">{t(item.label)}</span>
            </motion.button>
          </div>
        )
      })}
    </nav>
  )
}
