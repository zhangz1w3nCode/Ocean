import { useState, useEffect, useCallback, useRef } from 'react'
import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '../../i18n'
import { Settings, CheckCircle2, AlertCircle, Loader2, Terminal, RefreshCw, FileText, Globe, Copy } from 'lucide-react'
import { Button } from '../ui/Button'
import { Switch } from '../ui/Switch'
import { LanguageSettingRow } from './LanguageSettingRow'
import { useToastStore } from '../../stores/toastStore'
import { useProjectStore } from '../../stores/projectStore'
import { getOceanCliSkillContent, SKILL_NAME } from '../../utils/oceanCliSkillContent'
import { canInstallCli, getCliCheckToast, getCliInstallToast, getCliPathHint, getCliStatusText, isCliUsable, type CliCheckResult, type CliTranslate } from '../../utils/cliStatus'

export const GeneralSettings: FC = () => {
  const { t } = useTranslation('settings')
  // 数据加载函数不能依赖 t：语言切换会改变 t 身份，若写进 useCallback 依赖会导致
  // GeneralSettings 每次换语言都重新执行 CLI shell 探测和 skill 文件读取。
  // 这里用 ref 持有最新 t，仅用于用户可见的 toast 文案。
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])
  // cliStatus 的文案函数是纯函数，显式注入绑定 settings 命名空间的 t
  const translateCli: CliTranslate = (key, options) => t(key, options ?? {})
  const { addToast } = useToastStore()
  const { currentProject } = useProjectStore()
  // 网页端子进程内没有桌面主进程可托管，浏览器里不显示该开关
  const isWebMode = !!(window as unknown as { __OCEAN_WEB__?: boolean }).__OCEAN_WEB__
  const [webEnabled, setWebEnabled] = useState(false)
  const [webRunning, setWebRunning] = useState(false)
  const [webBusy, setWebBusy] = useState(false)

  const refreshWebStatus = useCallback(async () => {
    const st = await window.electronAPI?.webServerStatus?.()
    setWebRunning(!!st?.running)
  }, [])

  useEffect(() => {
    if (isWebMode) return
    void refreshWebStatus()
    void window.electronAPI?.loadGeneralSettings?.().then((r) => {
      if (r?.success) setWebEnabled(!!r.settings?.webServerEnabled)
    })
  }, [isWebMode, refreshWebStatus])

  const toggleWebServer = useCallback(async (on: boolean) => {
    if (webBusy) return
    setWebBusy(true)
    try {
      if (on) {
        const r = await window.electronAPI?.webServerStart?.(currentProject?.path || '')
        if (!r?.success) {
          addToast(r?.error || t('general.web.startFailed'), 'error')
          return
        }
      } else {
        await window.electronAPI?.webServerStop?.()
      }
      // 持久化到项目级 <项目>/.ocean/setting/general.json（保存 handler 自动创建目录与文件）
      const cur = await window.electronAPI?.loadGeneralSettings?.()
      const settings = { ...(cur?.settings ?? {}), webServerEnabled: on }
      const saved = await window.electronAPI?.saveGeneralSettings?.(settings)
      if (!saved?.success) {
        addToast(t('general.web.saveFailed', { error: saved?.error || '' }), 'error')
        return
      }
      setWebEnabled(on)
      await refreshWebStatus()
      addToast(on ? t('general.web.started') : t('general.web.stoppedToast'), 'success')
    } finally {
      setWebBusy(false)
    }
  }, [webBusy, currentProject, refreshWebStatus, addToast, t])

  const webUrl = 'http://127.0.0.1:8787'
  const [cliStatus, setCliStatus] = useState<CliCheckResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [skillInstalled, setSkillInstalled] = useState<boolean | null>(null)
  const [checkingSkill, setCheckingSkill] = useState(false)
  const [installingSkill, setInstallingSkill] = useState(false)
  const cliUsable = isCliUsable(cliStatus)
  const cliNeedsUpdate = cliUsable && !!cliStatus?.cliVersion && !!cliStatus?.appVersion &&
    cliStatus?.cliVersion !== cliStatus?.appVersion

  const checkCli = useCallback(async (showToast = false) => {
    setChecking(true)
    try {
      const result = await window.electronAPI?.checkCliInstalled()
      setCliStatus(result ?? null)
      if (showToast) {
        const toast = getCliCheckToast(result, (key, options) => tRef.current(key, options ?? {}))
        addToast(toast.text, toast.type)
      }
      return result ?? null
    } catch {
      setCliStatus(null)
      if (showToast) addToast(tRef.current('common.checkFailed'), 'error')
      return null
    } finally {
      setChecking(false)
    }
  }, [addToast])

  const installCli = useCallback(async () => {
    setInstalling(true)
    try {
      const result = await window.electronAPI?.installCli()
      if (result?.success) {
        const status = await checkCli()
        const target = status?.commandPath || result?.path || t('general.cli.targetFallback')
        const toast = getCliInstallToast(status, target, translateCli)
        addToast(toast.text, toast.type)
      } else {
        addToast(t('common.installFailed', { error: result?.error || t('common.unknownError') }), 'error')
      }
    } catch (e: any) {
      addToast(t('common.installFailed', { error: e.message || String(e) }), 'error')
    } finally {
      setInstalling(false)
    }
  }, [checkCli, addToast, t])

  const checkSkill = useCallback(async (showToast = false) => {
    setCheckingSkill(true)
    try {
      const result = await window.electronAPI?.loadSkillFile(SKILL_NAME)
      const installed = !!result?.content
      setSkillInstalled(installed)
      if (showToast) {
        addToast(
          installed ? tRef.current('general.skill.installedToast') : tRef.current('general.skill.notInstalledToast'),
          installed ? 'success' : 'info',
        )
      }
    } catch {
      setSkillInstalled(null)
      if (showToast) addToast(tRef.current('common.checkFailed'), 'error')
    } finally {
      setCheckingSkill(false)
    }
  }, [addToast])

  const installSkill = useCallback(async () => {
    setInstallingSkill(true)
    try {
      // 内置 Skill 内容按当前项目语言写入：en 安装英文版，zh 保持原文。
      const result = await window.electronAPI?.saveSkillFile(SKILL_NAME, getOceanCliSkillContent(i18n.resolvedLanguage ?? i18n.language))
      if (result?.success) {
        addToast(t('general.skill.installSuccess'), 'success')
        await checkSkill()
      } else {
        addToast(t('common.installFailed', { error: result?.error || t('common.unknownError') }), 'error')
      }
    } catch (e: any) {
      addToast(t('common.installFailed', { error: e.message || String(e) }), 'error')
    } finally {
      setInstallingSkill(false)
    }
  }, [checkSkill, addToast, t])

  useEffect(() => {
    checkCli()
  }, [checkCli])

  useEffect(() => {
    checkSkill()
  }, [checkSkill])

  return (
    <div className="flex-1 p-6 overflow-y-auto">
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center gap-2 mb-6">
          <Settings size={20} className="text-macos-text-secondary" strokeWidth={1.5} />
          <h2 className="text-base font-medium text-macos-text">{t('general.title')}</h2>
        </div>

        <div className="flex flex-col gap-4">
          {/* 界面语言（方案 A：分段控件） */}
          <LanguageSettingRow />

          {/* ocean-cli 安装 */}
          <div className="p-4 rounded-lg border border-gray-100">
            <div className="flex items-center gap-2 mb-1">
              <Terminal size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
              <div className="text-sm font-medium text-macos-text">{t('general.cli.title')}</div>
            </div>
            <div className="text-xs text-macos-text-tertiary mb-3">
              {t('general.cli.description')}
            </div>

            {/* 状态显示 */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {checking ? (
                <>
                  <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">{t('common.checking')}</span>
                </>
              ) : cliUsable ? (
                <>
                  <CheckCircle2 size={14} className="text-green-500" />
                  <span className="text-macos-text">{t('general.cli.status.ok')}</span>
                  {cliStatus?.version && (
                    <span className="px-2 py-0.5 bg-green-50 rounded font-mono text-green-600 text-xs">
                      v{cliStatus?.version}
                    </span>
                  )}
                  {cliNeedsUpdate && (
                    <span className="px-2 py-0.5 bg-amber-50 rounded text-amber-600 text-xs">
                      {t('general.cli.needsUpdate', { version: cliStatus?.appVersion ?? '' })}
                    </span>
                  )}
                  {cliStatus?.commandPath && (
                    <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary">
                      {cliStatus?.commandPath}
                    </span>
                  )}
                  {cliStatus?.shellState === 'unknown' && (
                    <span className="px-2 py-0.5 bg-gray-50 rounded text-macos-text-tertiary">
                      {t('general.cli.shellUnknown')}
                    </span>
                  )}
                  {getCliPathHint(cliStatus, translateCli) && (
                    <span className="text-macos-text-tertiary">{getCliPathHint(cliStatus, translateCli)}</span>
                  )}
                </>
              ) : cliStatus?.installed && cliStatus?.workingState === 'unknown' ? (
                <>
                  <AlertCircle size={14} className="text-macos-text-tertiary" />
                  <span className="text-macos-text-secondary">{getCliStatusText(cliStatus, translateCli)}</span>
                  {cliStatus?.commandPath && (
                    <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary">
                      {cliStatus?.commandPath}
                    </span>
                  )}
                </>
              ) : cliStatus?.installed ? (
                <>
                  <AlertCircle size={14} className="text-amber-500" />
                  <span className="text-macos-text-secondary">
                    {getCliStatusText(cliStatus, translateCli)}
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle size={14} className="text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">{t('general.cli.status.missing')}</span>
                </>
              )}
            </div>

            {/* 操作按钮 */}
            <div className="mt-3 flex items-center gap-2">
              {canInstallCli(cliStatus) && !installing && (
                <Button variant="outline" size="sm" onClick={installCli}
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400">
                  {cliStatus?.installed ? t('general.cli.reinstall') : t('general.cli.install')}
                </Button>
              )}
              {installing && (
                <Button variant="outline" size="sm" disabled
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700">
                  <Loader2 size={14} className="animate-spin mr-1" />
                  {t('common.installing')}
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => checkCli(true)}
                disabled={checking || installing}
                className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg px-3 py-1.5 text-sm"
              >
                <RefreshCw size={14} className={`flex-shrink-0 ${checking ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          {/* ocean-cli skill */}
          <div className="p-4 rounded-lg border border-gray-100">
            <div className="flex items-center gap-2 mb-1">
              <FileText size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
              <div className="text-sm font-medium text-macos-text">{t('general.skill.title')}</div>
            </div>
            <div className="text-xs text-macos-text-tertiary mb-3">
              {t('general.skill.description')}
            </div>

            {/* 状态显示 */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {checkingSkill ? (
                <>
                  <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">{t('common.checking')}</span>
                </>
              ) : skillInstalled ? (
                <>
                  <CheckCircle2 size={14} className="text-green-500" />
                  <span className="text-macos-text">{t('general.skill.installed')}</span>
                  <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary">
                    .ocean/skills/{SKILL_NAME}/SKILL.md
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle size={14} className="text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">{t('general.skill.notInstalled')}</span>
                </>
              )}
            </div>

            {/* 操作按钮 */}
            <div className="mt-3 flex items-center gap-2">
              {!installingSkill && (
                <Button variant="outline" size="sm" onClick={installSkill}
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400">
                  {skillInstalled ? t('general.skill.reinstall') : t('general.skill.install')}
                </Button>
              )}
              {installingSkill && (
                <Button variant="outline" size="sm" disabled
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700">
                  <Loader2 size={14} className="animate-spin mr-1" />
                  {t('common.installing')}
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => checkSkill(true)}
                disabled={checkingSkill || installingSkill}
                className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg px-3 py-1.5 text-sm"
              >
                <RefreshCw size={14} className={`flex-shrink-0 ${checkingSkill ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          {/* 网页端访问 */}
          {!isWebMode && (
            <div className="p-4 rounded-lg border border-gray-100">
              <div className="flex items-center gap-2 mb-1">
                <Globe size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
                <div className="text-sm font-medium text-macos-text">{t('general.web.title')}</div>
                <div className="ml-auto">
                  <Switch checked={webEnabled} onChange={(v) => void toggleWebServer(v)} disabled={webBusy} size="sm" />
                </div>
              </div>
              <div className="text-xs text-macos-text-tertiary mb-3">
                {t('general.web.description')}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {webBusy ? (
                  <>
                    <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                    <span className="text-macos-text-tertiary">{t('general.web.busy')}</span>
                  </>
                ) : webRunning ? (
                  <>
                    <CheckCircle2 size={14} className="text-green-500" />
                    <span className="text-macos-text">{t('general.web.running')}</span>
                    <button
                      className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-secondary hover:bg-gray-100 flex items-center gap-1"
                      onClick={() => {
                        void navigator.clipboard?.writeText(webUrl)
                        addToast(t('general.web.copied'), 'success')
                      }}
                    >
                      {webUrl}
                      <Copy size={11} />
                    </button>
                  </>
                ) : (
                  <>
                    <AlertCircle size={14} className="text-macos-text-tertiary" />
                    <span className="text-macos-text-tertiary">{t('general.web.stopped')}</span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
