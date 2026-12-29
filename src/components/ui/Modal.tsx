import type { FC, ReactNode } from 'react'
import { useState, useRef, useEffect, useCallback, useLayoutEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X } from 'lucide-react'

interface ModalProps {
  isOpen: boolean
  onClose: () => void
  title: string
  children: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
  headerLeft?: ReactNode
  layoutKey?: string
  persistLayout?: boolean
  /** 高度自适应内容（无持久化布局且未最大化时生效；超出视口高度上限则内容区滚动） */
  autoHeight?: boolean
  /** 内容区自身可纵向滚动（定高弹窗用）：内容高于 body 时滚动，而不是被 overflow-hidden 裁掉 */
  bodyScroll?: boolean
  /**
   * 该弹窗请求的初始高度上限（px）。给出后初始高度 = min(视口高度 - initialViewportGap, 该值)，
   * 而不是 size 档位高度。不传则完全沿用 size 档位（其它弹窗零影响）。
   * 只影响「没有用户手动调整过尺寸」的情况：用户拖拽 resize 或双击最大化过的高度优先，不被覆盖。
   */
  initialMaxHeight?: number
  /** 请求初始高度时与视口上下各留出的合计边距（px，默认 96）；只有给 initialMaxHeight 时生效 */
  initialViewportGap?: number
  /**
   * 该弹窗请求的新默认宽度（px）。只在用户没有手动 resize / maximize 时生效。
   * 为兼容旧 xl 默认值：若持久化宽度恰等于 size 的旧默认宽度（672），也视为旧默认并升级；
   * 用户手动拖到其它宽度时绝不覆盖。
   */
  initialWidth?: number
}

type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const MIN_WIDTH = 360
const MIN_HEIGHT = 280

const sizeWidths: Record<NonNullable<ModalProps['size']>, number> = {
  sm: 384,
  md: 448,
  lg: 512,
  xl: 672,
}

const sizeHeights: Record<NonNullable<ModalProps['size']>, number> = {
  sm: 280,
  md: 400,
  lg: 500,
  xl: 600,
}

const resizeCursors: Record<ResizeDirection, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
}

// 持久化弹窗布局（按 key 隔离，预览↔编辑切换时保持用户的调整，不同弹窗互不影响）
const persistedLayoutMap = new Map<string, { pos: { x: number; y: number }; dim: { width: number; height: number } }>()

// 用户手动调整过高度的弹窗（resize/maximize）：autoHeight 弹窗一旦手动调高则固定高度，
// 不能用 persistedLayoutMap 判断——它在每次打开时都会自动写入初始布局，无法区分用户意图
const userAdjustedHeights = new Set<string>()

// 导出 get/set 供其他组件（如 WorkflowEditorModal）共享同一 Map
export const getLayout = (key: string) => persistedLayoutMap.get(key) ?? null
export const setLayout = (key: string, layout: { pos: { x: number; y: number }; dim: { width: number; height: number } }) => {
  // 限制 Map 大小防止无限增长（超过 30 条时清除最旧条目）
  if (persistedLayoutMap.size >= 30) {
    const firstKey = persistedLayoutMap.keys().next().value
    if (firstKey) persistedLayoutMap.delete(firstKey)
  }
  persistedLayoutMap.set(key, layout)
}

export const Modal: FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  footer,
  size = 'md',
  headerLeft,
  layoutKey,
  persistLayout = true,
  autoHeight = false,
  bodyScroll = false,
  initialMaxHeight,
  initialViewportGap,
  initialWidth,
}) => {
  const _layoutKey = layoutKey || title
  const shouldPersist = persistLayout !== false
  const hasPreferredHeight = typeof initialMaxHeight === 'number' && initialMaxHeight > 0
  const hasPreferredWidth = typeof initialWidth === 'number' && initialWidth > 0

  // 初始高度：给了 initialMaxHeight 的弹窗按 min(视口 - 边距, 上限) 取，确保开窗即有足够内容高度；
  // 没给的弹窗保持原来的 size 档位公式（行为一字未变）
  const defaultHeight = (viewportHeight: number): number => {
    if (!hasPreferredHeight) return Math.min(sizeHeights[size], Math.round(viewportHeight * 0.7))
    const usable = viewportHeight - (initialViewportGap ?? 96)
    return Math.max(MIN_HEIGHT, Math.min(initialMaxHeight as number, usable))
  }

  // 打开弹窗时的初始位置与尺寸。
  // 持久化布局（persistLayout）仍然生效，但**用户手动调整过高度**（resize / 双击最大化）时优先用
  // 用户的高度；只有「声明了初始高度偏好、且用户没手动调过」的弹窗才会按当前视口重算高度，
  // 避免 1280×800 上第二次打开又缩回 560px。
  const initialLayout = () => {
    const pl = shouldPersist ? persistedLayoutMap.get(_layoutKey) : undefined
    const userDimPinned = userAdjustedHeights.has(_layoutKey)
    if (pl && (!hasPreferredHeight || userDimPinned)) return { pos: pl.pos, dim: pl.dim }
    const legacyWidthUpgrade = !!pl && hasPreferredWidth && !userDimPinned && pl.dim.width === sizeWidths[size]
    const preserveStoredWidth = !!pl && !legacyWidthUpgrade && (
      !hasPreferredHeight || userDimPinned || hasPreferredWidth
    )
    const requestedWidth = hasPreferredWidth ? initialWidth as number : sizeWidths[size]
    const w = shouldPersist
      ? Math.min(preserveStoredWidth ? pl!.dim.width : requestedWidth, window.innerWidth - 32)
      : Math.max(360, Math.min(500, Math.round(window.innerWidth * 0.35)))
    const h = shouldPersist
      ? defaultHeight(window.innerHeight)
      : Math.max(250, Math.min(400, Math.round(window.innerHeight * 0.32)))
    // 自适应高度的实际高度未知，顶部对齐避免内容高于估算值时溢出屏幕底部；
    // 用户此前只拖动过位置（没 resize）时保留其横向位移，但把纵向夹回视口内
    const y = pl
      ? Math.min(Math.max(40, pl.pos.y), Math.max(40, window.innerHeight - h - 16))
      : autoHeight ? 40 : Math.max(16, Math.round((window.innerHeight - h) / 2))
    return {
      pos: {
        x: pl && preserveStoredWidth ? pl.pos.x : Math.max(16, Math.round((window.innerWidth - w) / 2)),
        y,
      },
      dim: { width: w, height: h },
    }
  }

  const [position, setPosition] = useState(() => initialLayout().pos)
  const [dimensions, setDimensions] = useState(() => initialLayout().dim)
  const [isDragging, setIsDragging] = useState(false)
  const [isResizing, setIsResizing] = useState(false)
  const [isMaximized, setIsMaximized] = useState(false)
  const dragData = useRef<{ startX: number; startY: number; posX: number; posY: number } | null>(null)
  const resizeData = useRef<{
    direction: ResizeDirection
    startX: number
    startY: number
    startW: number
    startH: number
    posX: number
    posY: number
  } | null>(null)
  const prevLayout = useRef<{ pos: { x: number; y: number }; dim: { width: number; height: number } } | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)

  // 监听 ESC 键关闭弹窗
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        e.stopPropagation()
        e.preventDefault()
        onClose()
      }
    }

    if (isOpen) {
      // 使用 capture 阶段，确保先于其他监听器执行
      document.addEventListener('keydown', handleKeyDown, true)
    }

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [isOpen, onClose])

  // 打开弹窗时锁定 body 滚动（使用 scrollbar-gutter 防止抖动）
  useEffect(() => {
    if (isOpen) {
      const originalOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'

      return () => {
        document.body.style.overflow = originalOverflow
      }
    }
  }, [isOpen])

  // 弹窗关闭时清理残留的拖拽/缩放监听器（防止 ESC 关闭时泄漏）
  useEffect(() => {
    if (!isOpen && cleanupRef.current) {
      cleanupRef.current()
      cleanupRef.current = null
    }
  }, [isOpen])

  // 打开弹窗：继承上次持久化的布局（预览↔编辑切换时保持位置与缩放），否则居中
  useLayoutEffect(() => {
    if (isOpen) {
      const next = initialLayout()
      setDimensions(next.dim)
      setPosition(next.pos)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, shouldPersist, _layoutKey, size])

  // 持久化当前布局（含全屏状态），供预览↔编辑切换时继承
  useEffect(() => {
    if (isOpen && shouldPersist) {
      persistedLayoutMap.set(_layoutKey, { pos: { ...position }, dim: { ...dimensions } })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position, dimensions, isOpen, isMaximized])

  // 拖拽移动：mousedown 头部 → 全局 mousemove 更新位置 → mouseup 结束
  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setIsDragging(true)
      dragData.current = {
        startX: e.clientX,
        startY: e.clientY,
        posX: position.x,
        posY: position.y,
      }
      const prevCursor = document.body.style.cursor
      const prevUserSelect = document.body.style.userSelect
      document.body.style.cursor = 'grabbing'
      document.body.style.userSelect = 'none'

      const handleMove = (ev: MouseEvent) => {
        if (!dragData.current) return
        const newX = dragData.current.posX + (ev.clientX - dragData.current.startX)
        const newY = dragData.current.posY + (ev.clientY - dragData.current.startY)
        setPosition({
          x: Math.max(-dimensions.width + 120, Math.min(window.innerWidth - 80, newX)),
          y: Math.max(40, Math.min(window.innerHeight - 60, newY)),
        })
      }

      const handleUp = () => {
        setIsDragging(false)
        dragData.current = null
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevUserSelect
        document.removeEventListener('mousemove', handleMove)
        document.removeEventListener('mouseup', handleUp)
        cleanupRef.current = null
      }

      cleanupRef.current = handleUp
      document.addEventListener('mousemove', handleMove)
      document.addEventListener('mouseup', handleUp)
    },
    [position.x, position.y, dimensions.width],
  )

  // 边缘缩放：mousedown 手柄 → 全局 mousemove 更新尺寸/位置 → mouseup 结束
  const handleResizeStart = useCallback(
    (direction: ResizeDirection) => (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setIsResizing(true)
      resizeData.current = {
        direction,
        startX: e.clientX,
        startY: e.clientY,
        startW: dimensions.width,
        startH: dimensions.height,
        posX: position.x,
        posY: position.y,
      }
      const prevCursor = document.body.style.cursor
      const prevUserSelect = document.body.style.userSelect
      document.body.style.cursor = resizeCursors[direction]
      document.body.style.userSelect = 'none'

      const handleMove = (ev: MouseEvent) => {
        if (!resizeData.current) return
        const d = resizeData.current
        const deltaX = ev.clientX - d.startX
        const deltaY = ev.clientY - d.startY
        const maxW = window.innerWidth - 32
        const maxH = window.innerHeight - 32
        let newW = d.startW
        let newH = d.startH
        let newX = d.posX
        let newY = d.posY

        if (d.direction.includes('e')) {
          newW = Math.min(maxW, Math.max(MIN_WIDTH, d.startW + deltaX))
        }
        if (d.direction.includes('w')) {
          newW = Math.min(maxW, Math.max(MIN_WIDTH, d.startW - deltaX))
          newX = d.posX + (d.startW - newW)
        }
        if (d.direction.includes('s')) {
          newH = Math.min(window.innerHeight - d.posY - 16, Math.max(MIN_HEIGHT, d.startH + deltaY))
        }
        if (d.direction.includes('n')) {
          newH = Math.min(maxH, Math.max(MIN_HEIGHT, d.startH - deltaY))
          newY = d.posY + (d.startH - newH)
          if (newY < 40) {
            newH = d.posY + d.startH - 40
            newY = 40
          }
        }

        setDimensions({ width: newW, height: newH })
        setPosition({ x: newX, y: newY })
      }

      const handleUp = () => {
        setIsResizing(false)
        userAdjustedHeights.add(_layoutKey)
        resizeData.current = null
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevUserSelect
        document.removeEventListener('mousemove', handleMove)
        document.removeEventListener('mouseup', handleUp)
        cleanupRef.current = null
      }

      cleanupRef.current = handleUp
      document.addEventListener('mousemove', handleMove)
      document.addEventListener('mouseup', handleUp)
    },
    [dimensions.width, dimensions.height, position.x, position.y],
  )

  // 双击头部全屏/恢复
  const handleDoubleClick = useCallback(() => {
    if (isMaximized) {
      if (prevLayout.current) {
        setPosition(prevLayout.current.pos)
        setDimensions(prevLayout.current.dim)
      }
      setIsMaximized(false)
    } else {
      userAdjustedHeights.add(_layoutKey)
      prevLayout.current = { pos: { ...position }, dim: { ...dimensions } }
      const margin = 32
      setPosition({ x: Math.round(margin / 2), y: 40 })
      setDimensions({
        width: window.innerWidth - margin,
        height: window.innerHeight - 56,
      })
      setIsMaximized(true)
    }
  }, [isMaximized, position, dimensions])

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* 遮罩层 */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/30 backdrop-blur-sm z-50"
            onClick={onClose}
          />

          {/* 弹窗内容 */}
          <div className={`fixed inset-0 z-50 pointer-events-none ${shouldPersist ? '' : 'flex items-center justify-center'}`}>
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.15 }}
              style={{
                ...(shouldPersist
                  ? (autoHeight && !isMaximized && !userAdjustedHeights.has(_layoutKey)
                      ? { position: 'absolute', left: position.x, top: position.y, width: dimensions.width, height: 'auto', maxHeight: 'calc(100vh - 64px)' }
                      : { position: 'absolute', left: position.x, top: position.y, width: dimensions.width, height: dimensions.height })
                  : { maxWidth: '600px', maxHeight: '350px' }
                ),
              }}
              className="bg-white rounded-2xl shadow-xl pointer-events-auto overflow-hidden flex flex-col select-none"
              onClick={(e) => e.stopPropagation()}
            >
              {/* 头部 — 拖拽移动区域 */}
              <div
                onMouseDown={handleDragStart}
                onDoubleClick={handleDoubleClick}
                className={`px-6 py-4 flex items-center justify-between flex-shrink-0 ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
                data-modal-header
              >
                <div className="flex items-center gap-3 pointer-events-none">
                  {headerLeft}
                  <h3 className="text-lg font-semibold text-macos-text">{title}</h3>
                </div>
                <button
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={onClose}
                  className="p-1.5 rounded-lg hover:bg-gray-100 text-macos-text-secondary transition-colors"
                >
                  <X size={18} />
                </button>
              </div>

              {/* 内容 — 自适应高度 / bodyScroll 模式下超出时整体滚动，否则固定高度靠子元素自滚动 */}
              <div
                className={`px-6 py-5 flex-1 min-h-0 flex flex-col select-text ${autoHeight || bodyScroll ? 'overflow-y-auto' : 'overflow-hidden'}`}
                data-modal-body
              >
                {children}
              </div>

              {/* 底部 */}
              {footer && (
                <div className="px-6 py-4 bg-gray-50/50 flex-shrink-0">
                  {footer}
                </div>
              )}

              {/* 缩放手柄 — 四边 */}
              <div
                onMouseDown={handleResizeStart('n')}
                className="absolute top-0 left-3 right-3 h-1.5 cursor-ns-resize z-20"
                data-modal-resize="n"
              />
              <div
                onMouseDown={handleResizeStart('s')}
                className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize z-20"
                data-modal-resize="s"
              />
              <div
                onMouseDown={handleResizeStart('w')}
                className="absolute left-0 top-3 bottom-3 w-1.5 cursor-ew-resize z-20"
                data-modal-resize="w"
              />
              <div
                onMouseDown={handleResizeStart('e')}
                className="absolute right-0 top-3 bottom-3 w-1.5 cursor-ew-resize z-20"
                data-modal-resize="e"
              />

              {/* 缩放手柄 — 四角 */}
              <div
                onMouseDown={handleResizeStart('nw')}
                className="absolute top-0 left-0 w-3 h-3 cursor-nwse-resize z-30"
                data-modal-resize="nw"
              />
              <div
                onMouseDown={handleResizeStart('ne')}
                className="absolute top-0 right-0 w-3 h-3 cursor-nesw-resize z-30"
                data-modal-resize="ne"
              />
              <div
                onMouseDown={handleResizeStart('sw')}
                className="absolute bottom-0 left-0 w-3 h-3 cursor-nesw-resize z-30"
                data-modal-resize="sw"
              />
              <div
                onMouseDown={handleResizeStart('se')}
                className="absolute bottom-0 right-0 w-3 h-3 cursor-nwse-resize z-30"
                data-modal-resize="se"
              />
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  )
}
