import { useState, useEffect, useCallback } from 'react'
import type { FC } from 'react'
import { Settings, CheckCircle2, AlertCircle, Loader2, Terminal, RefreshCw, FileText, Globe, Copy } from 'lucide-react'
import { Button } from '../ui/Button'
import { Switch } from '../ui/Switch'
import { useToastStore } from '../../stores/toastStore'
import { useProjectStore } from '../../stores/projectStore'
import { SKILL_CONTENT, SKILL_NAME } from '../../utils/oceanCliSkillContent'
import { canInstallCli, getCliPathHint, getCliStatusText, isCliUsable, type CliCheckResult } from '../../utils/cliStatus'

export const GeneralSettings: FC = () => {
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
          addToast(r?.error || '网页端启动失败', 'error')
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
        addToast('设置保存失败：' + (saved?.error || ''), 'error')
        return
      }
      setWebEnabled(on)
      await refreshWebStatus()
      addToast(on ? '网页端已启动' : '网页端已停止', 'success')
    } finally {
      setWebBusy(false)
    }
  }, [webBusy, currentProject, refreshWebStatus, addToast])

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
        if (isCliUsable(result)) {
          addToast('CLI 已安装且可用', 'success')
        } else if (result?.installed && !result?.working) {
          addToast('CLI 已安装但无法正常运行', 'warning')
        } else if (result?.installed) {
          addToast(getCliStatusText(result), 'warning')
        } else {
          addToast('CLI 未安装', 'info')
        }
      }
      return result ?? null
    } catch {
      setCliStatus(null)
      if (showToast) addToast('检测失败', 'error')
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
        if (isCliUsable(status)) {
          const hint = getCliPathHint(status)
          addToast(hint ? `CLI 安装成功。${hint}` : 'CLI 安装成功，已可用', 'success')
        } else if (status?.installed && !status.working) {
          addToast('CLI 已安装，但无法正常运行', 'warning')
        } else {
          const target = status?.commandPath || result?.path || '目标目录'
          addToast(`CLI 已安装到 ${target}，但暂时无法确认可用性`, 'warning')
        }
      } else {
        addToast(`安装失败: ${result?.error || '未知错误'}`, 'error')
      }
    } catch (e: any) {
      addToast(`安装失败: ${e.message || String(e)}`, 'error')
    } finally {
      setInstalling(false)
    }
  }, [checkCli, addToast])

  const checkSkill = useCallback(async (showToast = false) => {
    setCheckingSkill(true)
    try {
      const result = await window.electronAPI?.loadSkillFile(SKILL_NAME)
      const installed = !!result?.content
      setSkillInstalled(installed)
      if (showToast) {
        addToast(installed ? 'Skill 已安装' : 'Skill 未安装', installed ? 'success' : 'info')
      }
    } catch {
      setSkillInstalled(null)
      if (showToast) addToast('检测失败', 'error')
    } finally {
      setCheckingSkill(false)
    }
  }, [addToast])

  const installSkill = useCallback(async () => {
    setInstallingSkill(true)
    try {
      const result = await window.electronAPI?.saveSkillFile(SKILL_NAME, SKILL_CONTENT)
      if (result?.success) {
        addToast('Skill 安装成功', 'success')
        await checkSkill()
      } else {
        addToast(`安装失败: ${result?.error || '未知错误'}`, 'error')
      }
    } catch (e: any) {
      addToast(`安装失败: ${e.message || String(e)}`, 'error')
    } finally {
      setInstallingSkill(false)
    }
  }, [checkSkill, addToast])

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
          <h2 className="text-base font-medium text-macos-text">通用</h2>
        </div>

        <div className="flex flex-col gap-4">
          {/* ocean-cli 安装 */}
          <div className="p-4 rounded-lg border border-gray-100">
            <div className="flex items-center gap-2 mb-1">
              <Terminal size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
              <div className="text-sm font-medium text-macos-text">ocean-cli 安装</div>
            </div>
            <div className="text-xs text-macos-text-tertiary mb-3">
              安装 CLI 命令后，Agent 可通过 ocean 命令完成资产管理、工作流编排、实例化执行等完整自循环
            </div>

            {/* 状态显示 */}
            <div className="flex items-center gap-2 text-xs">
              {checking ? (
                <>
                  <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">检测中...</span>
                </>
              ) : cliUsable ? (
                <>
                  <CheckCircle2 size={14} className="text-green-500" />
                  <span className="text-macos-text">已安装且可用</span>
                  {cliStatus?.version && (
                    <span className="px-2 py-0.5 bg-green-50 rounded font-mono text-green-600 text-xs">
                      v{cliStatus?.version}
                    </span>
                  )}
                  {cliNeedsUpdate && (
                    <span className="px-2 py-0.5 bg-amber-50 rounded text-amber-600 text-xs">
                      需要更新（app v{cliStatus?.appVersion}）
                    </span>
                  )}
                  {cliStatus?.commandPath && (
                    <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary">
                      {cliStatus?.commandPath}
                    </span>
                  )}
                  {cliStatus?.shellState === 'unknown' && (
                    <span className="px-2 py-0.5 bg-gray-50 rounded text-macos-text-tertiary">
                      shell 可见性未知（不影响可用）
                    </span>
                  )}
                  {getCliPathHint(cliStatus) && (
                    <span className="text-macos-text-tertiary">{getCliPathHint(cliStatus)}</span>
                  )}
                </>
              ) : cliStatus?.installed && cliStatus?.workingState === 'unknown' ? (
                <>
                  <AlertCircle size={14} className="text-macos-text-tertiary" />
                  <span className="text-macos-text-secondary">{getCliStatusText(cliStatus)}</span>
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
                    {getCliStatusText(cliStatus)}
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle size={14} className="text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">未安装</span>
                </>
              )}
            </div>

            {/* 操作按钮 */}
            <div className="mt-3 flex items-center gap-2">
              {canInstallCli(cliStatus) && !installing && (
                <Button variant="outline" size="sm" onClick={installCli}
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400">
                  {cliStatus?.installed ? '重新安装 CLI' : '安装 CLI'}
                </Button>
              )}
              {installing && (
                <Button variant="outline" size="sm" disabled
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700">
                  <Loader2 size={14} className="animate-spin mr-1" />
                  安装中...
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
              <div className="text-sm font-medium text-macos-text">ocean-cli skill</div>
            </div>
            <div className="text-xs text-macos-text-tertiary mb-3">
              在当前项目中安装 ocean-cli 使用指南 skill，Agent 可据此通过 ocean 命令完成完整自循环
            </div>

            {/* 状态显示 */}
            <div className="flex items-center gap-2 text-xs">
              {checkingSkill ? (
                <>
                  <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">检测中...</span>
                </>
              ) : skillInstalled ? (
                <>
                  <CheckCircle2 size={14} className="text-green-500" />
                  <span className="text-macos-text">已安装</span>
                  <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary">
                    .ocean/skills/{SKILL_NAME}/SKILL.md
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle size={14} className="text-macos-text-tertiary" />
                  <span className="text-macos-text-tertiary">未安装</span>
                </>
              )}
            </div>

            {/* 操作按钮 */}
            <div className="mt-3 flex items-center gap-2">
              {!installingSkill && (
                <Button variant="outline" size="sm" onClick={installSkill}
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400">
                  {skillInstalled ? '重新安装 Skill' : '安装 Skill'}
                </Button>
              )}
              {installingSkill && (
                <Button variant="outline" size="sm" disabled
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700">
                  <Loader2 size={14} className="animate-spin mr-1" />
                  安装中...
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
                <div className="text-sm font-medium text-macos-text">网页端访问</div>
                <div className="ml-auto">
                  <Switch checked={webEnabled} onChange={(v) => void toggleWebServer(v)} disabled={webBusy} size="sm" />
                </div>
              </div>
              <div className="text-xs text-macos-text-tertiary mb-3">
                在本机浏览器中使用 Ocean，与桌面端共享项目数据；开启后桌面端启动时将自动拉起
              </div>
              <div className="flex items-center gap-2 text-xs">
                {webBusy ? (
                  <>
                    <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                    <span className="text-macos-text-tertiary">处理中...</span>
                  </>
                ) : webRunning ? (
                  <>
                    <CheckCircle2 size={14} className="text-green-500" />
                    <span className="text-macos-text">运行中</span>
                    <button
                      className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-secondary hover:bg-gray-100 flex items-center gap-1"
                      onClick={() => {
                        void navigator.clipboard?.writeText(webUrl)
                        addToast('已复制地址', 'success')
                      }}
                    >
                      {webUrl}
                      <Copy size={11} />
                    </button>
                  </>
                ) : (
                  <>
                    <AlertCircle size={14} className="text-macos-text-tertiary" />
                    <span className="text-macos-text-tertiary">已停止</span>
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
