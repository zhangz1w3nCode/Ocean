import type { FC } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from 'react-force-graph-2d'
import { AlertCircle, Crosshair, Loader2, Network, RefreshCw } from 'lucide-react'
import type { AssetKind, ReferenceGraphData } from '../../types'
import { useAgentStore } from '../../stores/agentStore'
import { useKnowledgeStore } from '../../stores/knowledgeStore'
import { useNodeStore } from '../../stores/nodeStore'
import { useResourceStore } from '../../stores/resourceStore'
import { useSkillStore } from '../../stores/skillStore'
import { useWorkflowStore } from '../../stores/workflowStore'
import { fetchReferenceGraph } from '../../utils/referenceApi'
import { openAssetDetail } from '../../utils/assetNavigation'
import { Button } from '../ui'
import {
  REFERENCE_KIND_ORDER,
  getReferenceKindBadge,
  toReferenceForceGraphData,
} from './referenceGraphModel'

type ViewMode = 'global' | 'centered'

interface GraphAssetOption {
  kind: AssetKind
  name: string
  value: string
}

const truncateLabel = (value: string, max = 28): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value

/**
 * ForceGraph2D 用 Canvas API 直接绘制，无法使用 Tailwind class。
 * 这里集中维护绘制色，取值与 tailwind.config.ts 的 macos-* 令牌一致，
 * 类型色仍由 getReferenceKindBadge 提供（与 WikiLink 同一套配色）。
 */
const GRAPH_CANVAS_COLORS = {
  background: '#FFFFFF',
  link: '#E5E5E5',
  arrow: '#C7C7CC',
  text: '#1D1D1F',
  textTertiary: '#8E8E93',
  error: '#FF3B30',
  errorFill: 'rgba(255, 59, 48, 0.10)',
  labelBackdrop: 'rgba(255, 255, 255, 0.92)',
} as const

export const ReferenceGraphView: FC = () => {
  const nodeDefinitions = useNodeStore((state) => state.nodeDefinitions)
  const resourceFiles = useResourceStore((state) => state.resourceFiles)
  const agentFiles = useAgentStore((state) => state.agentFiles)
  const knowledgeFiles = useKnowledgeStore((state) => state.knowledgeFiles)
  const skillFiles = useSkillStore((state) => state.skillFiles)
  const workflows = useWorkflowStore((state) => state.workflows)

  const [viewMode, setViewMode] = useState<ViewMode>('global')
  const [centerValue, setCenterValue] = useState('')
  const [depth, setDepth] = useState(1)
  const [graph, setGraph] = useState<ReferenceGraphData>({ nodes: [], edges: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [graphSize, setGraphSize] = useState({ width: 0, height: 0 })
  const graphBoxRef = useRef<HTMLDivElement>(null)
  const graphRef = useRef<ForceGraphMethods<any, any> | undefined>(undefined)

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

  const optionCount = REFERENCE_KIND_ORDER.reduce((sum, kind) => sum + assets[kind].length, 0)

  const loadGraph = useCallback(async (center?: { kind: AssetKind; name: string }, requestedDepth?: number) => {
    setLoading(true)
    setError(null)
    try {
      const next = await fetchReferenceGraph(center ? { center, depth: requestedDepth } : undefined)
      setGraph(next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setGraph({ nodes: [], edges: [] })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadGraph()
  }, [loadGraph])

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

  const forceGraphData = useMemo(() => toReferenceForceGraphData(graph), [graph])

  const paintNode = useCallback((node: NodeObject<any>, ctx: CanvasRenderingContext2D, globalScale: number) => {
    if (typeof node.x !== 'number' || typeof node.y !== 'number') return
    const badge = getReferenceKindBadge(node.kind as AssetKind)
    const radius = (node.missing ? 5 : 6) / globalScale
    ctx.beginPath()
    ctx.arc(node.x, node.y, radius, 0, Math.PI * 2)
    ctx.fillStyle = node.missing ? GRAPH_CANVAS_COLORS.errorFill : badge.color
    ctx.fill()
    ctx.lineWidth = 1.5 / globalScale
    ctx.strokeStyle = node.missing ? GRAPH_CANVAS_COLORS.error : GRAPH_CANVAS_COLORS.background
    if (node.missing) ctx.setLineDash([3 / globalScale, 2 / globalScale])
    ctx.stroke()
    ctx.setLineDash([])

    const fontSize = 12 / globalScale
    const label = truncateLabel(String(node.name || ''))
    ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
    const textWidth = ctx.measureText(label).width
    const paddingX = 3 / globalScale
    // 标签整体落在节点下方，避免白色底衬盖住类型色点。
    const labelY = node.y + radius + fontSize + 4 / globalScale
    ctx.fillStyle = GRAPH_CANVAS_COLORS.labelBackdrop
    ctx.fillRect(
      node.x - textWidth / 2 - paddingX,
      labelY - fontSize,
      textWidth + paddingX * 2,
      fontSize + 2 / globalScale,
    )
    ctx.fillStyle = GRAPH_CANVAS_COLORS.text
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.fillText(label, node.x, labelY)
  }, [])

  const paintPointerArea = useCallback((node: NodeObject<any>, color: string, ctx: CanvasRenderingContext2D, globalScale: number) => {
    if (typeof node.x !== 'number' || typeof node.y !== 'number') return
    ctx.beginPath()
    ctx.arc(node.x, node.y, (node.missing ? 8 : 9) / globalScale, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
  }, [])

  const paintLinkLabel = useCallback((link: LinkObject<any, any>, ctx: CanvasRenderingContext2D, globalScale: number) => {
    if (!link.relation) return
    const source = link.source as NodeObject<any>
    const target = link.target as NodeObject<any>
    if (typeof source?.x !== 'number' || typeof source?.y !== 'number') return
    if (typeof target?.x !== 'number' || typeof target?.y !== 'number') return
    const x = (source.x + target.x) / 2
    const y = (source.y + target.y) / 2
    const fontSize = 11 / globalScale
    ctx.font = `400 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
    const text = truncateLabel(String(link.relation), 20)
    const width = ctx.measureText(text).width
    ctx.fillStyle = GRAPH_CANVAS_COLORS.labelBackdrop
    ctx.fillRect(x - width / 2 - 2 / globalScale, y - fontSize, width + 4 / globalScale, fontSize + 2 / globalScale)
    ctx.fillStyle = GRAPH_CANVAS_COLORS.textTertiary
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.fillText(text, x, y)
  }, [])

  const applyCentered = () => {
    const slash = centerValue.indexOf('/')
    if (slash <= 0) return
    const kind = centerValue.slice(0, slash) as AssetKind
    const name = centerValue.slice(slash + 1)
    if (!REFERENCE_KIND_ORDER.includes(kind) || !name) return
    void loadGraph({ kind, name }, Math.max(1, Number(depth) || 1))
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="border-b border-macos-border px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-macos-text">引用图</h2>
            <p className="mt-1 text-[13px] text-macos-text-secondary">读取线上已通过版本，不包含待审改动</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setViewMode('global')
                void loadGraph()
              }}
              disabled={loading}
            >
              <Network size={14} className="mr-1.5" />
              全局视图
            </Button>
            <Button
              variant={viewMode === 'centered' ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => setViewMode('centered')}
              disabled={loading || optionCount === 0}
            >
              <Crosshair size={14} className="mr-1.5" />
              以资产为中心
            </Button>
            <button
              type="button"
              onClick={() => {
                if (viewMode === 'centered' && centerValue) applyCentered()
                else void loadGraph()
              }}
              disabled={loading}
              className="rounded-lg p-2 text-macos-text-secondary transition-colors hover:bg-macos-bg hover:text-macos-text disabled:cursor-not-allowed disabled:opacity-50"
              title="刷新引用图"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {viewMode === 'centered' && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <select
              value={centerValue}
              onChange={(event) => setCenterValue(event.target.value)}
              className="h-9 min-w-[280px] max-w-xl rounded-lg border border-macos-border bg-macos-card px-3 text-sm text-macos-text outline-none hover:border-macos-text-tertiary focus:border-macos-accent"
            >
              <option value="">选择中心资产</option>
              {REFERENCE_KIND_ORDER.map((kind) => assets[kind].length > 0 && (
                <optgroup key={kind} label={getReferenceKindBadge(kind).label}>
                  {assets[kind].map((asset) => (
                    <option key={asset.value} value={asset.value}>{asset.name}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <label className="flex h-9 items-center gap-2 rounded-lg border border-macos-border bg-macos-card px-3 text-sm text-macos-text-secondary">
              深度
              <input
                type="number"
                min={1}
                max={10}
                value={depth}
                onChange={(event) => setDepth(Math.min(10, Math.max(1, Number(event.target.value) || 1)))}
                className="w-12 border-0 bg-transparent text-center text-sm text-macos-text outline-none"
              />
            </label>
            <Button variant="outline" size="sm" onClick={applyCentered} disabled={!centerValue || loading}>查看</Button>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          {REFERENCE_KIND_ORDER.map((kind) => {
            const badge = getReferenceKindBadge(kind)
            return (
              <span key={kind} className="inline-flex items-center gap-1.5 text-xs text-macos-text-secondary">
                <span className="h-3 w-3 rounded-full" style={{ backgroundColor: badge.color }} />
                {badge.label}
              </span>
            )
          })}
          <span className="inline-flex items-center gap-1.5 text-xs text-macos-text-secondary">
            <span
              className="h-3 w-3 rounded-full border border-dashed border-macos-error"
              style={{ backgroundColor: GRAPH_CANVAS_COLORS.errorFill }}
            />
            缺失目标
          </span>
          <span className="ml-auto text-xs text-macos-text-tertiary">
            {graph.nodes.length} 个节点 · {graph.edges.length} 条引用
          </span>
        </div>
      </div>

      <div ref={graphBoxRef} className="relative min-h-0 flex-1 overflow-hidden bg-macos-card">
        {loading ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-macos-card/80 text-sm text-macos-text-secondary">
            <Loader2 size={18} className="mr-2 animate-spin" />
            正在读取引用图
          </div>
        ) : error ? (
          <div className="absolute inset-0 flex items-center justify-center px-8">
            <div className="flex max-w-lg items-start gap-2 rounded-macos border border-macos-error/30 bg-macos-error/10 px-4 py-3 text-sm text-macos-error">
              <AlertCircle size={17} className="mt-0.5 shrink-0" />
              <span className="break-all">{error}</span>
            </div>
          </div>
        ) : graph.nodes.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-macos-bg">
              <Network size={32} className="text-macos-text-tertiary" />
            </div>
            <p className="mt-4 text-sm text-macos-text-secondary">暂无引用数据</p>
            <p className="mt-1 text-xs text-macos-text-tertiary">
              {viewMode === 'centered' ? '该中心在已通过版本中没有引用关系' : '资产之间产生引用后会显示在这里'}
            </p>
          </div>
        ) : (
          graphSize.width > 0 && graphSize.height > 0 && (
            <ForceGraph2D
              ref={graphRef}
              width={graphSize.width}
              height={graphSize.height}
              graphData={forceGraphData as any}
              backgroundColor={GRAPH_CANVAS_COLORS.background}
              nodeCanvasObject={paintNode}
              nodePointerAreaPaint={paintPointerArea}
              linkCanvasObjectMode={() => 'after'}
              linkCanvasObject={paintLinkLabel}
              linkColor={() => GRAPH_CANVAS_COLORS.link}
              linkWidth={1}
              linkDirectionalArrowLength={4}
              linkDirectionalArrowRelPos={1}
              linkDirectionalArrowColor={() => GRAPH_CANVAS_COLORS.arrow}
              nodeLabel={(node: any) => `${getReferenceKindBadge(node.kind).label} · ${node.name}${node.missing ? '（缺失）' : ''}`}
              onNodeClick={(node: any) => {
                if (!node.missing) openAssetDetail(node.kind, node.name)
              }}
              onEngineStop={() => graphRef.current?.zoomToFit(350, 56)}
              warmupTicks={80}
              cooldownTicks={120}
              d3AlphaDecay={0.025}
              d3VelocityDecay={0.32}
              minZoom={0.15}
              maxZoom={6}
              enableNodeDrag
            />
          )
        )}
      </div>
    </div>
  )
}
