import type { FC, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from 'react-force-graph-2d'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertCircle, Loader2, Network, RefreshCw, RotateCcw, Search, Settings, X } from 'lucide-react'
import type { AssetKind, ReferenceGraphData } from '../../types'
import { useAgentStore } from '../../stores/agentStore'
import { useKnowledgeStore } from '../../stores/knowledgeStore'
import { useNodeStore } from '../../stores/nodeStore'
import type { ReferenceGraphCenter } from '../../stores/referenceGraphFilterStore'
import { useReferenceGraphFilterStore } from '../../stores/referenceGraphFilterStore'
import { useResourceStore } from '../../stores/resourceStore'
import { useSkillStore } from '../../stores/skillStore'
import { useWorkflowStore } from '../../stores/workflowStore'
import { fetchReferenceGraph } from '../../utils/referenceApi'
import { openAssetDetail } from '../../utils/assetNavigation'
import { Dropdown } from '../ui'
import {
  REFERENCE_FILTER_KIND_ORDER,
  REFERENCE_KIND_ORDER,
  filterCentersByName,
  filterReferenceGraph,
  getReferenceKindBadge,
  splitByQuery,
  toReferenceForceGraphData,
} from './referenceGraphModel'

type NodeSizeBasis = 'degree' | 'fixed'

interface GraphAssetOption {
  kind: AssetKind
  name: string
  value: string
}

interface ReferenceGraphConfig {
  nodeSize: number
  nodeSizeBasis: NodeSizeBasis
  linkDistance: number
  linkWidth: number
  labelSize: number
  relationLabelSize: number
  showRelationLabels: boolean
}

interface ReferenceVisualNode extends NodeObject {
  id: string
  kind: AssetKind
  name: string
  path: string
  missing?: true
  degree: number
  inDegree: number
  outDegree: number
}

interface PointerPosition {
  x: number
  y: number
}

const DEFAULT_REFERENCE_GRAPH_CONFIG: ReferenceGraphConfig = {
  nodeSize: 5,
  nodeSizeBasis: 'degree',
  linkDistance: 85,
  linkWidth: 0.7,
  labelSize: 10,
  relationLabelSize: 5,
  showRelationLabels: false,
}

const REFERENCE_GRAPH_BACKGROUND = '#F5F5F7'

// 知识图谱通常是上百节点的密集图，zoomToFit 后 globalScale 接近或小于 1；
// 引用图节点很少，同样规则下会因缩放更大而把点径/字号压得过小。这里做固定屏幕像素校正，
// 让两张图在各自自然密度下仍保持相同的可读尺寸。
const REFERENCE_GRAPH_VISUAL_SCALE = 1.3

const truncateLabel = (value: string, max = 28): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value

const colorWithAlpha = (hex: string, alpha: number): string => {
  const normalized = hex.replace('#', '')
  if (normalized.length !== 6) return `rgba(37, 99, 235, ${alpha})`
  const value = Number.parseInt(normalized, 16)
  const red = (value >> 16) & 255
  const green = (value >> 8) & 255
  const blue = value & 255
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`
}

/**
 * 引用图沿用知识图谱的内嵌页骨架：满幅画布、无标题栏、悬浮设置与刷新按钮。
 * 唯一有意的视觉差异是节点保留资产类型色；大小、标签、连线和设置面板均按知识图谱规则绘制。
 */
export const ReferenceGraphView: FC = () => {
  const { t } = useTranslation('reference')
  const nodeDefinitions = useNodeStore((state) => state.nodeDefinitions)
  const resourceFiles = useResourceStore((state) => state.resourceFiles)
  const agentFiles = useAgentStore((state) => state.agentFiles)
  const knowledgeFiles = useKnowledgeStore((state) => state.knowledgeFiles)
  const skillFiles = useSkillStore((state) => state.skillFiles)
  const workflows = useWorkflowStore((state) => state.workflows)

  const {
    visibleKinds,
    showMissing,
    center,
    toggleKind,
    selectAllKinds,
    clearKinds,
    setShowMissing,
    setCenter,
    clearCenter,
    resetFilter,
  } = useReferenceGraphFilterStore()

  const [depth, setDepth] = useState(1)
  const [config, setConfig] = useState<ReferenceGraphConfig>(DEFAULT_REFERENCE_GRAPH_CONFIG)
  const [showSettings, setShowSettings] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeCenterIndex, setActiveCenterIndex] = useState(0)
  const [graph, setGraph] = useState<ReferenceGraphData>({ nodes: [], edges: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [graphSize, setGraphSize] = useState({ width: 0, height: 0 })
  const [hoveredNode, setHoveredNode] = useState<ReferenceVisualNode | null>(null)
  const [hoveredLink, setHoveredLink] = useState<LinkObject<any, any> | null>(null)
  const [pointer, setPointer] = useState<PointerPosition>({ x: 0, y: 0 })

  const graphBoxRef = useRef<HTMLDivElement>(null)
  const searchButtonRef = useRef<HTMLButtonElement>(null)
  const searchPopoverRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchListRef = useRef<HTMLDivElement>(null)
  const graphRef = useRef<ForceGraphMethods<any, any> | undefined>(undefined)
  const requestIdRef = useRef(0)
  const isDraggingRef = useRef(false)
  const fitOnStopRef = useRef(false)

  const assets = useMemo<Record<AssetKind, GraphAssetOption[]>>(() => {
    const make = (kind: AssetKind, items: Array<{ name: string }>) => items
      .map((item) => ({ kind, name: item.name, value: `${kind}/${item.name}` }))
      .sort((a, b) => a.name.localeCompare(b.name))
    return {
      agents: make('agents', agentFiles),
      nodes: make('nodes', nodeDefinitions),
      resources: make('resources', resourceFiles),
      knowledges: make('knowledges', knowledgeFiles.map((item) => ({ name: item.filepath || item.name }))),
      skills: make('skills', skillFiles),
      workflows: make('workflows', workflows),
    }
  }, [agentFiles, knowledgeFiles, nodeDefinitions, resourceFiles, skillFiles, workflows])

  const centerOptions = useMemo(
    () => REFERENCE_KIND_ORDER.flatMap((kind) => assets[kind]),
    [assets],
  )

  const hasSearchKeyword = searchQuery.trim().length > 0

  const filteredCenterOptions = useMemo(
    () => filterCentersByName(centerOptions, searchQuery),
    [centerOptions, searchQuery],
  )

  // 按 kind 分组展示搜索结果；分组顺序沿用构图顺序，组内保持名称升序。
  const groupedCenterOptions = useMemo(
    () => REFERENCE_KIND_ORDER
      .map((kind) => ({ kind, items: filteredCenterOptions.filter((option) => option.kind === kind) }))
      .filter((group) => group.items.length > 0),
    [filteredCenterOptions],
  )

  const centerLabel = useMemo(
    () => (center ? `${getReferenceKindBadge(center.kind).label} · ${center.name}` : t('graph.global')),
    [center],
  )

  const loadGraph = useCallback(async (center?: { kind: AssetKind; name: string }, requestedDepth?: number) => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setError(null)
    setHoveredNode(null)
    setHoveredLink(null)
    try {
      const next = await fetchReferenceGraph(center ? { center, depth: requestedDepth } : undefined)
      if (requestId !== requestIdRef.current) return
      setGraph(next)
      fitOnStopRef.current = true
    } catch (reason) {
      if (requestId !== requestIdRef.current) return
      setError(reason instanceof Error ? reason.message : String(reason))
      setGraph({ nodes: [], edges: [] })
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [])

  // 中心资产变化（搜索选中 / 清除）后重新取数：null 拉全量图，否则拉该中心的子图。
  // 深度变化由 handleDepthChange 单独触发，不在这里重复请求。
  useEffect(() => {
    if (center) {
      void loadGraph(center, depth)
      return
    }
    void loadGraph()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center?.kind, center?.name, loadGraph])

  useEffect(() => {
    const element = graphBoxRef.current
    if (!element) return
    const measure = () => {
      const width = element.clientWidth
      const height = element.clientHeight
      setGraphSize((previous) => (
        previous.width === width && previous.height === height ? previous : { width, height }
      ))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // 过滤只在渲染层进行：中心资产 / 深度仍按完整图计算，这里再把不符合的节点及其相关边剔除。
  const displayGraph = useMemo(
    () => filterReferenceGraph(graph, visibleKinds, showMissing),
    [graph, visibleKinds, showMissing],
  )

  // 过滤条件变化时清掉可能已被隐藏的悬浮目标，避免残留 tooltip。
  useEffect(() => {
    setHoveredNode(null)
    setHoveredLink(null)
  }, [visibleKinds, showMissing])

  const forceGraphData = useMemo(() => {
    const base = toReferenceForceGraphData(displayGraph)
    const inDegree = new Map<string, number>()
    const outDegree = new Map<string, number>()
    displayGraph.edges.forEach((edge) => {
      outDegree.set(edge.from, (outDegree.get(edge.from) ?? 0) + 1)
      inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1)
    })
    return {
      nodes: base.nodes.map((node) => {
        const incoming = inDegree.get(node.id) ?? 0
        const outgoing = outDegree.get(node.id) ?? 0
        return {
          ...node,
          inDegree: incoming,
          outDegree: outgoing,
          degree: incoming + outgoing,
        }
      }) as ReferenceVisualNode[],
      links: base.links,
    }
  }, [displayGraph, graphSize.height, graphSize.width])

  const relatedNodeIds = useMemo(() => {
    if (!hoveredNode) return new Set<string>()
    const related = new Set<string>([hoveredNode.id])
    displayGraph.edges.forEach((edge) => {
      if (edge.from === hoveredNode.id) related.add(edge.to)
      if (edge.to === hoveredNode.id) related.add(edge.from)
    })
    return related
  }, [displayGraph.edges, hoveredNode])

  const relatedLinkKeys = useMemo(() => {
    if (!hoveredNode) return new Set<string>()
    return new Set(
      displayGraph.edges
        .filter((edge) => edge.from === hoveredNode.id || edge.to === hoveredNode.id)
        .map((edge) => `${edge.from}\u0000${edge.to}`),
    )
  }, [displayGraph.edges, hoveredNode])

  const nodeRadius = useCallback((
    node: ReferenceVisualNode,
    globalScale: number,
    emphasized = false,
  ): number => {
    const degreeMultiplier = config.nodeSizeBasis === 'degree'
      ? Math.min(1 + Math.sqrt(node.degree) * 0.3, 3)
      : 1
    const baseSize = (config.nodeSize + (emphasized ? 0.5 : 0)) * degreeMultiplier * REFERENCE_GRAPH_VISUAL_SCALE
    // 引用图通常节点很少，zoomToFit 的缩放会明显高于知识图谱的密集图。
    // 与知识图谱在缩小时的补偿逻辑一致，始终抵消画布缩放，保证点径和标签视觉尺寸稳定。
    return baseSize / globalScale
  }, [config.nodeSize, config.nodeSizeBasis])

  const paintNode = useCallback((node: NodeObject, ctx: CanvasRenderingContext2D, globalScale: number) => {
    const visualNode = node as ReferenceVisualNode
    if (typeof visualNode.x !== 'number' || typeof visualNode.y !== 'number') return

    const isHovered = hoveredNode?.id === visualNode.id
    const isRelated = hoveredNode !== null && relatedNodeIds.has(visualNode.id) && !isHovered
    const isDimmed = hoveredNode !== null && !isHovered && !isRelated
    const badge = getReferenceKindBadge(visualNode.kind)
    const radius = nodeRadius(visualNode, globalScale, isHovered)
    const shadowBlur = Math.min(20, 6 / globalScale)

    ctx.save()
    ctx.shadowColor = isDimmed ? 'transparent' : colorWithAlpha(badge.color, isHovered ? 0.48 : 0.28)
    ctx.shadowBlur = isHovered ? shadowBlur * 2 : shadowBlur * 0.7
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = globalScale < 1 ? 1 / globalScale : 1
    ctx.beginPath()
    ctx.arc(visualNode.x, visualNode.y, radius, 0, 2 * Math.PI)
    ctx.fillStyle = visualNode.missing
      ? 'rgba(255, 59, 48, 0.10)'
      : isDimmed
        ? colorWithAlpha(badge.color, 0.16)
        : badge.color
    ctx.fill()
    if (visualNode.missing) {
      ctx.shadowColor = 'transparent'
      ctx.lineWidth = 1.5 / Math.max(globalScale, 0.4)
      ctx.strokeStyle = '#FF3B30'
      ctx.setLineDash([3 / Math.max(globalScale, 0.4), 2 / Math.max(globalScale, 0.4)])
      ctx.stroke()
      ctx.setLineDash([])
    }
    ctx.restore()

    const labelOpacity = Math.max(0, Math.min(1, (globalScale - 0.3) / 0.4))
    if (labelOpacity <= 0.05) return

    const baseFontSize = config.labelSize * 0.6 * REFERENCE_GRAPH_VISUAL_SCALE
    const visualFontSize = baseFontSize / globalScale
    ctx.font = `400 ${visualFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Sans-Serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillStyle = isDimmed
      ? `rgba(180, 190, 200, ${labelOpacity * 0.18})`
      : visualNode.missing
        ? `rgba(255, 59, 48, ${labelOpacity})`
        : `rgba(55, 65, 81, ${labelOpacity})`
    ctx.fillText(
      truncateLabel(String(visualNode.name || '')),
      visualNode.x,
      visualNode.y + radius + 2 / globalScale,
    )
  }, [config.labelSize, hoveredNode, nodeRadius, relatedNodeIds])

  const paintPointerArea = useCallback((
    node: NodeObject,
    color: string,
    ctx: CanvasRenderingContext2D,
    globalScale: number,
  ) => {
    const visualNode = node as ReferenceVisualNode
    if (typeof visualNode.x !== 'number' || typeof visualNode.y !== 'number') return
    ctx.beginPath()
    ctx.arc(
      visualNode.x,
      visualNode.y,
      nodeRadius(visualNode, globalScale, true) + 2 / Math.max(globalScale, 0.4),
      0,
      2 * Math.PI,
    )
    ctx.fillStyle = color
    ctx.fill()
  }, [nodeRadius])

  const paintLink = useCallback((link: LinkObject<any, any>, ctx: CanvasRenderingContext2D, globalScale: number) => {
    const source = link.source as ReferenceVisualNode
    const target = link.target as ReferenceVisualNode
    if (typeof source?.x !== 'number' || typeof source?.y !== 'number') return
    if (typeof target?.x !== 'number' || typeof target?.y !== 'number') return

    const linkKey = `${String(source.id)}\u0000${String(target.id)}`
    const isHoveredLink = hoveredLink === link
    const isRelatedLink = hoveredNode !== null
      ? relatedLinkKeys.has(linkKey)
      : hoveredLink === null || isHoveredLink
    const isDimmed = !isHoveredLink && !isRelatedLink

    const dx = target.x - source.x
    const dy = target.y - source.y
    const distance = Math.sqrt(dx * dx + dy * dy)
    if (distance < 1) return

    const sourceRadius = nodeRadius(source, globalScale, hoveredNode?.id === source.id)
    const targetRadius = nodeRadius(target, globalScale, hoveredNode?.id === target.id)
    const unitX = dx / distance
    const unitY = dy / distance
    const startX = source.x + unitX * sourceRadius
    const startY = source.y + unitY * sourceRadius
    const endX = target.x - unitX * (targetRadius + 1 / Math.max(globalScale, 0.4))
    const endY = target.y - unitY * (targetRadius + 1 / Math.max(globalScale, 0.4))
    const visualLinkWidth = (config.linkWidth / globalScale) * (isDimmed ? 0.8 : 1)

    ctx.save()
    ctx.beginPath()
    ctx.moveTo(startX, startY)
    ctx.lineTo(endX, endY)
    ctx.strokeStyle = isHoveredLink
      ? 'rgba(77, 171, 247, 0.92)'
      : isDimmed
        ? 'rgba(200, 210, 220, 0.18)'
        : 'rgba(156, 163, 175, 0.48)'
    ctx.lineWidth = visualLinkWidth
    ctx.lineCap = 'round'
    ctx.stroke()

    const arrowSize = visualLinkWidth * 4
    const angle = Math.atan2(dy, dx)
    ctx.translate(target.x, target.y)
    ctx.rotate(angle)
    ctx.beginPath()
    ctx.moveTo(-targetRadius - 1 / Math.max(globalScale, 0.4), 0)
    ctx.lineTo(-targetRadius - arrowSize - 1 / Math.max(globalScale, 0.4), -arrowSize / 2)
    ctx.moveTo(-targetRadius - 1 / Math.max(globalScale, 0.4), 0)
    ctx.lineTo(-targetRadius - arrowSize - 1 / Math.max(globalScale, 0.4), arrowSize / 2)
    ctx.strokeStyle = isHoveredLink
      ? 'rgba(77, 171, 247, 0.92)'
      : isDimmed
        ? 'rgba(200, 210, 220, 0.18)'
        : 'rgba(156, 163, 175, 0.55)'
    ctx.stroke()
    ctx.restore()

    const hoveredOutgoing = hoveredNode?.id === source.id
    const showRelationLabel = Boolean(link.relation) && (
      config.showRelationLabels || hoveredOutgoing || isHoveredLink
    )
    if (!showRelationLabel || typeof link.relation !== 'string') return

    const midX = (startX + endX) / 2
    const midY = (startY + endY) / 2
    const baseFontSize = config.relationLabelSize
    const visualFontSize = baseFontSize / globalScale
    ctx.font = `400 ${visualFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Sans-Serif`
    const text = truncateLabel(link.relation, 20)
    const textWidth = ctx.measureText(text).width
    const paddingX = 3 / Math.max(globalScale, 0.5)
    const paddingY = 2 / Math.max(globalScale, 0.5)
    ctx.fillStyle = (hoveredOutgoing || isHoveredLink)
      ? 'rgba(227, 244, 255, 0.94)'
      : 'rgba(255, 255, 255, 0.92)'
    ctx.beginPath()
    ctx.roundRect(
      midX - textWidth / 2 - paddingX,
      midY - visualFontSize - paddingY,
      textWidth + paddingX * 2,
      visualFontSize + paddingY * 2,
      2 / Math.max(globalScale, 0.5),
    )
    ctx.fill()
    ctx.fillStyle = (hoveredOutgoing || isHoveredLink)
      ? 'rgba(51, 154, 240, 0.95)'
      : 'rgba(107, 114, 128, 0.82)'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.fillText(text, midX, midY)
  }, [
    config.linkWidth,
    config.relationLabelSize,
    config.showRelationLabels,
    hoveredLink,
    hoveredNode,
    nodeRadius,
    relatedLinkKeys,
  ])

  useEffect(() => {
    if (displayGraph.nodes.length === 0 || graphSize.width === 0 || graphSize.height === 0) return
    const timer = window.setTimeout(() => {
      const forceGraph = graphRef.current
      if (!forceGraph) return
      fitOnStopRef.current = true
      const linkForce = forceGraph.d3Force('link')
      if (linkForce) linkForce.distance(config.linkDistance)
      const chargeForce = forceGraph.d3Force('charge')
      if (chargeForce) chargeForce.strength(-55)
      forceGraph.d3ReheatSimulation()
    }, 80)
    // 容器尺寸变化会重建 canvas；等力导向稳定后再瞬移适配一次，避免在初始坐标上过早取景。
    const fitTimer = window.setTimeout(() => {
      graphRef.current?.zoomToFit(0, 80)
    }, 2500)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(fitTimer)
    }
  }, [config.linkDistance, displayGraph, graphSize.height, graphSize.width])

  const selectCenter = useCallback((next: ReferenceGraphCenter) => {
    setCenter(next)
    setShowSearch(false)
  }, [setCenter])

  const handleDepthChange = (nextDepth: number) => {
    const normalized = Math.min(3, Math.max(1, nextDepth))
    setDepth(normalized)
    if (!center) return
    void loadGraph(center, normalized)
  }

  const refreshGraph = () => {
    setHoveredNode(null)
    setHoveredLink(null)
    if (center) {
      void loadGraph(center, depth)
      return
    }
    void loadGraph()
  }

  const resetSettings = () => {
    setConfig(DEFAULT_REFERENCE_GRAPH_CONFIG)
    resetFilter()
    setDepth(1)
  }

  // 搜索浮层：点外部关闭、打开时聚焦输入框、查询变化时回到第一条结果。
  useEffect(() => {
    if (!showSearch) return
    // capture 阶段监听：画布（ForceGraph）会拦截并 stopPropagation 自己的指针事件，
    // 冒泡阶段收不到点击，浮层就关不掉。
    const handlePointerDown = (event: Event) => {
      const target = event.target as Node | null
      if (!target) return
      if (searchPopoverRef.current?.contains(target)) return
      if (searchButtonRef.current?.contains(target)) return
      setShowSearch(false)
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => document.removeEventListener('pointerdown', handlePointerDown, true)
  }, [showSearch])

  useEffect(() => {
    if (!showSearch) {
      setSearchQuery('')
      setActiveCenterIndex(0)
      return
    }
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [showSearch])

  useEffect(() => {
    setActiveCenterIndex(0)
  }, [searchQuery])

  useEffect(() => {
    if (!showSearch) return
    const element = searchListRef.current?.querySelector(`[data-center-index="${activeCenterIndex}"]`)
    element?.scrollIntoView({ block: 'nearest' })
  }, [activeCenterIndex, showSearch])

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // 只有存在匹配结果时才允许上下选择与回车确认。
    if (event.key !== 'Escape' && filteredCenterOptions.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveCenterIndex((previous) => Math.min(previous + 1, Math.max(filteredCenterOptions.length - 1, 0)))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveCenterIndex((previous) => Math.max(previous - 1, 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const target = filteredCenterOptions[activeCenterIndex]
      if (!target) return
      selectCenter({ kind: target.kind, name: target.name })
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setShowSearch(false)
      searchButtonRef.current?.focus()
    }
  }

  const updateConfig = <K extends keyof ReferenceGraphConfig>(key: K, value: ReferenceGraphConfig[K]) => {
    setConfig((previous) => ({ ...previous, [key]: value }))
  }

  const handlePointerMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    const rect = graphBoxRef.current?.getBoundingClientRect()
    if (!rect) return
    setPointer({ x: event.clientX - rect.left, y: event.clientY - rect.top })
  }

  const hoveredNodeDetails = useMemo(() => {
    if (!hoveredNode) return null
    const outgoing = displayGraph.edges.filter((edge) => edge.from === hoveredNode.id)
    const incoming = displayGraph.edges.filter((edge) => edge.to === hoveredNode.id)
    const nameById = new Map(displayGraph.nodes.map((node) => [`${node.kind}/${node.name}`, node.name]))
    return { outgoing, incoming, nameById }
  }, [displayGraph.edges, displayGraph.nodes, hoveredNode])

  const tooltipWidth = 268
  const tooltipLeft = Math.max(12, Math.min(pointer.x + 16, Math.max(12, graphSize.width - tooltipWidth - 12)))
  const tooltipTop = Math.max(12, Math.min(pointer.y + 16, Math.max(12, graphSize.height - 178)))

  return (
    <div className="w-full h-full bg-white overflow-hidden flex flex-col relative">
      <div
        ref={graphBoxRef}
        className="flex-1 relative bg-gradient-to-br from-gray-50 to-gray-100 overflow-hidden"
        onMouseMove={handlePointerMove}
      >
        {loading ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-gradient-to-br from-gray-50/90 to-gray-100/90 text-sm text-gray-500">
            <Loader2 size={18} className="mr-2 animate-spin" />
            {t('graph.loading')}
          </div>
        ) : error ? (
          <div className="absolute inset-0 flex items-center justify-center px-8">
            <div className="flex max-w-lg items-start gap-2 rounded-xl border border-red-200 bg-white/90 px-4 py-3 text-sm text-red-600 shadow-sm">
              <AlertCircle size={17} className="mt-0.5 shrink-0" />
              <span className="break-all">{error}</span>
            </div>
          </div>
        ) : graph.nodes.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center">
              <Network size={48} className="text-gray-300 mx-auto mb-4" />
              <p className="text-gray-500">{t('graph.emptyAll')}</p>
              <p className="text-sm text-gray-400 mt-1">
                {center ? t('graph.centerNoRefs') : t('graph.willShow')}
              </p>
            </div>
          </div>
        ) : displayGraph.nodes.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center">
              <Network size={48} className="text-gray-300 mx-auto mb-4" />
              <p className="text-gray-500">{t('graph.noNodes')}</p>
            </div>
          </div>
        ) : (
          graphSize.width > 0 && graphSize.height > 0 && (
            <ForceGraph2D
              key={`${graphSize.width}x${graphSize.height}`}
              ref={graphRef}
              width={graphSize.width}
              height={graphSize.height}
              graphData={forceGraphData as any}
              backgroundColor={REFERENCE_GRAPH_BACKGROUND}
              nodeCanvasObject={paintNode}
              nodePointerAreaPaint={paintPointerArea}
              linkCanvasObject={paintLink}
              linkWidth={config.linkWidth}
              linkDirectionalArrowLength={0}
              nodeRelSize={config.nodeSize}
              nodeLabel={() => ''}
              onNodeHover={(node) => {
                if (isDraggingRef.current) return
                setHoveredNode(node ? (node as ReferenceVisualNode) : null)
                if (node) setHoveredLink(null)
              }}
              onLinkHover={(link) => {
                if (isDraggingRef.current) return
                setHoveredLink(link ?? null)
                if (link) setHoveredNode(null)
              }}
              onNodeClick={(node: ReferenceVisualNode) => {
                if (!node.missing) openAssetDetail(node.kind, node.name)
              }}
              onNodeDrag={(node) => {
                isDraggingRef.current = true
                setHoveredNode(node as ReferenceVisualNode)
                setHoveredLink(null)
              }}
              onNodeDragEnd={() => {
                isDraggingRef.current = false
                setHoveredNode(null)
              }}
              onBackgroundClick={() => setShowSettings(false)}
              onEngineStop={() => {
                if (!fitOnStopRef.current) return
                fitOnStopRef.current = false
                // 瞬移而不是补间，避免引擎停止后缩放补间只在旧画布上叠绘留下重影。
                graphRef.current?.zoomToFit(0, 80)
              }}
              d3AlphaDecay={0.02}
              d3VelocityDecay={0.3}
              warmupTicks={100}
              cooldownTicks={120}
              minZoom={0.15}
              maxZoom={6}
              enableZoomInteraction
              enablePanInteraction
              enableNodeDrag
            />
          )
        )}

        {hoveredNode && hoveredNodeDetails && !showSettings && (
          <div
            className="pointer-events-none absolute z-20 rounded-xl border border-gray-200 bg-white/95 p-3 shadow-xl backdrop-blur-sm"
            style={{ left: tooltipLeft, top: tooltipTop, width: tooltipWidth }}
          >
            <div className="flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: getReferenceKindBadge(hoveredNode.kind).color }}
              />
              <span className="text-xs text-gray-500">{getReferenceKindBadge(hoveredNode.kind).label}</span>
              {hoveredNode.missing && (
                <span className="ml-auto rounded bg-red-50 px-1.5 py-0.5 text-[10px] text-red-600">{t('graph.missingTarget')}</span>
              )}
            </div>
            <div className="mt-1 truncate text-sm font-medium text-gray-800">{hoveredNode.name}</div>
            <div className="mt-1 truncate text-[11px] text-gray-400">{hoveredNode.path}</div>
            <div className="mt-2 text-xs text-gray-500">
              {t('graph.incomingOutgoing', { in: hoveredNodeDetails.incoming.length, out: hoveredNodeDetails.outgoing.length })}
            </div>
            {hoveredNodeDetails.outgoing.length > 0 && (
              <div className="mt-2 space-y-1 border-t border-gray-100 pt-2">
                {hoveredNodeDetails.outgoing.slice(0, 4).map((edge, index) => (
                  <div key={`${edge.to}-${index}`} className="flex min-w-0 items-center gap-1.5 text-[11px]">
                    <span className="shrink-0 text-gray-400">{edge.relation || t('graph.reference')}</span>
                    <span className="text-gray-300">→</span>
                    <span className="truncate text-gray-600">{hoveredNodeDetails.nameById.get(edge.to) || edge.to}</span>
                  </div>
                ))}
                {hoveredNodeDetails.outgoing.length > 4 && (
                  <div className="text-[11px] text-gray-400">{t('graph.moreRefs', { count: hoveredNodeDetails.outgoing.length - 4 })}</div>
                )}
              </div>
            )}
          </div>
        )}

        {hoveredLink && !showSettings && (
          <div
            className="pointer-events-none absolute z-20 rounded-xl border border-gray-200 bg-white/95 p-3 shadow-xl backdrop-blur-sm"
            style={{ left: tooltipLeft, top: tooltipTop, width: tooltipWidth }}
          >
            <div className="text-xs text-gray-500">{t('graph.relations')}</div>
            <div className="mt-1 text-sm font-medium text-gray-800">{hoveredLink.relation || t('graph.reference')}</div>
            <div className="mt-2 flex items-center gap-1.5 text-xs text-gray-600">
              <span className="truncate">{(hoveredLink.source as ReferenceVisualNode).name}</span>
              <span className="shrink-0 text-gray-300">→</span>
              <span className="truncate">{(hoveredLink.target as ReferenceVisualNode).name}</span>
            </div>
          </div>
        )}
      </div>

      <AnimatePresence>
        {!showSettings && (
          <motion.div
            key="reference-graph-controls"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={{ duration: 0.15 }}
            className="absolute top-4 right-4 z-30 flex items-center gap-2"
          >
            <div className="relative">
              <button
                ref={searchButtonRef}
                onClick={() => {
                  setHoveredNode(null)
                  setHoveredLink(null)
                  setShowSearch((previous) => !previous)
                }}
                title={t('graph.searchCenter')}
                aria-label={t('graph.searchCenter')}
                aria-expanded={showSearch}
                className={`w-10 h-10 rounded-lg border border-gray-200 shadow-md flex items-center justify-center transition-colors ${
                  showSearch
                    ? 'bg-gray-100 text-gray-700'
                    : 'bg-white text-gray-500 hover:bg-gray-50 hover:text-gray-700'
                }`}
              >
                <Search size={16} strokeWidth={2} />
              </button>
              <AnimatePresence>
                {showSearch && (
                  <motion.div
                    ref={searchPopoverRef}
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    className="absolute top-full right-0 z-40 mt-2 w-72 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-lg"
                  >
                    <div className="border-b border-gray-100 p-2">
                      <input
                        ref={searchInputRef}
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        onKeyDown={handleSearchKeyDown}
                        placeholder={t('graph.searchName')}
                        aria-label={t('graph.searchName')}
                        className="w-full rounded-lg border border-gray-200 px-2.5 py-1.5 text-sm text-gray-700 outline-none transition-colors placeholder:text-gray-400 focus:border-blue-400"
                      />
                    </div>
                    <div ref={searchListRef} className="max-h-72 overflow-y-auto p-1">
                      {!hasSearchKeyword ? (
                        <div className="px-2 py-6 text-center text-xs text-gray-400">{t('graph.typeToSearch')}</div>
                      ) : groupedCenterOptions.length === 0 ? (
                        <div className="px-2 py-6 text-center text-xs text-gray-400">{t('graph.noMatch')}</div>
                      ) : groupedCenterOptions.map((group) => {
                        const groupStart = filteredCenterOptions.indexOf(group.items[0])
                        return (
                          <div key={group.kind}>
                            <div className="px-2 pb-1 pt-2 text-[11px] text-gray-400">
                              {getReferenceKindBadge(group.kind).label}
                            </div>
                            {group.items.map((option, index) => {
                              const optionIndex = groupStart + index
                              const active = optionIndex === activeCenterIndex
                              return (
                                <button
                                  key={option.value}
                                  data-center-index={optionIndex}
                                  type="button"
                                  onMouseEnter={() => setActiveCenterIndex(optionIndex)}
                                  onClick={() => selectCenter({ kind: option.kind, name: option.name })}
                                  className={`flex w-full items-center rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                                    active ? 'bg-gray-100 text-gray-800' : 'text-gray-600 hover:bg-gray-50'
                                  }`}
                                >
                                  <span
                                    className="mr-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                                    style={{ backgroundColor: getReferenceKindBadge(option.kind).color }}
                                  />
                                  <span className="truncate">
                                    {getReferenceKindBadge(option.kind).label} ·{' '}
                                    {splitByQuery(option.name, searchQuery).map((segment, segmentIndex) => (
                                      segment.match ? (
                                        <mark
                                          key={segmentIndex}
                                          className="rounded-[3px] bg-[#FFF1B8] px-0.5 text-macos-text"
                                        >
                                          {segment.text}
                                        </mark>
                                      ) : (
                                        <span key={segmentIndex}>{segment.text}</span>
                                      )
                                    ))}
                                  </span>
                                </button>
                              )
                            })}
                          </div>
                        )
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <button
              onClick={refreshGraph}
              title={t('graph.refresh')}
              className="w-10 h-10 bg-white rounded-lg border border-gray-200 shadow-md flex items-center justify-center text-gray-500 hover:bg-gray-50 hover:text-gray-700 transition-colors"
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              onClick={() => {
                setHoveredNode(null)
                setHoveredLink(null)
                setShowSearch(false)
                setShowSettings(true)
              }}
              title={t('graph.graphSettings')}
              className="w-10 h-10 bg-white rounded-lg border border-gray-200 shadow-md flex items-center justify-center text-gray-500 hover:bg-gray-50 hover:text-gray-700 transition-colors"
            >
              <Settings size={16} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showSettings && (
          <motion.div
            initial={{ x: 300, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 300, opacity: 0 }}
            transition={{ type: 'spring', damping: 25, stiffness: 300 }}
            className="absolute top-4 right-4 w-64 bg-white shadow-lg border border-gray-200 z-30 overflow-hidden rounded-xl"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
              <span className="text-xs font-medium text-gray-500">{t('graph.graphSettings')}</span>
              <button
                onClick={() => setShowSettings(false)}
                className="p-1 rounded-lg hover:bg-gray-100 transition-colors"
                title={t('graph.closeSettings')}
              >
                <X size={14} className="text-gray-400" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="shrink-0 text-xs text-gray-500">{t('graph.center')}</span>
                {center ? (
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="max-w-[9rem] truncate text-xs text-gray-600" title={centerLabel}>
                      {centerLabel}
                    </span>
                    <button
                      onClick={clearCenter}
                      className="shrink-0 text-xs text-blue-500 transition-colors hover:text-blue-600"
                      title={t('graph.clearCenter')}
                    >
                      {t('graph.clear')}
                    </button>
                  </span>
                ) : (
                  <span className="text-xs text-gray-400">{t('graph.global')}</span>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500">{t('graph.depth')}</span>
                  <span className="text-sm font-medium text-blue-500">{depth}</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="3"
                  step="1"
                  value={depth}
                  disabled={!center || loading}
                  onChange={(event) => handleDepthChange(Number(event.target.value))}
                  className="w-full h-1.5 bg-blue-100 rounded-lg appearance-none cursor-pointer accent-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
                />
              </div>

              <div className="border-t border-gray-100" />

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500">{t('graph.showTypes')}</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={selectAllKinds}
                      className="text-xs text-blue-500 transition-colors hover:text-blue-600"
                      title={t('graph.selectAll')}
                    >
                      {t('graph.selectAll')}
                    </button>
                    <button
                      onClick={clearKinds}
                      className="text-xs text-blue-500 transition-colors hover:text-blue-600"
                      title={t('graph.clearAll')}
                    >
                      {t('graph.clearAll')}
                    </button>
                  </div>
                </div>
                <div>
                  {REFERENCE_FILTER_KIND_ORDER.map((kind) => {
                    const enabled = visibleKinds.includes(kind)
                    return (
                      <div key={kind} className="flex h-7 items-center justify-between">
                        <span className="text-sm text-gray-600">{getReferenceKindBadge(kind).label}</span>
                        <button
                          onClick={() => toggleKind(kind)}
                          role="switch"
                          aria-checked={enabled}
                          title={t('graph.showKind', { kind: getReferenceKindBadge(kind).label })}
                          className={`relative h-5 w-10 rounded-full transition-colors ${
                            enabled ? 'bg-blue-500' : 'bg-gray-200'
                          }`}
                        >
                          <span
                            className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                              enabled ? 'translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>

              <div className="flex h-7 items-center justify-between">
                <span className="text-xs text-gray-500">{t('graph.showMissing')}</span>
                <button
                  onClick={() => setShowMissing(!showMissing)}
                  role="switch"
                  aria-checked={showMissing}
                  title={t('graph.showMissing')}
                  className={`relative h-5 w-10 rounded-full transition-colors ${
                    showMissing ? 'bg-blue-500' : 'bg-gray-200'
                  }`}
                >
                  <span
                    className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                      showMissing ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="space-y-2">
                <span className="text-xs text-gray-500">{t('graph.sizeBy')}</span>
                <Dropdown
                  value={config.nodeSizeBasis}
                  options={[
                    { value: 'degree', label: t('graph.byDegree') },
                    { value: 'fixed', label: t('graph.fixedSize') },
                  ]}
                  onChange={(value) => updateConfig('nodeSizeBasis', value as NodeSizeBasis)}
                  className="w-full"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500">{t('graph.nodeSize')}</span>
                  <span className="text-sm font-medium text-blue-500">{config.nodeSize}</span>
                </div>
                <input
                  type="range"
                  min="3"
                  max="10"
                  step="0.5"
                  value={config.nodeSize}
                  onChange={(event) => updateConfig('nodeSize', Number(event.target.value))}
                  className="w-full h-1.5 bg-blue-100 rounded-lg appearance-none cursor-pointer accent-blue-500"
                />
              </div>

              <div className="flex h-7 items-center justify-between">
                <span className="text-xs text-gray-500">{t('graph.showRelationLabel')}</span>
                <button
                  onClick={() => updateConfig('showRelationLabels', !config.showRelationLabels)}
                  role="switch"
                  aria-checked={config.showRelationLabels}
                  title={t('graph.showRelationLabel')}
                  className={`relative h-5 w-10 rounded-full transition-colors ${
                    config.showRelationLabels ? 'bg-blue-500' : 'bg-gray-200'
                  }`}
                >
                  <div
                    className={`absolute top-0.5 left-0.5 h-4 w-4 bg-white rounded-full shadow transition-transform ${
                      config.showRelationLabels ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="border-t border-gray-100" />

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500">{t('graph.linkLength')}</span>
                  <span className="text-sm font-medium text-blue-500">{config.linkDistance}</span>
                </div>
                <input
                  type="range"
                  min="40"
                  max="180"
                  step="5"
                  value={config.linkDistance}
                  onChange={(event) => updateConfig('linkDistance', Number(event.target.value))}
                  className="w-full h-1.5 bg-blue-100 rounded-lg appearance-none cursor-pointer accent-blue-500"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500">{t('graph.labelSize')}</span>
                  <span className="text-sm font-medium text-blue-500">{config.labelSize}</span>
                </div>
                <input
                  type="range"
                  min="4"
                  max="10"
                  step="1"
                  value={config.labelSize}
                  onChange={(event) => updateConfig('labelSize', Number(event.target.value))}
                  className="w-full h-1.5 bg-blue-100 rounded-lg appearance-none cursor-pointer accent-blue-500"
                />
              </div>

              <div className="pt-1 border-t border-gray-100">
                <button
                  onClick={resetSettings}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm text-gray-500 hover:text-gray-700 hover:bg-gray-50 rounded-lg transition-colors"
                >
                  <RotateCcw size={14} />
                  {t('graph.reset')}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
