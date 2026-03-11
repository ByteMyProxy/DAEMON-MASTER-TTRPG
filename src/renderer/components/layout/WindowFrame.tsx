import { motion, useDragControls, useMotionValue } from 'framer-motion'
import { useEffect, useRef } from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { X, Minus, Square, Maximize2 } from 'lucide-react'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { useWindowManagerStore, type WindowState } from '@/state/windowManagerStore'
import { useSnapPreviewStore } from '@/state/snapPreviewStore'
import { COMPONENT_REGISTRY } from './componentRegistry'
import { DOCK_WIDTH } from '@/lib/layout-constants'

// ---------------------------------------------------------------------------
// ResizeHandle
// ---------------------------------------------------------------------------

type ResizeEdge = 'right' | 'bottom' | 'left' | 'top' | 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'

interface ResizeHandleProps {
  win: WindowState
  onResize: (id: string, width: number, height: number) => void
  onMove: (id: string, x: number, y: number) => void
  onFocus: () => void
}

const EDGE_STYLES: Record<ResizeEdge, string> = {
  right: 'absolute right-0 top-0 h-full w-1.5 cursor-ew-resize',
  bottom: 'absolute bottom-0 left-0 w-full h-1.5 cursor-ns-resize',
  left: 'absolute left-0 top-0 h-full w-1.5 cursor-ew-resize',
  top: 'absolute top-0 left-0 w-full h-1.5 cursor-ns-resize',
  'bottom-right': 'absolute bottom-0 right-0 w-3 h-3 cursor-nwse-resize',
  'bottom-left': 'absolute bottom-0 left-0 w-3 h-3 cursor-nesw-resize',
  'top-right': 'absolute top-0 right-0 w-3 h-3 cursor-nesw-resize',
  'top-left': 'absolute top-0 left-0 w-3 h-3 cursor-nwse-resize',
}

function ResizeHandle({ win, onResize, onMove, onFocus }: ResizeHandleProps) {
  function handlePointerDown(edge: ResizeEdge, e: React.PointerEvent) {
    e.stopPropagation() // prevent triggering window drag
    e.preventDefault()
    onFocus()

    const startX = e.clientX
    const startY = e.clientY
    const startW = win.width
    const startH = win.height
    const startWinX = win.x
    const startWinY = win.y

    ;(e.target as Element).setPointerCapture(e.pointerId)

    function handlePointerMove(me: PointerEvent) {
      const dx = me.clientX - startX
      const dy = me.clientY - startY

      let newW = startW
      let newH = startH
      let newX = startWinX
      let newY = startWinY

      if (edge === 'right' || edge === 'bottom-right' || edge === 'top-right') {
        newW = Math.max(win.minWidth, startW + dx)
      }
      if (edge === 'bottom' || edge === 'bottom-right' || edge === 'bottom-left') {
        newH = Math.max(win.minHeight, startH + dy)
      }
      if (edge === 'left' || edge === 'bottom-left' || edge === 'top-left') {
        newW = Math.max(win.minWidth, startW - dx)
        newX = startWinX + (startW - newW)
      }
      if (edge === 'top' || edge === 'top-right' || edge === 'top-left') {
        newH = Math.max(win.minHeight, startH - dy)
        newY = startWinY + (startH - newH)
      }

      // Move if position changed (left/top resize)
      if (newX !== startWinX || newY !== startWinY) {
        onMove(win.id, newX, newY)
      }
      onResize(win.id, newW, newH)
    }

    function onUp() {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', onUp)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <>
      {(Object.keys(EDGE_STYLES) as ResizeEdge[]).map((edge) => (
        <div
          key={edge}
          className={EDGE_STYLES[edge]}
          onPointerDown={(e) => handlePointerDown(edge, e)}
        />
      ))}
    </>
  )
}

// ---------------------------------------------------------------------------
// WindowFrame
// ---------------------------------------------------------------------------

export function WindowFrame({ window: win }: { window: WindowState }) {
  const { focusWindow, closeWindow, minimizeWindow, maximizeWindow, snapWindow, moveWindow, resizeWindow } =
    useWindowManagerStore()
  const dragControls = useDragControls()

  // useMotionValue for drag offset — avoids position doubling when store updates win.x/win.y
  // Pattern: left/top CSS = store position; motionX/motionY = framer drag delta (reset to 0 on drag end)
  const motionX = useMotionValue(0)
  const motionY = useMotionValue(0)

  const Component = COMPONENT_REGISTRY[win.componentKey]

  // Keyboard shortcuts (only when this window is focused)
  const containerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!win.focused) return

    function onKeyDown(e: KeyboardEvent) {
      if (!e.shiftKey) return
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        snapWindow(win.id, 'left')
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        snapWindow(win.id, 'right')
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        maximizeWindow(win.id)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [win.focused, win.id, snapWindow, maximizeWindow])

  function onDrag() {
    const { setZone } = useSnapPreviewStore.getState()
    const canvasW = window.innerWidth - DOCK_WIDTH
    const currentX = win.x + motionX.get()
    const clampedX = Math.max(-win.width + 100, Math.min(canvasW - 100, currentX))
    if (clampedX < 8) {
      setZone('left')
    } else if (clampedX + win.width > canvasW - 8) {
      setZone('right')
    } else {
      setZone(null)
    }
  }

  function onDragEnd() {
    useSnapPreviewStore.getState().setZone(null)

    const canvasW = window.innerWidth - DOCK_WIDTH
    const newX = win.x + motionX.get()
    const newY = win.y + motionY.get()

    // Snap detection: cursor near canvas edges triggers snap
    const clampedX = Math.max(-win.width + 100, Math.min(canvasW - 100, newX))
    const clampedY = Math.max(0, Math.min(window.innerHeight - 40 - 36, newY)) // keep title bar visible

    if (clampedX < 8) {
      snapWindow(win.id, 'left')
    } else if (clampedX + win.width > canvasW - 8) {
      snapWindow(win.id, 'right')
    } else {
      moveWindow(win.id, clampedX, clampedY)
    }

    // Reset Framer's internal drag offset so it doesn't stack on next drag
    motionX.set(0)
    motionY.set(0)
  }

  return (
    <motion.div
      ref={containerRef}
      className={[
        'absolute flex flex-col rounded-lg bg-surface overflow-hidden transition-shadow duration-150',
        win.focused
          ? 'border border-neon-cyan/30 shadow-[0_0_30px_rgba(0,240,255,0.06),0_8px_32px_rgba(0,0,0,0.6)]'
          : 'border border-border/60 shadow-[0_4px_24px_rgba(0,0,0,0.5)]',
      ].join(' ')}
      style={{
        left: win.x,
        top: win.y,
        width: win.width,
        height: win.height,
        zIndex: win.zIndex,
        x: motionX,
        y: motionY,
      }}
      drag
      dragControls={dragControls}
      dragListener={false} // only drag via title bar onPointerDown
      dragMomentum={false}
      onDrag={onDrag}
      onDragEnd={onDragEnd}
      onPointerDown={() => focusWindow(win.id)}
      animate={{
        opacity: win.minimized ? 0 : 1,
        scale: win.minimized ? 0.95 : 1,
        pointerEvents: win.minimized ? 'none' : 'auto',
      }}
      transition={{ duration: 0.15 }}
    >
      {/* Title bar — drag handle + right-click context menu */}
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div
            className="flex items-center justify-between px-3 h-9 bg-surface-raised border-b border-border cursor-grab active:cursor-grabbing select-none shrink-0"
            onPointerDown={(e) => dragControls.start(e)}
            onDoubleClick={() => maximizeWindow(win.id)}
          >
            <span className={`text-xs font-medium truncate flex-1 mr-2 ${win.focused ? 'text-text' : 'text-text-muted'}`}>
              {win.title}
            </span>
            <div className="flex items-center gap-0.5">
              <button
                onClick={(e) => { e.stopPropagation(); minimizeWindow(win.id) }}
                className="w-5 h-5 flex items-center justify-center rounded hover:bg-border text-text-muted hover:text-text transition-colors"
                title="Minimize"
              >
                <Minus className="w-3 h-3" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); maximizeWindow(win.id) }}
                className="w-5 h-5 flex items-center justify-center rounded hover:bg-border text-text-muted hover:text-text transition-colors"
                title={win.maximized ? 'Restore' : 'Maximize'}
              >
                {win.maximized ? <Square className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); closeWindow(win.id) }}
                className="w-5 h-5 flex items-center justify-center rounded hover:bg-danger/20 text-text-muted hover:text-danger transition-colors"
                title="Close"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="z-[9999] min-w-[160px] rounded-md border border-border bg-surface-raised p-1 shadow-xl">
            <ContextMenu.Item
              onSelect={() => minimizeWindow(win.id)}
              className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-xs text-text-muted outline-none hover:bg-border hover:text-text"
            >
              Minimize
            </ContextMenu.Item>
            <ContextMenu.Item
              onSelect={() => maximizeWindow(win.id)}
              className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-xs text-text-muted outline-none hover:bg-border hover:text-text"
            >
              {win.maximized ? 'Restore' : 'Maximize'}
            </ContextMenu.Item>
            <ContextMenu.Separator className="my-1 h-px bg-border" />
            <ContextMenu.Item
              onSelect={() => snapWindow(win.id, 'left')}
              className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-xs text-text-muted outline-none hover:bg-border hover:text-text"
            >
              Snap Left
            </ContextMenu.Item>
            <ContextMenu.Item
              onSelect={() => snapWindow(win.id, 'right')}
              className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-xs text-text-muted outline-none hover:bg-border hover:text-text"
            >
              Snap Right
            </ContextMenu.Item>
            <ContextMenu.Separator className="my-1 h-px bg-border" />
            <ContextMenu.Item
              onSelect={() => closeWindow(win.id)}
              className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-xs text-text-muted outline-none hover:bg-danger/20 hover:text-danger"
            >
              Close
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      {/* Window content */}
      <div className="flex-1 overflow-hidden">
        <ErrorBoundary>
          {Component ? (
            <Component {...(win.initialProps ?? {})} />
          ) : (
            <div className="p-4 text-text-muted text-sm">This window could not be loaded.</div>
          )}
        </ErrorBoundary>
      </div>

      {/* Resize handles */}
      <ResizeHandle
        win={win}
        onResize={resizeWindow}
        onMove={moveWindow}
        onFocus={() => focusWindow(win.id)}
      />
    </motion.div>
  )
}
