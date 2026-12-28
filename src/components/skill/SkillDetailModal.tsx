import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useEffect } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Wand2, MessageSquare, FileText, FileCode, FolderOpen } from 'lucide-react'
import { Modal, Button, MarkdownRenderer } from '../ui'
import { loadSkillResources } from '../../utils/storage'
import { getDateLocale } from '../../utils/format'
import { SkillResourceDetailModal } from './SkillResourceDetailModal'
import type { SkillFile, SkillResource } from '../../types'
import { AssetReferencesPanel } from '../reference/AssetReferencesPanel'

type TabType = 'content' | 'scripts' | 'references' | 'examples'

const tabConfig: Record<TabType, { label: string; icon: LucideIcon; color: string; bgColor: string }> = {
  content: { label: 'tabs.content', icon: Wand2, color: 'text-violet-600', bgColor: 'bg-violet-50' },
  scripts: { label: 'tabs.scripts', icon: FileCode, color: 'text-violet-600', bgColor: 'bg-violet-50' },
  references: { label: 'tabs.references', icon: FileText, color: 'text-blue-600', bgColor: 'bg-blue-50' },
  examples: { label: 'tabs.examples', icon: FolderOpen, color: 'text-green-600', bgColor: 'bg-green-50' },
}

interface SkillDetailModalProps {
  isOpen: boolean
  onClose: () => void
  onEdit: () => void
  skill: SkillFile | null
}

const colorConfig = {
  color: '#7C3AED',
  bgColor: '#EDE9FE',
}

export const SkillDetailModal: FC<SkillDetailModalProps> = ({
  isOpen,
  onClose,
  onEdit,
  skill,
}) => {
  const { t } = useTranslation('skills')
  const [activeTab, setActiveTab] = useState<TabType>('content')
  const [resources, setResources] = useState<Record<TabType, SkillResource[]>>({
    content: [],
    scripts: [],
    references: [],
    examples: [],
  })
  const [isResourceDetailOpen, setIsResourceDetailOpen] = useState(false)
  const [viewingResource, setViewingResource] = useState<SkillResource | null>(null)

  useEffect(() => {
    if (isOpen && skill) {
      setActiveTab('content')
      setIsResourceDetailOpen(false)
      setViewingResource(null)
      // 详情只读：文件编辑一律走「编辑」→ 编辑器草稿，避免绕过审核直写
      const loadAll = async () => {
        const [scripts, references, examples] = await Promise.all([
          loadSkillResources(skill.name, 'scripts'),
          loadSkillResources(skill.name, 'references'),
          loadSkillResources(skill.name, 'examples'),
        ])
        setResources({ content: [], scripts, references, examples })
      }
      loadAll()
    }
  }, [isOpen, skill])

  if (!skill) return null

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr)
    return date.toLocaleDateString(getDateLocale(), {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }

  const currentResources = resources[activeTab] || []
  const currentTabConfig = tabConfig[activeTab]

  return (
    <>
      <Modal
        layoutKey="skill"
        isOpen={isOpen}
        onClose={onClose}
        title=""
        size="xl"
        footer={
          <div className="flex justify-between">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('detail.close')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={onEdit}
              className="bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 hover:border-gray-400 rounded-lg"
            >
              {t('detail.edit')}
            </Button>
          </div>
        }
      >
        {/* 头部信息 */}
        <div className="flex items-center gap-4 pb-4 mb-4 border-b border-gray-100">
          <div
            className="w-14 h-14 rounded-xl flex items-center justify-center flex-shrink-0"
            style={{ backgroundColor: colorConfig.bgColor }}
          >
            <Wand2 size={28} style={{ color: colorConfig.color }} />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-xl font-semibold text-macos-text mb-1">{skill.name}</h2>
            <div className="flex items-center gap-3">
              <span
                className="inline-flex items-center px-2.5 py-1 rounded-lg text-sm font-medium"
                style={{ backgroundColor: colorConfig.bgColor, color: colorConfig.color }}
              >
                skill
              </span>
              <span className="text-sm text-macos-text-tertiary">
                {t('detail.updatedAt', { date: formatDate(skill.updatedAt) })}
              </span>
            </div>
          </div>
        </div>

        {/* 技能描述 */}
        {skill.description && (
          <div className="mb-4">
            <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
              <MessageSquare size={16} />
              {t('detail.description')}
            </label>
            <div className="bg-gray-50 rounded-lg p-4">
              <p className="text-sm text-macos-text-secondary">{skill.description}</p>
            </div>
          </div>
        )}

        {/* Tab 分栏 */}
        <div className="flex items-center gap-1 bg-gray-100 rounded-xl p-1.5 mb-4">
          {(Object.keys(tabConfig) as TabType[]).map((tab) => {
            const config = tabConfig[tab]
            const Icon = config.icon
            const isActive = activeTab === tab
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 flex-1 justify-center ${
                  isActive
                    ? 'bg-white text-gray-800 shadow-sm'
                    : 'text-gray-500 hover:text-gray-700 hover:bg-gray-200/50'
                }`}
              >
                <Icon size={16} className={isActive ? config.color : ''} />
                {t(config.label)}
              </button>
            )
          })}
        </div>

        {/* 内容区域 */}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-4 pr-2">
          {activeTab === 'content' ? (
            <div className="min-h-[220px] flex flex-col space-y-4">
              {/* 技能内容 */}
              <div className="flex flex-col">
                <label className="flex items-center gap-2 text-sm font-medium text-macos-text mb-1.5">
                  <FileText size={16} />
                  {t('detail.content')}
                </label>
                <div className="bg-gray-50 rounded-lg p-4">
                  {skill.content ? (
                    <MarkdownRenderer content={skill.content} />
                  ) : (
                    <p className="text-sm text-macos-text-tertiary text-center py-4">
                      {t('detail.emptyContent')}
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {/* 目录说明 */}
              <div className={`${currentTabConfig.bgColor} rounded-lg p-3`}>
                <div className="flex items-center gap-2">
                  <currentTabConfig.icon size={16} className={currentTabConfig.color} />
                  <span className={`text-sm font-medium ${currentTabConfig.color}`}>
                    {activeTab}/
                  </span>
                </div>
              </div>

              {/* 文件列表 */}
              <div className="border border-gray-200 rounded-lg divide-y divide-gray-100 max-h-[300px] overflow-y-auto">
                {currentResources.length > 0 ? (
                  currentResources.map((resource) => (
                    <div
                      key={resource.name}
                      className="flex items-center justify-between p-3 hover:bg-gray-50"
                    >
                      <button
                        onClick={() => {
                          setViewingResource(resource)
                          setIsResourceDetailOpen(true)
                        }}
                        className="flex items-center gap-2 flex-1 text-left cursor-pointer"
                      >
                        <currentTabConfig.icon size={16} className={currentTabConfig.color} />
                        <span className="text-sm text-gray-700 hover:text-gray-900">{resource.name}</span>
                      </button>
                    </div>
                  ))
                ) : (
                  <div className="p-8 text-center">
                    <p className="text-sm text-gray-400 mb-2">{t('detail.noFiles')}</p>
                  </div>
                )}
              </div>
            </div>
          )}
          <AssetReferencesPanel kind="skills" name={skill.name} />
        </div>
      </Modal>

      {/* 资源详情弹窗（只读：编辑入口统一在技能编辑弹窗的草稿里） */}
      <SkillResourceDetailModal
        isOpen={isResourceDetailOpen}
        onClose={() => {
          setIsResourceDetailOpen(false)
          setViewingResource(null)
        }}
        onEdit={() => {
          setIsResourceDetailOpen(false)
          setViewingResource(null)
          onEdit()
        }}
        resource={viewingResource}
        tabLabel={t(currentTabConfig.label)}
        TabIcon={currentTabConfig.icon}
        tabColor={currentTabConfig.color}
      />
    </>
  )
}
