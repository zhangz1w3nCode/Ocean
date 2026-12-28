import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle, AlertTriangle, CheckCircle2, GitBranch, Loader2, RefreshCw, RotateCcw, Sparkles,
} from 'lucide-react'
import { Button, Dropdown, MarkdownEditor, Switch } from '../components/ui'
import { SyncAssetsPreviewModal } from '../components/review/SyncAssetsPreviewModal'
import { useReviewStore } from '../stores/reviewStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useToastStore } from '../stores/toastStore'
import {
  DEFAULT_REVIEW_CONFIG,
  applyReviewSync,
  initReviewGit,
  loadReviewConfig,
  loadReviewSyncPlan,
  removeLegacyKnowledgeRepo,
  saveReviewConfig,
  setReviewBranch,
  loadReviewLlmOptions,
} from '../utils/storage'
import { getDefaultReviewCommitMessagePrompt } from '../utils/reviewGit'
import { reloadAssetStores } from '../utils/assetReload'
import type { ReviewConfig, ReviewLlmProvider, ReviewSyncPlan } from '../types'

/**
 * 审核设置页：资产 git 托管状态 / 托管分支 / LLM 生成提交信息。
 * 结构与 KnowledgeSettingsPage 的两张卡保持一致（共享 token，不新增色值）。
 */
export const ReviewSettingsPage: FC = () => {
  const { t } = useTranslation('review')
  const { addToast } = useToastStore()
  const { llmProviders, loadLLMProviders } = useSettingsStore()
  const { status, loading, load } = useReviewStore()

  const [initializing, setInitializing] = useState(false)
  const [removingLegacy, setRemovingLegacy] = useState(false)
  const [branchInput, setBranchInput] = useState('')
  const [savingBranch, setSavingBranch] = useState(false)
  // 一键同步资产：plan 进弹窗预览，确认后再 apply
  const [syncPlan, setSyncPlan] = useState<ReviewSyncPlan | null>(null)
  const [syncing, setSyncing] = useState(false)

  // 本机 pi 的模型配置（只读）：提供商下拉里排在 app 自带 provider 之前
  const [piProviders, setPiProviders] = useState<ReviewLlmProvider[]>([])
  const [config, setConfig] = useState<ReviewConfig>({ ...DEFAULT_REVIEW_CONFIG })
  const [savingConfig, setSavingConfig] = useState(false)

  const refresh = useCallback(async (showToast = false) => {
    await load()
    const next = await loadReviewConfig()
    setConfig(next)
    setBranchInput(next.branch)
    if (showToast) addToast(t('settings.toast.refreshed'), 'info')
  }, [load, addToast])

  useEffect(() => {
    refresh()
    loadLLMProviders()
  }, [refresh, loadLLMProviders])

  useEffect(() => {
    let cancelled = false
    loadReviewLlmOptions().then((list) => {
      if (!cancelled) setPiProviders(list)
    })
    return () => { cancelled = true }
  }, [])

  // 提供商 / 模型下拉（独立于全局 LLM 默认配置）：pi 来源在前，后接 app 自带 provider
  const providerOptions = [
    ...piProviders.map((p) => ({ value: p.id, label: p.name })),
    ...llmProviders.map((p) => ({ value: p.id, label: p.name })),
  ]
  const allProviders: ReviewLlmProvider[] = [
    ...piProviders,
    ...(llmProviders as unknown as ReviewLlmProvider[]),
  ]
  // 未保存过配置（llmProviderId 为空）时，预选 pi settings.json 的 defaultProvider
  const selectedProvider =
    allProviders.find((p) => p.id === config.llmProviderId) ||
    allProviders.find((p) => p.isDefault) ||
    allProviders[0] ||
    null
  const modelOptions = (() => {
    if (!selectedProvider) return []
    const list = [...(selectedProvider.availableModels || [])]
    if (selectedProvider.defaultModel && !list.includes(selectedProvider.defaultModel)) {
      list.unshift(selectedProvider.defaultModel)
    }
    return list.map((m) => ({ value: m, label: m }))
  })()

  const handleInit = useCallback(async () => {
    setInitializing(true)
    try {
      const result = await initReviewGit()
      if (result.success) {
        addToast(result.alreadyManaged ? t('settings.toast.alreadyManaged') : t('settings.toast.enabled'), 'success')
        await refresh()
      } else {
        addToast(t('settings.toast.manageFailed', { error: result.error || t('common:state.unknownError') }), 'error')
      }
    } finally {
      setInitializing(false)
    }
  }, [refresh, addToast])

  // 旧知识仓库（.ocean/knowledges/.git）会让基线只记录 gitlink，先删除再初始化
  const handleRemoveLegacyAndInit = useCallback(async () => {
    setRemovingLegacy(true)
    try {
      const removed = await removeLegacyKnowledgeRepo()
      if (!removed.success) {
        addToast(t('settings.toast.removeLegacyFailed', { error: removed.error || t('common:state.unknownError') }), 'error')
        return
      }
      const result = await initReviewGit()
      if (result.success) {
        addToast(t('settings.toast.removedLegacy'), 'success')
        await refresh()
      } else {
        addToast(t('settings.toast.manageFailed', { error: result.error || t('common:state.unknownError') }), 'error')
      }
    } finally {
      setRemovingLegacy(false)
    }
  }, [refresh, addToast])

  const handleSaveBranch = useCallback(async () => {
    const branch = branchInput.trim()
    if (!branch) {
      addToast(t('settings.toast.branchRequired'), 'warning')
      return
    }
    setSavingBranch(true)
    try {
      const res = await setReviewBranch(branch)
      if (res.success) {
        addToast(t('settings.toast.branchSwitched', { branch }), 'success')
        await refresh()
        // checkout 会改线上目录内容：资产页必须重新读盘
        await reloadAssetStores()
      } else {
        addToast(t('settings.toast.branchSwitchFailed', { error: res.error || t('common:state.unknownError') }), 'error')
      }
    } finally {
      setSavingBranch(false)
    }
  }, [branchInput, refresh, addToast])

  // 同步第一步：只读 plan。无改动直接提示；有改动弹窗预览（按类型计数 + 待规范化清单 + 受影响待审条数）
  const handlePlanSync = useCallback(async () => {
    setSyncing(true)
    try {
      const plan = await loadReviewSyncPlan()
      if (!plan.success) {
        setSyncPlan(null)
        addToast(plan.error || t('settings.toast.planReadFailed'), 'error')
        return
      }
      // 已同步：按钮本应禁用，这里再防一层（后端 apply 同样会拦）
      if (plan.syncState === 'synced') {
        setSyncPlan(null)
        addToast(t('settings.toast.syncedNoDup'), 'info')
        await refresh()
        return
      }
      if (!plan.hasChanges) {
        setSyncPlan(null)
        addToast(t('settings.toast.upToDate'), 'info')
        return
      }
      setSyncPlan(plan)
    } finally {
      setSyncing(false)
    }
  }, [addToast, refresh])

  // 同步第二步（用户确认后）：写盘 + 一条总提交；失败展示后端原文，不吞错误
  const handleApplySync = useCallback(async () => {
    // 防重复提交（弹窗按钮已禁用，这里再兜一层）
    if (syncing) return
    setSyncing(true)
    try {
      const outcome = await applyReviewSync()
      if (!outcome.success) {
        addToast(outcome.error || t('settings.toast.syncFailed'), 'error')
        return
      }
      setSyncPlan(null)
      if (outcome.alreadySynced) {
        addToast(t('settings.toast.syncedNoDup'), 'info')
        await refresh()
        return
      }
      if (!outcome.changed) {
        addToast(t('settings.toast.upToDate'), 'info')
        return
      }
      addToast(
        t('settings.toast.syncedSummary', { normalized: outcome.normalizedFiles.length, added: outcome.addedFiles.length, commit: outcome.commitHash || '-' }),
        'success',
      )
      // 同步推进了托管分支 HEAD：状态与待审列表（旧待审变 stale）要重新拉
      await refresh()
      await reloadAssetStores()
    } finally {
      setSyncing(false)
    }
  }, [addToast, refresh, syncing])

  const handleSaveConfig = useCallback(async () => {
    let toSave = config
    if (config.llmCommitMessageEnabled) {
      const providerId = config.llmProviderId || selectedProvider?.id || ''
      const model = config.llmModel || selectedProvider?.defaultModel || ''
      if (!providerId) {
        addToast(t('settings.toast.selectProvider'), 'warning')
        return
      }
      if (!model) {
        addToast(t('settings.toast.selectModel'), 'warning')
        return
      }
      toSave = { ...config, llmProviderId: providerId, llmModel: model }
      setConfig(toSave)
    }
    setSavingConfig(true)
    try {
      const ok = await saveReviewConfig(toSave)
      addToast(ok ? t('settings.toast.saved') : t('settings.toast.saveFailed'), ok ? 'success' : 'error')
    } finally {
      setSavingConfig(false)
    }
  }, [config, selectedProvider, addToast])

  const handleResetPrompt = useCallback(() => {
    setConfig((c) => ({ ...c, llmCommitMessagePrompt: getDefaultReviewCommitMessagePrompt() }))
    addToast(t('settings.toast.resetPrompt'), 'success')
  }, [addToast])

  return (
    <div className="flex-1 p-6 overflow-y-auto">
      <div className="max-w-2xl mx-auto flex flex-col gap-4">

        {/* 资产 git 托管 */}
        <div className="p-4 rounded-lg border border-gray-100">
          <div className="flex items-center gap-2 mb-1">
            <GitBranch size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
            <div className="text-sm font-medium text-macos-text">{t('settings.title')}</div>
          </div>
          <div className="text-xs text-macos-text-tertiary mb-3">
            {t('settings.managedDesc')}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {loading ? (
              <>
                <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                <span className="text-macos-text-tertiary">{t('settings.checking')}</span>
              </>
            ) : status.managed ? (
              <>
                <CheckCircle2 size={14} className="text-green-500" />
                <span className="text-macos-text whitespace-nowrap">{t('settings.managedOn')}</span>
                {status.branch && (
                  <span className="px-2 py-0.5 bg-green-50 rounded font-mono text-green-600 text-xs whitespace-nowrap">
                    {status.branch}
                  </span>
                )}
                <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary whitespace-nowrap">
                  .ocean/.git
                </span>
                <span className="text-macos-text-tertiary">{t('settings.pendingCommits', { count: status.pendingCommits })}</span>
                <span className="text-macos-text-tertiary">{t('settings.pendingReviews', { count: status.pendingReviews })}</span>
                {!status.hasCommits && (
                  <span className="text-macos-text-tertiary">{t('settings.noCommits')}</span>
                )}
              </>
            ) : status.error ? (
              <>
                <AlertTriangle size={14} className="text-red-500" />
                <span className="text-red-600">{t('settings.repoUnavailableShort')}</span>
              </>
            ) : (
              <>
                <AlertCircle size={14} className="text-macos-text-tertiary" />
                <span className="text-macos-text-tertiary">{t('settings.notManaged')}</span>
              </>
            )}
          </div>

          {/* 仓库存在但 git 不可用/损坏：显示 git 的原始错误，避免误判为「未托管」 */}
          {status.error && (
            <div className="mt-3 p-3 rounded-lg bg-red-50 border border-red-100">
              <div className="flex items-start gap-1.5 text-xs text-red-700">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <div className="break-all">
                  <div className="font-medium mb-0.5">{t('settings.repoUnavailableTitle')}</div>
                  <code className="bg-white/60 px-1 rounded">{status.error}</code>
                  <div className="mt-1 text-red-600">
                    {t('settings.gitHint')}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 旧知识仓库迁移提示：不卡住，提供一键删除并初始化 */}
          {!status.managed && status.legacyKnowledgeRepo && (
            <div className="mt-3 p-3 rounded-lg bg-amber-50 border border-amber-100">
              <div className="flex items-start gap-1.5 text-xs text-amber-700">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <div>
                  {t('settings.legacyRepoHint')}
                </div>
              </div>
              <div className="mt-2 flex justify-end">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRemoveLegacyAndInit}
                  disabled={removingLegacy || initializing}
                  className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400"
                >
                  {removingLegacy ? t('settings.processing') : t('settings.removeLegacy')}
                </Button>
              </div>
            </div>
          )}

          <div className="mt-3 flex items-center gap-2">
            {!status.managed && !status.error && !initializing && !loading && !status.legacyKnowledgeRepo && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleInit}
                className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400"
              >
                {t('settings.enable')}
              </Button>
            )}
            {initializing && (
              <Button variant="outline" size="sm" disabled className="bg-[#E5E7EB] border border-gray-300 text-gray-700">
                <Loader2 size={14} className="animate-spin mr-1" />
                {t('settings.initializing')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => refresh(true)}
              disabled={loading || initializing || removingLegacy}
              className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg"
              title={t('settings.refresh')}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </Button>
          </div>
        </div>

        {/* 托管分支 */}
        <div className="p-4 rounded-lg border border-gray-100">
          <div className="flex items-center gap-2 mb-1">
            <GitBranch size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
            <div className="text-sm font-medium text-macos-text">{t('settings.branchTitle')}</div>
          </div>
          <div className="text-xs text-macos-text-tertiary mb-3">
            {t('settings.branchDesc')}
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={branchInput}
              onChange={(e) => setBranchInput(e.target.value)}
              placeholder="ocean-assets"
              disabled={!status.managed || savingBranch}
              className="px-3 py-2 w-56 text-sm font-mono bg-white border border-gray-200 rounded-lg
                         placeholder:text-macos-text-tertiary focus:outline-none
                         hover:border-gray-300 focus:border-gray-400
                         disabled:bg-gray-100 disabled:text-macos-text-secondary disabled:cursor-not-allowed
                         transition-[border-color,box-shadow] duration-200"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSaveBranch}
              disabled={!status.managed || savingBranch}
              className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg"
            >
              {savingBranch ? t('settings.savingBranch') : t('settings.save')}
            </Button>
          </div>
          {!status.managed && (
            <p className="mt-2 text-xs text-macos-text-tertiary">{t('settings.branchDisabled')}</p>
          )}
        </div>

        {/* 同步资产 */}
        <div className="p-4 rounded-lg border border-gray-100">
          <div className="flex items-center gap-2 mb-1">
            <RefreshCw size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
            <div className="text-sm font-medium text-macos-text">{t('settings.syncTitle')}</div>
          </div>
          <div className="text-xs text-macos-text-tertiary mb-3">
            {t('settings.syncDesc')}
            <br />
            {t('settings.syncGate')}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handlePlanSync}
              disabled={status.syncState !== 'first' || syncing || loading}
              className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {status.syncState === 'synced' ? t('settings.synced') : (syncing && !syncPlan ? t('settings.reading') : t('settings.sync'))}
            </Button>
          </div>
          {status.syncState === 'synced' && (
            <p className="mt-2 text-xs text-macos-text-tertiary">
              {t('settings.syncedDesc', { branch: status.syncBranch || config.branch })}
            </p>
          )}
          {status.managed && status.syncState === 'first' && (
            <p className="mt-2 text-xs text-macos-text-tertiary">
              {t('settings.firstDesc', { branch: status.syncBranch || config.branch })}
            </p>
          )}
          {status.managed && status.syncState === 'error' && (
            <p className="mt-2 text-xs text-red-600">
              {t('settings.syncError')}{status.syncError || status.error ? t('settings.syncErrorWith', { error: status.syncError || status.error }) : ''}
            </p>
          )}
          {!status.managed && (
            <p className="mt-2 text-xs text-macos-text-tertiary">
              {status.error ? t('settings.repoUnavailableSync') : t('settings.notManagedSync')}
            </p>
          )}

        </div>

        {/* LLM 提交信息 */}
        <div className="p-4 rounded-lg border border-gray-100">
          <div className="flex items-center justify-between mb-1">
            <div className="flex items-center gap-2">
              <Sparkles size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
              <div className="text-sm font-medium text-macos-text">{t('settings.llmTitle')}</div>
            </div>
            <Switch
              checked={config.llmCommitMessageEnabled}
              onChange={(checked) => setConfig((c) => ({ ...c, llmCommitMessageEnabled: checked }))}
              size="sm"
            />
          </div>
          <div className="text-xs text-macos-text-tertiary mb-3">
            {t('settings.llmDesc')}
          </div>

          {config.llmCommitMessageEnabled && (
            <>
              <div className="grid grid-cols-2 gap-4 mt-4">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-macos-text mb-2">{t('settings.provider')}</div>
                  <Dropdown
                    value={selectedProvider?.id || ''}
                    options={providerOptions}
                    onChange={(v) => setConfig((c) => ({ ...c, llmProviderId: v, llmModel: '' }))}
                    placeholder={providerOptions.length ? t('settings.selectProvider') : t('settings.noProvider')}
                    className="w-full"
                  />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-macos-text mb-2">{t('settings.model')}</div>
                  <Dropdown
                    value={config.llmModel || selectedProvider?.defaultModel || ''}
                    options={modelOptions}
                    onChange={(v) => setConfig((c) => ({ ...c, llmModel: v }))}
                    placeholder={modelOptions.length ? t('settings.selectModel') : t('settings.noModel')}
                    className="w-full"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between mb-2 mt-5">
                <span className="text-sm font-medium text-macos-text">{t('settings.promptTitle')}</span>
                <Button variant="ghost" size="sm" onClick={handleResetPrompt} className="text-gray-600 hover:text-gray-800">
                  <RotateCcw size={14} className="mr-1.5" />
                  {t('settings.resetDefault')}
                </Button>
              </div>
              <p className="text-xs text-macos-text-tertiary mb-2">
                {t('settings.promptHint')}
              </p>
              <MarkdownEditor
                value={config.llmCommitMessagePrompt}
                onChange={(e) => setConfig((c) => ({ ...c, llmCommitMessagePrompt: e.target.value }))}
                rows={12}
                className="font-mono text-sm"
              />
            </>
          )}

          <div className="mt-4 flex justify-end">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSaveConfig}
              disabled={savingConfig}
              className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg px-4 py-2 text-sm"
            >
              {savingConfig ? t('settings.saving') : t('settings.save2')}
            </Button>
          </div>
        </div>

      </div>

      {/* 同步确认弹窗：点「同步资产」读到有改动的 plan 后打开，取消/确认后关闭 */}
      <SyncAssetsPreviewModal
        isOpen={syncPlan !== null}
        plan={syncPlan}
        syncing={syncing}
        onCancel={() => { if (!syncing) setSyncPlan(null) }}
        onConfirm={handleApplySync}
      />
    </div>
  )
}