import { useRef, useState } from 'react'
import type { FC, KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Languages } from 'lucide-react'
import { useProjectStore } from '../../stores/projectStore'
import { useToastStore } from '../../stores/toastStore'
import { changeAppLanguage, isAppLanguage, normalizeLanguage } from '../../i18n'
import type { AppLanguage } from '../../types'

// 选项文案固定 endonym：zh / en 界面下都显示「中文 / English」；持久化只存 'zh-CN' / 'en-US'。
const LANGUAGE_OPTIONS: { value: AppLanguage; label: string }[] = [
  { value: 'zh-CN', label: '中文' },
  { value: 'en-US', label: 'English' },
]

const SEGMENT_BASE =
  'h-7 min-w-[60px] rounded-md px-3 text-xs font-medium transition-[background-color,color,box-shadow,transform] duration-150 ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]/20 ' +
  'active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100'
const SEGMENT_SELECTED = 'bg-white text-gray-900 shadow-sm'
const SEGMENT_UNSELECTED = 'text-macos-text-secondary hover:bg-white/70 hover:text-macos-text'

const NAV_KEYS = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End']

/** 设置 > 通用 第一项：界面语言（方案 A，分段控件）。点选立即切换渲染层语言并持久化到 AppConfig。 */
export const LanguageSettingRow: FC = () => {
  const { t, i18n } = useTranslation('settings')
  const { addToast } = useToastStore()
  const updateAppConfig = useProjectStore((state) => state.updateAppConfig)
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [switching, setSwitching] = useState(false)

  const current = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language)

  const select = async (next: AppLanguage) => {
    if (!isAppLanguage(next) || next === current || switching) return
    setSwitching(true)
    try {
      await changeAppLanguage(next)
      const saved = await updateAppConfig({ language: next })
      if (!saved) addToast(t('general.language.saveFailed'), 'error')
    } finally {
      setSwitching(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!NAV_KEYS.includes(event.key)) return
    event.preventDefault()
    const index = LANGUAGE_OPTIONS.findIndex((option) => option.value === current)
    const lastIndex = LANGUAGE_OPTIONS.length - 1
    let nextIndex = index
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = index >= lastIndex ? 0 : index + 1
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = index <= 0 ? lastIndex : index - 1
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else {
      nextIndex = lastIndex
    }
    buttonRefs.current[nextIndex]?.focus()
    void select(LANGUAGE_OPTIONS[nextIndex].value)
  }

  return (
    <div className="p-4 rounded-lg border border-gray-100 flex items-center justify-between gap-4">
      <div className="flex items-center gap-2">
        <Languages size={14} strokeWidth={1.5} className="text-macos-text-secondary" />
        <span className="text-sm font-medium text-macos-text">{t('general.language.title')}</span>
      </div>

      <div
        role="radiogroup"
        aria-label={t('general.language.ariaLabel')}
        className="inline-flex h-8 items-center rounded-lg border border-gray-200 bg-[#F5F5F7] p-0.5"
        onKeyDown={handleKeyDown}
      >
        {LANGUAGE_OPTIONS.map((option, index) => {
          const selected = option.value === current
          return (
            <button
              key={option.value}
              ref={(node) => { buttonRefs.current[index] = node }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={switching}
              onClick={() => void select(option.value)}
              className={`${SEGMENT_BASE} ${selected ? SEGMENT_SELECTED : SEGMENT_UNSELECTED}`}
            >
              {option.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default LanguageSettingRow
