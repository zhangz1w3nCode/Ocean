import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import { Settings, Sparkles, RotateCcw } from 'lucide-react'
import { Button, Switch, MarkdownEditor, Dropdown, Input } from '../components/ui'
import { useToastStore } from '../stores/toastStore'
import { useSettingsStore } from '../stores/settingsStore'
import type { LlmReviewConfig } from '../types'
import {
  loadLlmReviewConfig, saveLlmReviewConfig,
  getDefaultLlmReviewConfig, DEFAULT_LLM_REVIEW_PROMPT,
} from '../utils/storage'

export const WorkflowSettingsPage: FC = () => {
  const { t } = useTranslation('workflows')
  const { addToast } = useToastStore()
  const { llmProviders, loadLLMProviders } = useSettingsStore()
  const [llmReviewConfig, setLlmReviewConfig] = useState<LlmReviewConfig>(getDefaultLlmReviewConfig())
  const [savingReview, setSavingReview] = useState(false)

  useEffect(() => {
    loadLlmReviewConfig().then(setLlmReviewConfig)
    loadLLMProviders()
  }, [loadLLMProviders])

  // ---------- LLM 提供商/模型联动（复用全局 LLM 设置） ----------
  const providerOptions = llmProviders.map((p) => ({ value: p.id, label: p.name }))
  const selectedProvider =
    llmProviders.find((p) => p.id === llmReviewConfig.providerId) || llmProviders[0] || null
  const modelOptions: { value: string; label: string }[] = (() => {
    if (!selectedProvider) return []
    const list = [...(selectedProvider.availableModels || [])]
    if (selectedProvider.defaultModel && !list.includes(selectedProvider.defaultModel)) {
      list.unshift(selectedProvider.defaultModel)
    }
    return list.map((m) => ({ value: m, label: m }))
  })()

  // 将回退选中的 provider 固化为显式 id，避免落盘空串造成隐式依赖
  const explicitProviderId = llmReviewConfig.providerId || selectedProvider?.id || ''

  const handleReviewToggle = async (checked: boolean) => {
    if (checked && llmProviders.length === 0) {
      addToast(t('settings.toast.noProvider'), 'error')
      return
    }
    const next = {
      ...llmReviewConfig,
      enabled: checked,
      providerId: checked ? explicitProviderId : llmReviewConfig.providerId,
    }
    setLlmReviewConfig(next)
    const ok = await saveLlmReviewConfig(next)
    if (!ok) {
      addToast(t('settings.toast.saveReviewFailed'), 'error')
    }
  }

  const handleSaveReview = async () => {
    setSavingReview(true)
    try {
      const next = { ...llmReviewConfig, providerId: explicitProviderId }
      setLlmReviewConfig(next)
      const ok = await saveLlmReviewConfig(next)
      if (ok) {
        addToast(t('settings.toast.saveReviewSuccess'), 'success')
      } else {
        addToast(t('settings.toast.saveReviewFailed'), 'error')
      }
    } finally {
      setSavingReview(false)
    }
  }

  const handleResetPrompt = () => {
    setLlmReviewConfig((c) => ({ ...c, prompt: DEFAULT_LLM_REVIEW_PROMPT }))
  }

  return (
    <>
      <div className="h-16 px-6 flex items-center justify-end" />

      <div className="flex-1 p-6 overflow-y-auto">
        <div className="max-w-2xl mx-auto">
          <div className="flex items-center gap-2 mb-6">
            <Settings size={20} className="text-macos-text-secondary" strokeWidth={1.5} />
            <h2 className="text-base font-medium text-macos-text">{t('settings.title')}</h2>
          </div>

          <div className="flex flex-col gap-4">
            {/* 工作流存储路径 */}
            <div className="p-4 rounded-lg border border-gray-100">
              <div className="text-sm font-medium text-macos-text mb-1">{t('settings.storagePath')}</div>
              <div className="text-xs text-macos-text-tertiary">
                {t('settings.storagePathDesc')}
              </div>
              <div className="mt-2 px-3 py-2 bg-gray-50 rounded text-xs font-mono text-macos-text-secondary">
                .ocean/workflows/
              </div>
            </div>

            {/* 实例保留策略 */}
            <div className="p-4 rounded-lg border border-gray-100">
              <div className="text-sm font-medium text-macos-text mb-1">{t('settings.instanceRetention')}</div>
              <div className="text-xs text-macos-text-tertiary">
                {t('settings.instanceRetentionDesc')}
              </div>
            </div>

            {/* 节点存储路径 */}
            <div className="p-4 rounded-lg border border-gray-100">
              <div className="text-sm font-medium text-macos-text mb-1">{t('settings.nodePath')}</div>
              <div className="text-xs text-macos-text-tertiary">
                {t('settings.nodePathDesc')}
              </div>
              <div className="mt-2 px-3 py-2 bg-gray-50 rounded text-xs font-mono text-macos-text-secondary">
                .ocean/nodes/
              </div>
            </div>

            {/* LLM 智能审核产物 */}
            <div className="p-4 rounded-lg border border-gray-100">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkles size={16} className="text-macos-text-secondary" />
                  <div className="text-sm font-medium text-macos-text">{t('settings.reviewProduct')}</div>
                </div>
                <Switch
                  checked={llmReviewConfig.enabled}
                  onChange={handleReviewToggle}
                  size="sm"
                />
              </div>
              <div className="mt-2 text-xs text-macos-text-tertiary leading-relaxed">
                {t('settings.reviewDesc')}
              </div>

              {llmReviewConfig.enabled && (
                <>
                  {/* 提供商 / 模型 */}
                  <div className="grid grid-cols-2 gap-4 mt-4">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-macos-text mb-2">{t('settings.provider')}</div>
                      <Dropdown
                        value={selectedProvider?.id || ''}
                        options={providerOptions}
                        onChange={(v) =>
                          setLlmReviewConfig((c) => ({ ...c, providerId: v, model: '' }))
                        }
                        placeholder={providerOptions.length ? t('settings.selectProvider') : t('settings.noProvider')}
                        className="w-full"
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-macos-text mb-2">{t('settings.model')}</div>
                      <Dropdown
                        value={llmReviewConfig.model || selectedProvider?.defaultModel || ''}
                        options={modelOptions}
                        onChange={(v) => setLlmReviewConfig((c) => ({ ...c, model: v }))}
                        placeholder={modelOptions.length ? t('settings.selectModel') : t('settings.noModel')}
                        className="w-full"
                      />
                    </div>
                  </div>

                  {/* 审核提示词 */}
                  <div className="flex items-center justify-between mb-2 mt-5">
                    <span className="text-sm font-medium text-macos-text">{t('settings.reviewPrompt')}</span>
                    <Button variant="ghost" size="sm" onClick={handleResetPrompt} className="text-gray-600 hover:text-gray-800">
                      <RotateCcw size={14} className="mr-1.5" />
                      {t('settings.resetDefault')}
                    </Button>
                  </div>
                  <p className="text-xs text-macos-text-tertiary mb-2">
                    {t('settings.reviewPromptHint')}
                  </p>
                  <MarkdownEditor
                    value={llmReviewConfig.prompt}
                    onChange={(e) => setLlmReviewConfig((c) => ({ ...c, prompt: e.target.value }))}
                    rows={12}
                    className="font-mono text-sm"
                  />

                  {/* LLM 参数 */}
                  <div className="grid grid-cols-3 gap-4 mt-4">
                    <div>
                      <Input
                        label={t('settings.temperature')}
                        type="number"
                        min={0}
                        max={2}
                        step={0.1}
                        value={llmReviewConfig.params.temperature}
                        onChange={(e) =>
                          setLlmReviewConfig((c) => ({
                            ...c,
                            params: { ...c.params, temperature: parseFloat(e.target.value) || 0 },
                          }))
                        }
                      />
                    </div>
                    <div>
                      <Input
                        label={t('settings.maxTokens')}
                        type="number"
                        min={128}
                        step={128}
                        value={llmReviewConfig.params.maxTokens}
                        onChange={(e) =>
                          setLlmReviewConfig((c) => ({
                            ...c,
                            params: { ...c.params, maxTokens: parseInt(e.target.value) || 1024 },
                          }))
                        }
                      />
                    </div>
                    <div>
                      <Input
                        label={t('settings.timeout')}
                        type="number"
                        min={5000}
                        step={1000}
                        value={llmReviewConfig.params.timeoutMs}
                        onChange={(e) =>
                          setLlmReviewConfig((c) => ({
                            ...c,
                            params: { ...c.params, timeoutMs: parseInt(e.target.value) || 90000 },
                          }))
                        }
                      />
                    </div>
                  </div>

                  {/* 保存 */}
                  <div className="mt-4 flex justify-end">
                    <Button
                      variant="outline"
                      size="md"
                      onClick={handleSaveReview}
                      disabled={savingReview}
                    >
                      {savingReview ? t('settings.saving') : t('settings.save')}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
