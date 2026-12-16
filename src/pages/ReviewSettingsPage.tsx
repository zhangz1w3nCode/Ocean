import type { FC } from 'react'
import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle, AlertTriangle, CheckCircle2, GitBranch, Loader2, RefreshCw, RotateCcw, Sparkles,
} from 'lucide-react'
import { Button, Dropdown, MarkdownEditor, Switch } from '../components/ui'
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
import { SYNC_KINDS, SYNC_SKIP_LABELS, syncSkipSummary } from '../utils/reviewSync'
import { reloadAssetStores } from '../utils/assetReload'
import type { ReviewConfig, ReviewLlmProvider, ReviewSyncPlan } from '../types'

/**
 * 审核设置页：资产 git 托管状态 / 托管分支 / LLM 生成提交信息。
 * 结构与 KnowledgeSettingsPage 的两张卡保持一致（共享 token，不新增色值）。
 */
export const ReviewSettingsPage: FC = () => {
  const { addToast } = useToastStore()
  const { llmProviders, loadLLMProviders } = useSettingsStore()
  const { status, loading, load } = useReviewStore()

  const [initializing, setInitializing] = useState(false)
  const [removingLegacy, setRemovingLegacy] = useState(false)
  const [branchInput, setBranchInput] = useState('')
  const [savingBranch, setSavingBranch] = useState(false)
  // 一键同步资产：plan 内联预览，确认后再 apply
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
    if (showToast) addToast('已刷新托管状态', 'info')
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

  // 同步预览：只列有文件的类型（计数来自 core plan）
  const syncKindRows = syncPlan
    ? SYNC_KINDS
      .filter(({ kind }) => (syncPlan.counts[kind]?.total ?? 0) > 0)
      .map(({ kind, label }) => ({ kind, label, count: syncPlan.counts[kind] }))
    : []

  const handleInit = useCallback(async () => {
    setInitializing(true)
    try {
      const result = await initReviewGit()
      if (result.success) {
        addToast(result.alreadyManaged ? '已处于托管状态' : '已开启资产 git 托管', 'success')
        await refresh()
      } else {
        addToast(`托管失败：${result.error || '未知错误'}`, 'error')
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
        addToast(`删除旧知识仓库失败：${removed.error || '未知错误'}`, 'error')
        return
      }
      const result = await initReviewGit()
      if (result.success) {
        addToast('已删除旧知识仓库并开启资产 git 托管', 'success')
        await refresh()
      } else {
        addToast(`托管失败：${result.error || '未知错误'}`, 'error')
      }
    } finally {
      setRemovingLegacy(false)
    }
  }, [refresh, addToast])

  const handleSaveBranch = useCallback(async () => {
    const branch = branchInput.trim()
    if (!branch) {
      addToast('请填写托管分支名', 'warning')
      return
    }
    setSavingBranch(true)
    try {
      const res = await setReviewBranch(branch)
      if (res.success) {
        addToast(`托管分支已切换为 ${branch}`, 'success')
        await refresh()
        // checkout 会改线上目录内容：资产页必须重新读盘
        await reloadAssetStores()
      } else {
        addToast(`切换失败：${res.error || '未知错误'}`, 'error')
      }
    } finally {
      setSavingBranch(false)
    }
  }, [branchInput, refresh, addToast])

  // 同步第一步：只读 plan。无改动直接提示；有改动先内联预览（按类型计数 + 待规范化清单 + 受影响待审条数）
  const handlePlanSync = useCallback(async () => {
    setSyncing(true)
    try {
      const plan = await loadReviewSyncPlan()
      if (!plan.success) {
        setSyncPlan(null)
        addToast(plan.error || '读取同步计划失败', 'error')
        return
      }
      // 已同步：按钮本应禁用，这里再防一层（后端 apply 同样会拦）
      if (plan.syncState === 'synced') {
        setSyncPlan(null)
        addToast('已同步（不会重复提交）', 'info')
        await refresh()
        return
      }
      if (!plan.hasChanges) {
        setSyncPlan(null)
        addToast('资产已是最新，无需同步', 'info')
        return
      }
      setSyncPlan(plan)
    } finally {
      setSyncing(false)
    }
  }, [addToast, refresh])

  // 同步第二步（用户确认后）：写盘 + 一条总提交；失败展示后端原文，不吞错误
  const handleApplySync = useCallback(async () => {
    setSyncing(true)
    try {
      const outcome = await applyReviewSync()
      if (!outcome.success) {
        addToast(outcome.error || '同步资产失败', 'error')
        return
      }
      setSyncPlan(null)
      if (outcome.alreadySynced) {
        addToast('已同步（不会重复提交）', 'info')
        await refresh()
        return
      }
      if (!outcome.changed) {
        addToast('资产已是最新，无需同步', 'info')
        return
      }
      addToast(
        `已同步：规范化 ${outcome.normalizedFiles.length} 个文件、新增 ${outcome.addedFiles.length} 个文件，提交 ${outcome.commitHash || '-'}`,
        'success',
      )
      // 同步推进了托管分支 HEAD：状态与待审列表（旧待审变 stale）要重新拉
      await refresh()
      await reloadAssetStores()
    } finally {
      setSyncing(false)
    }
  }, [addToast, refresh])

  const handleSaveConfig = useCallback(async () => {
    let toSave = config
    if (config.llmCommitMessageEnabled) {
      const providerId = config.llmProviderId || selectedProvider?.id || ''
      const model = config.llmModel || selectedProvider?.defaultModel || ''
      if (!providerId) {
        addToast('请选择模型提供商', 'warning')
        return
      }
      if (!model) {
        addToast('请选择模型', 'warning')
        return
      }
      toSave = { ...config, llmProviderId: providerId, llmModel: model }
      setConfig(toSave)
    }
    setSavingConfig(true)
    try {
      const ok = await saveReviewConfig(toSave)
      addToast(ok ? '保存成功' : '保存失败', ok ? 'success' : 'error')
    } finally {
      setSavingConfig(false)
    }
  }, [config, selectedProvider, addToast])

  const handleResetPrompt = useCallback(() => {
    setConfig((c) => ({ ...c, llmCommitMessagePrompt: getDefaultReviewCommitMessagePrompt() }))
    addToast('已重置为默认提示词', 'success')
  }, [addToast])

  return (
    <div className="flex-1 p-6 overflow-y-auto">
      <div className="max-w-2xl mx-auto flex flex-col gap-4">

        {/* 资产 git 托管 */}
        <div className="p-4 rounded-lg border border-gray-100">
          <div className="flex items-center gap-2 mb-1">
            <GitBranch size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
            <div className="text-sm font-medium text-macos-text">资产 git 托管</div>
          </div>
          <div className="text-xs text-macos-text-tertiary mb-3">
            六类资产（节点 / 资源 / 智能体 / 知识 / 技能 / 工作流）由 .ocean/.git 一个本地仓库托管，
            提交到可配置的托管分支；工作流运行实例（instance/）等运行期数据不入库
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {loading ? (
              <>
                <Loader2 size={14} className="animate-spin text-macos-text-tertiary" />
                <span className="text-macos-text-tertiary">检测中...</span>
              </>
            ) : status.managed ? (
              <>
                <CheckCircle2 size={14} className="text-green-500" />
                <span className="text-macos-text whitespace-nowrap">已开启托管</span>
                {status.branch && (
                  <span className="px-2 py-0.5 bg-green-50 rounded font-mono text-green-600 text-xs whitespace-nowrap">
                    {status.branch}
                  </span>
                )}
                <span className="px-2 py-0.5 bg-gray-50 rounded font-mono text-macos-text-tertiary whitespace-nowrap">
                  .ocean/.git
                </span>
                <span className="text-macos-text-tertiary">未提交变更 {status.pendingCommits}</span>
                <span className="text-macos-text-tertiary">待审 {status.pendingReviews}</span>
                {!status.hasCommits && (
                  <span className="text-macos-text-tertiary">（暂无提交，首次审核通过后生成）</span>
                )}
              </>
            ) : status.error ? (
              <>
                <AlertTriangle size={14} className="text-red-500" />
                <span className="text-red-600">托管仓库不可用（已阻止直写线上）</span>
              </>
            ) : (
              <>
                <AlertCircle size={14} className="text-macos-text-tertiary" />
                <span className="text-macos-text-tertiary">未开启托管</span>
              </>
            )}
          </div>

          {/* 仓库存在但 git 不可用/损坏：显示 git 的原始错误，避免误判为「未托管」 */}
          {status.error && (
            <div className="mt-3 p-3 rounded-lg bg-red-50 border border-red-100">
              <div className="flex items-start gap-1.5 text-xs text-red-700">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <div className="break-all">
                  <div className="font-medium mb-0.5">资产托管仓库不可用，写入/审核已被阻止（不会直写线上）</div>
                  <code className="bg-white/60 px-1 rounded">{status.error}</code>
                  <div className="mt-1 text-red-600">
                    请确认本机 git 可用（<code className="bg-white/60 px-1 rounded">git --version</code>）且
                    <code className="mx-1 bg-white/60 px-1 rounded">.ocean/.git</code> 未损坏后重试。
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
                  检测到旧的知识库独立仓库 <code className="bg-white/60 px-1 rounded">.ocean/knowledges/.git</code>。
                  它会让新仓库把 knowledges 记成 gitlink（内容无法入库），需要先删除该 .git（知识文件本身保留）。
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
                  {removingLegacy ? '处理中...' : '删除旧知识仓库并初始化'}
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
                开启托管
              </Button>
            )}
            {initializing && (
              <Button variant="outline" size="sm" disabled className="bg-[#E5E7EB] border border-gray-300 text-gray-700">
                <Loader2 size={14} className="animate-spin mr-1" />
                托管中...
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => refresh(true)}
              disabled={loading || initializing || removingLegacy}
              className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 rounded-lg"
              title="刷新"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </Button>
          </div>
        </div>

        {/* 托管分支 */}
        <div className="p-4 rounded-lg border border-gray-100">
          <div className="flex items-center gap-2 mb-1">
            <GitBranch size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
            <div className="text-sm font-medium text-macos-text">托管分支</div>
          </div>
          <div className="text-xs text-macos-text-tertiary mb-3">
            提交一律落到该本地分支；分支不存在时按 checkout -b 新建，已存在则直接切换，历史完整保留（不重建仓库）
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
              {savingBranch ? '切换中...' : '保存'}
            </Button>
          </div>
          {!status.managed && (
            <p className="mt-2 text-xs text-macos-text-tertiary">开启托管后才能切换托管分支</p>
          )}
        </div>

        {/* 同步资产 */}
        <div className="p-4 rounded-lg border border-gray-100">
          <div className="flex items-center gap-2 mb-1">
            <RefreshCw size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
            <div className="text-sm font-medium text-macos-text">同步资产</div>
          </div>
          <div className="text-xs text-macos-text-tertiary mb-3">
            把 <code className="bg-gray-100 px-1 rounded">.ocean/</code> 下已有的资产（未跟踪的 + 有未提交改动的）
            一次性采纳为「已通过」并提交进托管分支——<span className="text-macos-text-secondary">绕过逐条审核</span>，
            同时补齐缺失的审核标记字段（reviewStatus / reviewedAt），提交后工作区回到干净状态。
            规范化只对六类资产目录内快照域内的文本主文件做；二进制 / 非 UTF-8 文件不补审核标记但原样入库（内容不改）。
            instance 段 / .git 目录 / .DS_Store / .review.json / 域外文件不写、不提交、不删除，只计入「被排除」。
            审核队列不动：只统计受影响的过期待审条数并提示，不删除不修改队列条目。
            <br />
            首次同步门禁：只在所选托管分支的 tip 等于初始化提交（记录在{" "}
            <code className="bg-gray-100 px-1 rounded">.ocean/review-git.json</code> 的{" "}
            <code className="bg-gray-100 px-1 rounded">initialCommit</code>）时可用；
            完成后按钮显示「已同步」并禁用，不会重复提交。切换到从初始提交切出的新分支可再次同步。
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handlePlanSync}
              disabled={status.syncState !== 'first' || syncing || loading}
              className="bg-[#E5E7EB] border border-gray-300 text-gray-700 hover:bg-gray-200 hover:border-gray-400 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {status.syncState === 'synced' ? '已同步' : (syncing && !syncPlan ? '读取中...' : '同步资产')}
            </Button>
            {syncPlan && status.syncState === 'first' && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleApplySync}
                  disabled={syncing}
                >
                  {syncing ? '同步中...' : '确认同步'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSyncPlan(null)}
                  disabled={syncing}
                >
                  取消
                </Button>
              </>
            )}
          </div>
          {status.syncState === 'synced' && (
            <p className="mt-2 text-xs text-macos-text-tertiary">
              已在 {status.syncBranch || config.branch} 完成首次同步；之后的新资产请走正常审核，或切换到尚未同步的分支后再同步
            </p>
          )}
          {status.managed && status.syncState === 'first' && (
            <p className="mt-2 text-xs text-macos-text-tertiary">
              当前分支 {status.syncBranch || config.branch} 尚未同步：点击「同步资产」预览并完成首次同步
            </p>
          )}
          {status.managed && status.syncState === 'error' && (
            <p className="mt-2 text-xs text-red-600">
              同步状态校验失败，无法同步资产{status.syncError || status.error ? `：${status.syncError || status.error}` : ''}
            </p>
          )}
          {!status.managed && (
            <p className="mt-2 text-xs text-macos-text-tertiary">
              {status.error ? '托管仓库不可用，无法同步资产' : '开启托管后才能同步资产'}
            </p>
          )}

          {syncPlan && (
            <div className="mt-3 p-3 rounded-lg bg-gray-50 border border-gray-100 text-xs">
              <div className="font-medium text-macos-text mb-2">
                确认同步：共 {syncPlan.total} 个资产文件，其中 {syncPlan.normalizeFiles.length} 个将补齐审核标记
              </div>
              <div className="space-y-1 text-macos-text-secondary">
                {syncKindRows.map(({ kind, label, count }) => (
                  <div key={kind} className="flex flex-wrap gap-x-3">
                    <span className="w-12 text-macos-text">{label}</span>
                    <span>总数 {count.total}</span>
                    <span>新增 {count.untracked}</span>
                    <span>修改 {count.modified}</span>
                    <span>规范化 {count.normalize}</span>
                    <span>无变化 {count.unchanged}</span>
                  </div>
                ))}
              </div>

              {syncPlan.normalizeFiles.length > 0 && (
                <div className="mt-2">
                  <div className="text-macos-text-secondary mb-1">将补齐审核标记的文件:</div>
                  <ul className="space-y-0.5 font-mono text-macos-text-secondary">
                    {syncPlan.normalizeFiles.slice(0, 10).map((file) => (
                      <li key={file.path} className="break-all">
                        {file.path}（{file.fields.join('、')}）
                      </li>
                    ))}
                    {syncPlan.normalizeFiles.length > 10 && (
                      <li>等 {syncPlan.normalizeFiles.length} 个文件</li>
                    )}
                  </ul>
                </div>
              )}

              {syncPlan.binaryFiles.length > 0 && (
                <div className="mt-2">
                  <div className="text-macos-text-secondary mb-1">
                    二进制 / 非 UTF-8 文件（不补审核标记，原样入库）: {syncPlan.binaryFiles.length} 个
                  </div>
                  <ul className="space-y-0.5 font-mono text-macos-text-secondary">
                    {syncPlan.binaryFiles.slice(0, 10).map((p) => (
                      <li key={p} className="break-all">{p}</li>
                    ))}
                    {syncPlan.binaryFiles.length > 10 && (
                      <li>等 {syncPlan.binaryFiles.length} 个文件</li>
                    )}
                  </ul>
                </div>
              )}

              <div className="mt-2 text-macos-text-secondary">
                受影响的过期待审条目: {syncPlan.stalePending} 条（只统计，不删除、不改写队列条目）
              </div>

              {syncPlan.skipped.length > 0 && (
                <div className="mt-2">
                  <div className="text-macos-text-secondary mb-1">
                    被排除的文件（不写、不提交、不删除）: {syncPlan.skipped.length} 个（{syncSkipSummary(syncPlan.skippedCounts)}）
                  </div>
                  <ul className="space-y-0.5 font-mono text-macos-text-tertiary">
                    {syncPlan.skipped.slice(0, 10).map((file) => (
                      <li key={`${file.path}:${file.reason}`} className="break-all">
                        {file.path}（{SYNC_SKIP_LABELS[file.reason]}）
                      </li>
                    ))}
                    {syncPlan.skipped.length > 10 && (
                      <li>等 {syncPlan.skipped.length} 个文件</li>
                    )}
                  </ul>
                </div>
              )}

              <div className="mt-2 text-amber-600">
                确认后将直接提交进托管分支（不再逐条审核）。
              </div>
            </div>
          )}
        </div>

        {/* LLM 提交信息 */}
        <div className="p-4 rounded-lg border border-gray-100">
          <div className="flex items-center justify-between mb-1">
            <div className="flex items-center gap-2">
              <Sparkles size={14} className="text-macos-text-secondary" strokeWidth={1.5} />
              <div className="text-sm font-medium text-macos-text">LLM 生成提交信息</div>
            </div>
            <Switch
              checked={config.llmCommitMessageEnabled}
              onChange={(checked) => setConfig((c) => ({ ...c, llmCommitMessageEnabled: checked }))}
              size="sm"
            />
          </div>
          <div className="text-xs text-macos-text-tertiary mb-3">
            开启后，审核通过时由桌面端调用下方选定的 LLM，按 Angular 规范生成该资产的提交信息；
            未开启或调用失败时使用默认提交信息。CLI 不调用 LLM。此处的提供商/模型选择独立保存，不影响设置中的 LLM 默认配置
          </div>

          {config.llmCommitMessageEnabled && (
            <>
              <div className="grid grid-cols-2 gap-4 mt-4">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-macos-text mb-2">模型提供商</div>
                  <Dropdown
                    value={selectedProvider?.id || ''}
                    options={providerOptions}
                    onChange={(v) => setConfig((c) => ({ ...c, llmProviderId: v, llmModel: '' }))}
                    placeholder={providerOptions.length ? '请选择提供商' : '暂无可用提供商'}
                    className="w-full"
                  />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-macos-text mb-2">模型</div>
                  <Dropdown
                    value={config.llmModel || selectedProvider?.defaultModel || ''}
                    options={modelOptions}
                    onChange={(v) => setConfig((c) => ({ ...c, llmModel: v }))}
                    placeholder={modelOptions.length ? '请选择模型' : '该提供商暂无模型'}
                    className="w-full"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between mb-2 mt-5">
                <span className="text-sm font-medium text-macos-text">提交信息提示词</span>
                <Button variant="ghost" size="sm" onClick={handleResetPrompt} className="text-gray-600 hover:text-gray-800">
                  <RotateCcw size={14} className="mr-1.5" />
                  重置为默认
                </Button>
              </div>
              <p className="text-xs text-macos-text-tertiary mb-2">
                使用 <code className="bg-gray-100 px-1.5 py-0.5 rounded">{'{{diff}}'}</code> 作为资产变更内容的占位符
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
              {savingConfig ? '保存中...' : '保存'}
            </Button>
          </div>
        </div>

      </div>
    </div>
  )
}