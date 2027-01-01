import type { FC } from 'react'
import { useTranslation } from 'react-i18next'
import { useState, useRef, useEffect, useCallback, useLayoutEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { ReactFlowProvider } from '@xyflow/react'
import { FlowCanvas } from '../flow/FlowCanvas'
import { FlowToolbar } from '../flow/FlowToolbar'
import { isNewWorkflowSession, applyWorkflowEditorTarget } from '../../utils/workflowSession'
import { PropertiesPanel } from '../flow/PropertiesPanel'
import { NodePanel } from '../flow/NodePanel'
import { useFlowEditorStore } from '../../stores/flowEditorStore'
import { useWorkflowStore } from '../../stores/workflowStore'
import { useToastStore } from '../../stores/toastStore'
import { shouldShowAssetWriteSuccessToast } from '../../utils/reviewFeedback'
import { assetSaveReferenceNotices } from '../../utils/assetSaveReferenceNotice'
import { useReviewStore } from '../../stores/reviewStore'
import { useProjectStore } from '../../stores/projectStore'
import { isElectron } from '../../utils/storage'
import { validateFlow } from '../../../electron/core/workflow-validate'
import { localizeMainErrorMessage } from '../../i18n/mainErrorMessages'
import i18n from '../../i18n'
import { loadWorkflowPackageModule } from '../../utils/workflowPackageBridge'
import { getLayout, setLayout } from '../ui/Modal'
import { ConfirmModal } from '../ui/ConfirmModal'

type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const MIN_WIDTH = 800
const MIN_HEIGHT = 400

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


interface WorkflowEditorModalProps {
  isOpen: boolean
  workflowId: string | null
  // 新建工作流的编辑会话（无磁盘文件）：提交前不产生任何写入
  newWorkflow?: { name: string; description?: string } | null
  onClose: () => void
}

export const WorkflowEditorModal: FC<WorkflowEditorModalProps> = ({
  isOpen,
  workflowId,
  newWorkflow,
  onClose,
}) => {
  const { t } = useTranslation('workflows')
  const [position, setPosition] = useState(() => {
    const pl = getLayout('workflow-editor')
    if (pl) return pl.pos
    const w = Math.min(1200, window.innerWidth - 32)
    const h = Math.min(700, window.innerHeight - 32)
    return {
      x: Math.max(16, Math.round((window.innerWidth - w) / 2)),
      y: Math.max(16, Math.round((window.innerHeight - h) / 2)),
    }
  })
  const [dimensions, setDimensions] = useState(() => {
    const pl = getLayout('workflow-editor')
    if (pl) return pl.dim
    return {
      width: Math.min(1200, window.innerWidth - 32),
      height: Math.min(700, window.innerHeight - 32),
    }
  })
  const [isDragging, setIsDragging] = useState(false)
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

  const [nodePanelCollapsed, setNodePanelCollapsed] = useState(false)
  const [nodePanelWidth, setNodePanelWidth] = useState(208)

  const [showConfirm, setShowConfirm] = useState(false)
  const [exporting, setExporting] = useState(false)
  const initialSnapshot = useRef<string>('')

  const {
    canUndo,
    canRedo,
    undo,
    redo,
    nodes,
    edges,
  } = useFlowEditorStore()
  const { getWorkflowById, saveWorkflowData } = useWorkflowStore()
  const { addToast } = useToastStore()

  const handleClose = useCallback((skipConfirm = false) => {
    if (!skipConfirm) {
      const state = useFlowEditorStore.getState()
      const snapshot = JSON.stringify({ nodes: state.nodes, edges: state.edges })
      if (snapshot !== initialSnapshot.current) {
        setShowConfirm(true)
        return
      }
    }
    setShowConfirm(false)
    onClose()
  }, [onClose])

  const handleConfirmClose = useCallback(() => {
    setShowConfirm(false)
    onClose()
  }, [onClose])

  const handleCancelClose = useCallback(() => {
    setShowConfirm(false)
  }, [])

  // 校验规则与 CLI 的 workflow save/import 共用 electron/core/workflow-validate（单一实现）。
  // 返回值是面向 CLI 的中文原文；界面按当前语言映射（词典与主进程错误文案同一份，zh 原样返回）。
  const validateWorkflow = (): string | null => {
    const state = useFlowEditorStore.getState()
    const error = validateFlow({ nodes: state.nodes, edges: state.edges })
    return error ? localizeMainErrorMessage(error, i18n.resolvedLanguage ?? i18n.language) : null
  }
  // 初始化工作流：每次会话开始都按「目标」重建画布。
  // reset 后再从 workflowStore 取目标工作流的图加载，不保留上一条会话的
  // nodes/edges/history/selection（新建会话则重新生成开始/结束）。
  const initializeWorkflow = useCallback(() => {
    applyWorkflowEditorTarget(
      useFlowEditorStore.getState(),
      useWorkflowStore.getState(),
      { workflowId: workflowId || null, newWorkflow: newWorkflow || null },
    )
  }, [workflowId, newWorkflow])

  useEffect(() => {
    if (isOpen && (workflowId || newWorkflow)) {
      initializeWorkflow()
    }
  }, [isOpen, workflowId, newWorkflow, initializeWorkflow])

  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        const state = useFlowEditorStore.getState()
        initialSnapshot.current = JSON.stringify({ nodes: state.nodes, edges: state.edges })
      }, 0)
      return () => clearTimeout(timer)
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        e.preventDefault()
        if (canUndo()) undo()
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
        e.preventDefault()
        if (canRedo()) redo()
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        handleClose()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [isOpen, canUndo, canRedo, undo, redo, handleClose])

  // 打开弹窗：继承上次持久化的布局，否则居中初始化
  useLayoutEffect(() => {
    if (isOpen) {
      const pl = getLayout('workflow-editor')
      if (pl) {
        setDimensions(pl.dim)
        setPosition(pl.pos)
      } else {
        const w = Math.min(1200, window.innerWidth - 32)
        const h = Math.min(700, window.innerHeight - 32)
        setDimensions({ width: w, height: h })
        setPosition({
          x: Math.max(16, Math.round((window.innerWidth - w) / 2)),
          y: Math.max(16, Math.round((window.innerHeight - h) / 2)),
        })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

  // 持久化当前布局（含全屏状态），供关闭↔重新打开时继承
  useEffect(() => {
    if (isOpen) {
      setLayout('workflow-editor', { pos: { ...position }, dim: { ...dimensions } })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position, dimensions, isOpen])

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

  // 拖拽移动：mousedown 头部 → 全局 mousemove 更新位置 → mouseup 结束
  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('button, input, textarea, select, [role="button"]')) return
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

  const handleExport = async () => {
    if (!workflowId) {
      addToast(t('editor.noIdExport'), 'error')
      return
    }
    const target = getWorkflowById(workflowId)
    if (!target?.name) {
      addToast(t('editor.notFoundExport'), 'error')
      return
    }
    if (!isElectron() || !window.electronAPI?.pickWorkflowPackageExportPath) {
      addToast(t('editor.exportDesktopOnly'), 'warning')
      return
    }
    const root = useProjectStore.getState().currentProject?.path || ''
    if (!root) {
      addToast(t('editor.noProject'), 'error')
      return
    }
    const pkgModule = loadWorkflowPackageModule()
    if (!pkgModule) {
      addToast(t('editor.exportNotReady'), 'error')
      return
    }

    // 导出的是磁盘上的设计文件，存在未保存改动时先要求保存
    const state = useFlowEditorStore.getState()
    const snapshot = JSON.stringify({ nodes: state.nodes, edges: state.edges })
    if (snapshot !== initialSnapshot.current) {
      addToast(t('editor.saveBeforeExport'), 'warning')
      return
    }

    setExporting(true)
    try {
      const picked = await window.electronAPI.pickWorkflowPackageExportPath(`${target.name}.zip`)
      if (!picked?.success) {
        addToast(`${t('editor.pickExportFailed')}${picked?.error ? `: ${picked.error}` : ''}`, 'error')
        return
      }
      if (!picked.path) return // 用户取消

      let appVersion: string | undefined
      try {
        appVersion = await window.electronAPI.getAppVersion()
      } catch {
        appVersion = undefined
      }

      const result = pkgModule.saveWorkflowPackage(root, target.name, picked.path, appVersion)
      if (!result.success) {
        addToast(t('editor.exportFailed', { error: result.error ?? t('common:state.unknownError') }), 'error')
        return
      }

      addToast(t('editor.exportSuccess'), 'success')
      for (const warning of result.warnings ?? []) {
        addToast(warning, 'warning')
      }
    } finally {
      setExporting(false)
    }
  }

  const handleSave = async () => {
    // 新建会话：没有磁盘文件，用会话里的名称/描述提交（编辑器是唯一写入口）
    const isNewSession = isNewWorkflowSession(workflowId, newWorkflow)
    if (!workflowId && !newWorkflow) {
      addToast(t('editor.noIdSave'), 'error')
      return
    }

    const validationError = validateWorkflow()
    if (validationError) {
      addToast(validationError, 'warning')
      return
    }

    const loadingToastId = addToast(t('editor.saving'), 'info', 0)
    const result = await saveWorkflowData(workflowId, nodes, edges, newWorkflow || undefined)
    useToastStore.getState().removeToast(loadingToastId)

    if (result.success) {
      const managed = useReviewStore.getState().status.managed
      // 托管开启时保存只进审核队列（store 已弹入队提示），不再谎报保存成功；
      // 无内容变更时什么都没入队（store 已弹「与线上无差异，未入队」），同样不能报成功
      if (!result.unchanged && shouldShowAssetWriteSuccessToast(managed)) {
        addToast(t('editor.saveSuccess'), 'success')
      }
      // 目录里被丢弃的非文本文件必须说出来（P1-A / P2-R2）：否则用户以为已保存
      if (result.skippedBinaryFiles && result.skippedBinaryFiles.length > 0) {
        addToast(
          t('editor.skippedBinary', { count: result.skippedBinaryFiles.length, files: result.skippedBinaryFiles.join(', ') }),
          'warning'
        )
      }
      // 未进入引用图的链接与 skippedBinaryFiles 同一提示位，不阻断「保存成功」语义
      for (const notice of assetSaveReferenceNotices(result)) addToast(notice, 'warning')
      if (isNewSession || managed) {
        // 提交即完成：新会话与托管态（内容已入队）都关闭编辑器，与其它资产的弹窗行为一致
        onClose()
        return
      }
      const state = useFlowEditorStore.getState()
      initialSnapshot.current = JSON.stringify({ nodes: state.nodes, edges: state.edges })
    } else {
      addToast(result.error || t('editor.saveFailed'), 'error')
    }
  }

  const toggleNodePanel = () => {
    setNodePanelCollapsed(!nodePanelCollapsed)
  }

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* 遮罩层 */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 bg-black/30 backdrop-blur-sm z-[50]"
            onClick={() => handleClose()}
          />

          {/* 弹窗容器 */}
          <div className="fixed inset-0 z-[50] pointer-events-none">
            {/* 弹窗内容 */}
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.2 }}
              style={{
                position: 'absolute',
                left: position.x,
                top: position.y,
                width: dimensions.width,
                height: dimensions.height,
              }}
              className="bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden pointer-events-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {/* 工具栏 — 拖拽移动区域 */}
              <div
                onMouseDown={handleDragStart}
                onDoubleClick={handleDoubleClick}
                className={isDragging ? 'cursor-grabbing' : 'cursor-grab'}
              >
                <FlowToolbar
                  newSession={isNewWorkflowSession(workflowId, newWorkflow)}
                  onBack={() => handleClose()}
                  onSave={handleSave}
                  onExport={handleExport}
                  exporting={exporting}
                  onClose={() => handleClose()}
                  workflowId={workflowId}
                />
              </div>

              {/* 主内容 */}
              <div className="flex-1 flex overflow-hidden">
                {/* 画布区域 */}
                <div className="flex-1 relative bg-gray-50 overflow-hidden">
                  {/* 左侧节点面板 - 浮动 */}
                  <NodePanel
                    collapsed={nodePanelCollapsed}
                    onToggleCollapse={toggleNodePanel}
                    width={nodePanelWidth}
                    onWidthChange={setNodePanelWidth}
                  />

                  <ReactFlowProvider>
                    <FlowCanvas />
                  </ReactFlowProvider>

                  {/* 浮动属性面板 */}
                  <PropertiesPanel />
                </div>
              </div>

              {/* 缩放手柄 — 四边 */}
              <div
                onMouseDown={handleResizeStart('n')}
                className="absolute top-0 left-3 right-3 h-1.5 cursor-ns-resize z-20"
              />
              <div
                onMouseDown={handleResizeStart('s')}
                className="absolute bottom-0 left-3 right-3 h-1.5 cursor-ns-resize z-20"
              />
              <div
                onMouseDown={handleResizeStart('w')}
                className="absolute left-0 top-3 bottom-3 w-1.5 cursor-ew-resize z-20"
              />
              <div
                onMouseDown={handleResizeStart('e')}
                className="absolute right-0 top-3 bottom-3 w-1.5 cursor-ew-resize z-20"
              />

              {/* 缩放手柄 — 四角 */}
              <div
                onMouseDown={handleResizeStart('nw')}
                className="absolute top-0 left-0 w-3 h-3 cursor-nwse-resize z-30"
              />
              <div
                onMouseDown={handleResizeStart('ne')}
                className="absolute top-0 right-0 w-3 h-3 cursor-nesw-resize z-30"
              />
              <div
                onMouseDown={handleResizeStart('sw')}
                className="absolute bottom-0 left-0 w-3 h-3 cursor-nesw-resize z-30"
              />
              <div
                onMouseDown={handleResizeStart('se')}
                className="absolute bottom-0 right-0 w-3 h-3 cursor-nwse-resize z-30"
              />
            </motion.div>
          </div>

          <ConfirmModal
            isOpen={showConfirm}
            title={t('editor.exitConfirm.title')}
            message={t('editor.exitConfirm.message')}
            confirmText={t('editor.exitConfirm.confirm')}
            cancelText={t('editor.exitConfirm.cancel')}
            onConfirm={handleConfirmClose}
            onCancel={handleCancelClose}
          />
        </>
      )}
    </AnimatePresence>
  )
}