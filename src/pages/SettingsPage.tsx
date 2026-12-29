import type { FC } from 'react'
import { useEffect } from 'react'
import { useSettingsStore } from '../stores/settingsStore'
import { SubPageFrame } from '../components/layout/SubPageFrame'
import { SettingsSidebar } from '../components/settings/SettingsSidebar'
import { LLMSettings } from './LLMSettings'
import { AgenticSettings } from '../components/settings/AgenticSettings'
import { SkillSettings } from '../components/settings/SkillSettings'
import { KnowledgeSettings } from '../components/settings/KnowledgeSettings'
import { AssetSourceSettings } from '../components/settings/AssetSourceSettings'
import { AssetIndexSettings } from '../components/settings/AssetIndexSettings'
import { GeneralSettings } from '../components/settings/GeneralSettings'

export const SettingsPage: FC = () => {
  const { currentCategory, loadLLMProviders, loadAgenticConfig, loadAssetRoot } = useSettingsStore()

  // 页面加载时加载设置数据
  useEffect(() => {
    loadLLMProviders()
    loadAgenticConfig()
    loadAssetRoot()
  }, [loadLLMProviders, loadAgenticConfig, loadAssetRoot])

  // 根据当前选中的分类渲染不同的设置内容
  const renderSettingsContent = () => {
    switch (currentCategory) {
      case 'llm':
        return <LLMSettings />
      case 'agentic':
        return <AgenticSettings />
      case 'skill':
        return <SkillSettings />
      case 'knowledge':
        return <KnowledgeSettings />
      case 'asset':
        return <AssetSourceSettings />
      case 'index':
        return <AssetIndexSettings />
      case 'general':
        return <GeneralSettings />
    }
  }

  return (
    <div className="h-full pl-4 pr-4 pt-4 pb-4">
      <div className="h-full bg-white rounded-2xl shadow-sm flex overflow-hidden">
        {/* 左侧设置项列表 */}
        <div className="w-52 pt-4 pb-4 pl-2">
          <SettingsSidebar />
        </div>

        {/* 右侧配置详情区域：与其他多级页面共用二级内容框与渐入过渡 */}
        <div className="flex-1 p-4 overflow-hidden">
          <SubPageFrame subPageKey={currentCategory}>{renderSettingsContent()}</SubPageFrame>
        </div>
      </div>
    </div>
  )
}