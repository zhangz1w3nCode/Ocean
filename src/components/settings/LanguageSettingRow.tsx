import { useRef, useState } from 'react'
import type { FC, KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Languages } from 'lucide-react'
import { useProjectStore } from '../../stores/projectStore'
import { useToastStore } from '../../stores/toastStore'
import { changeAppLanguage, isAppLanguage, normalizeLanguage } from '../../i18n'
import { rememberLastLanguage, saveProjectLanguage } from '../../utils/storage'
import type { AppLanguage } from '../../types'

// 存储值固定 'zh-CN' / 'en-US'；展示文案跟随界面语言：
// zh 界面显示「中文 / English」，en 界面显示「Chinese (Simplified) / English」。
const LANGUAGE_OPTIONS: { value: AppLanguage; labelKey: string }[] = [
  { value: 'zh-CN', labelKey: 'general.language.zhLabel' },
  { value: 'en-US', labelKey: 'general.language.enLabel' },
]

const SEGMENT_BASE =
  'h-7 min-w-[60px] rounded-md px-3 text-xs font-medium transition-[background-color,color,box-shadow,transform] duration-150 ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]/20 ' +
  'active:scale-[0.98]'
const SEGMENT_SELECTED = 'bg-white text-gray-900 shadow-sm'
const SEGMENT_UNSELECTED = 'text-macos-text-secondary hover:bg-white/70 hover:text-macos-text'
// 不用原生 disabled：原生禁用会把已聚焦的 radio 立即模糊到 BODY，语言切换完成后焦点也回不来。
// 用 aria-disabled + 同步 ref 防重复提交，并在必要时用 rAF 兜底恢复焦点。
const SEGMENT_BUSY = 'opacity-50 cursor-not-allowed active:scale-100'

const NAV_KEYS = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End']

/** 设置 > 通用 第一项：界面语言（方案 A，分段控件）。点选立即切换渲染层语言并写入当前项目 general.json。 */
export const LanguageSettingRow: FC = () => {
  const { t, i18n } = useTranslation('settings')
  const { addToast } = useToastStore()
  const currentProject = useProjectStore((state) => state.currentProject)
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([])
  const switchingRef = useRef(false)
  const [switching, setSwitching] = useState(false)

  const readCurrent = (): AppLanguage =>
    normalizeLanguage(i18n.resolvedLanguage ?? i18n.language)
  const current = readCurrent()

  const restoreFocusAfterSwitch = (target: AppLanguage) => {
    if (typeof document === 'undefined') return
    const focusTarget = () => {
      const active = document.activeElement
      // 只处理焦点已经掉到 BODY（或不存在）的情况，绝不从用户正在操作的其它控件抢焦点。
      if (active && active !== document.body) return
      const index = LANGUAGE_OPTIONS.findIndex((option) => option.value === target)
      if (index >= 0) buttonRefs.current[index]?.focus()
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusTarget)
    else setTimeout(focusTarget, 0)
  }

  const select = async (next: AppLanguage, options?: { restoreFocus?: boolean }) => {
    if (!isAppLanguage(next) || next === readCurrent() || switchingRef.current) return
    // ref 同步置位：同一 tick 内连续触发两次也只会提交一次。
    switchingRef.current = true
    setSwitching(true)
    try {
      await changeAppLanguage(next)
      // 项目语言是主记录；AppConfig.lastLanguage 只用于「无项目/项目无记录」的冷启动回落，
      // 因此即使项目文件写入失败也要记住本次选择，避免下次启动退回旧语言。
      await rememberLastLanguage(next)
      // 语言属于当前项目：read-merge-write 只写 general.json 的 language 键。
      const saved = await saveProjectLanguage(currentProject?.path, next)
      if (!saved) addToast(t('general.language.saveFailed'), 'error')
    } finally {
      switchingRef.current = false
      setSwitching(false)
      if (options?.restoreFocus) restoreFocusAfterSwitch(next)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!NAV_KEYS.includes(event.key)) return
    event.preventDefault()
    if (switchingRef.current) return
    const index = LANGUAGE_OPTIONS.findIndex((option) => option.value === readCurrent())
    const lastIndex = LANGUAGE_OPTIONS.length - 1
    let nextIndex = index < 0 ? 0 : index
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = nextIndex >= lastIndex ? 0 : nextIndex + 1
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = nextIndex <= 0 ? lastIndex : nextIndex - 1
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else {
      nextIndex = lastIndex
    }
    buttonRefs.current[nextIndex]?.focus()
    void select(LANGUAGE_OPTIONS[nextIndex].value, { restoreFocus: true })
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
        aria-busy={switching || undefined}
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
              aria-disabled={switching || undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => void select(option.value)}
              className={`${SEGMENT_BASE} ${selected ? SEGMENT_SELECTED : SEGMENT_UNSELECTED} ${switching ? SEGMENT_BUSY : ''}`}
            >
              {t(option.labelKey)}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default LanguageSettingRow
