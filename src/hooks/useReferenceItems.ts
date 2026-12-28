import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReferenceItem, ReferenceCategory } from '../types'
import { useAgentStore } from '../stores/agentStore'
import { useNodeStore } from '../stores/nodeStore'
import { useWorkflowStore } from '../stores/workflowStore'
import { useResourceStore } from '../stores/resourceStore'
import { useKnowledgeStore } from '../stores/knowledgeStore'
import { useSkillStore } from '../stores/skillStore'
import { useCodebaseStore } from '../stores/codebaseStore'
import { buildAssetDirRef, buildReferencePath } from '../utils/referencePath'

interface UseReferenceItemsOptions {
  excludePath?: string  // 排除特定路径（如 "agents/xxx.md"）
}

// 库引用配置（路径由 buildReferencePath 统一生成）。
// 模块顶层只能存 key：main.tsx 的静态 import 早于 initI18n()，此处求值 t() 会得到空串，
// 且常量不会随后恢复。文案在 hook 内随语言变化实时解析。
const libraryConfig: { category: ReferenceCategory; labelKey: string }[] = [
  { category: 'agents', labelKey: 'library.agents' },
  { category: 'nodes', labelKey: 'library.nodes' },
  { category: 'workflows', labelKey: 'library.workflows' },
  { category: 'resources', labelKey: 'library.resources' },
  { category: 'skills', labelKey: 'library.skills' },
  { category: 'knowledges', labelKey: 'library.knowledges' },
  { category: 'codebases', labelKey: 'library.codebases' },
]

export function useReferenceItems(options: UseReferenceItemsOptions = {}): ReferenceItem[] {
  const { excludePath } = options
  const { t } = useTranslation('reference')

  const agentFiles = useAgentStore((state) => state.agentFiles)
  const nodeDefinitions = useNodeStore((state) => state.nodeDefinitions)
  const workflows = useWorkflowStore((state) => state.workflows)
  const resourceFiles = useResourceStore((state) => state.resourceFiles)
  const skillFiles = useSkillStore((state) => state.skillFiles)
  const knowledgeFiles = useKnowledgeStore((state) => state.knowledgeFiles)
  const codebases = useCodebaseStore((state) => state.codebases)

  return useMemo(() => {
    const items: ReferenceItem[] = []

    // 智能体 - 先添加库引用，再添加具体文件
    const agentLibrary = libraryConfig.find(c => c.category === 'agents')!
    const agentLibraryPath = buildReferencePath('agents', '', true)
    if (agentLibraryPath !== excludePath) {
      items.push({
        id: 'library-agents',
        name: t(agentLibrary.labelKey),
        category: 'agents',
        path: agentLibraryPath,
        isLibrary: true,
      })
    }
    agentFiles.forEach((agent) => {
      const path = buildReferencePath('agents', agent.name, false)
      if (path !== excludePath) {
        items.push({
          id: agent.id,
          name: agent.name,
          category: 'agents',
          path,
          description: agent.description,
        })
      }
    })

    // 节点 - 先添加库引用，再添加具体文件
    const nodeLibrary = libraryConfig.find(c => c.category === 'nodes')!
    const nodeLibraryPath = buildReferencePath('nodes', '', true)
    if (nodeLibraryPath !== excludePath) {
      items.push({
        id: 'library-nodes',
        name: t(nodeLibrary.labelKey),
        category: 'nodes',
        path: nodeLibraryPath,
        isLibrary: true,
      })
    }
    nodeDefinitions.forEach((node) => {
      const path = buildReferencePath('nodes', node.name, false)
      if (path !== excludePath) {
        items.push({
          id: node.id,
          name: node.name,
          category: 'nodes',
          path,
          description: node.description,
        })
      }
    })

    // 工作流 - 先添加库引用，再添加具体文件
    const workflowLibrary = libraryConfig.find(c => c.category === 'workflows')!
    const workflowLibraryPath = buildReferencePath('workflows', '', true)
    if (workflowLibraryPath !== excludePath) {
      items.push({
        id: 'library-workflows',
        name: t(workflowLibrary.labelKey),
        category: 'workflows',
        path: workflowLibraryPath,
        isLibrary: true,
      })
    }
    workflows.forEach((workflow) => {
      // 正文引用带 kind 前缀，解析时可直接从文本判定资产类型
      const path = buildAssetDirRef('workflows', workflow.name)
      if (path !== excludePath) {
        items.push({
          id: workflow.id,
          name: workflow.name,
          category: 'workflows',
          path,
          description: workflow.description,
        })
      }
    })

    // 资源文件 - 先添加库引用，再添加具体文件
    const resourceLibrary = libraryConfig.find(c => c.category === 'resources')!
    const resourceLibraryPath = buildReferencePath('resources', '', true)
    if (resourceLibraryPath !== excludePath) {
      items.push({
        id: 'library-resources',
        name: t(resourceLibrary.labelKey),
        category: 'resources',
        path: resourceLibraryPath,
        isLibrary: true,
      })
    }
    resourceFiles.forEach((resource) => {
      const path = buildReferencePath('resources', resource.name, false)
      if (path !== excludePath) {
        items.push({
          id: resource.id,
          name: resource.name,
          category: 'resources',
          path,
          description: resource.description,
        })
      }
    })

    // 技能 - 先添加库引用，再添加具体文件
    // 具体技能引用带 kind 前缀，解析时可直接从文本判定资产类型
    const skillLibrary = libraryConfig.find(c => c.category === 'skills')!
    const skillLibraryPath = buildReferencePath('skills', '', true)
    if (skillLibraryPath !== excludePath) {
      items.push({
        id: 'library-skills',
        name: t(skillLibrary.labelKey),
        category: 'skills',
        path: skillLibraryPath,
        isLibrary: true,
      })
    }
    skillFiles.forEach((skill) => {
      const path = buildAssetDirRef('skills', skill.name)
      if (path !== excludePath) {
        items.push({
          id: skill.id,
          name: skill.name,
          category: 'skills',
          path,
          description: skill.description,
        })
      }
    })

    // 知识库 - 先添加库引用，再添加具体文件
    const knowledgeLibrary = libraryConfig.find(c => c.category === 'knowledges')!
    const knowledgeLibraryPath = buildReferencePath('knowledges', '', true)
    if (knowledgeLibraryPath !== excludePath) {
      items.push({
        id: 'library-knowledges',
        name: t(knowledgeLibrary.labelKey),
        category: 'knowledges',
        path: knowledgeLibraryPath,
        isLibrary: true,
      })
    }
    knowledgeFiles.forEach((knowledge) => {
      const knowledgePath = knowledge.filepath || (knowledge.category ? `${knowledge.category}/${knowledge.name}` : knowledge.name)
      const path = buildReferencePath('knowledges', knowledgePath, false)
      if (path !== excludePath) {
        items.push({
          id: knowledge.id,
          name: knowledge.name,
          category: 'knowledges',
          path,
          description: knowledge.summary,
        })
      }
    })

    // 代码库 - 先添加库引用，再添加具体代码库
    const codebaseLibrary = libraryConfig.find(c => c.category === 'codebases')!
    const codebaseLibraryPath = buildReferencePath('codebases', '', true)
    if (codebaseLibraryPath !== excludePath) {
      items.push({
        id: 'library-codebases',
        name: t(codebaseLibrary.labelKey),
        category: 'codebases',
        path: codebaseLibraryPath,
        isLibrary: true,
      })
    }
    codebases.forEach((codebase) => {
      const path = buildReferencePath('codebases', codebase.name, false)
      if (path !== excludePath) {
        items.push({
          id: `codebase-${codebase.name}`,
          name: codebase.name,
          category: 'codebases',
          path,
          description: codebase.preview,
        })
      }
    })

    return items
  }, [t, excludePath, agentFiles, nodeDefinitions, workflows, resourceFiles, skillFiles, knowledgeFiles, codebases])
}
