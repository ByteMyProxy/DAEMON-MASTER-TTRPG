import { createContext, useContext, useEffect, useRef } from 'react'
import { motion, AnimatePresence, useDragControls, useMotionValue, animate as fmAnimate } from 'framer-motion'
import type { PanInfo } from 'framer-motion'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { X, Minus, Square, Maximize2, ChevronLeft, ChevronRight } from 'lucide-react'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { useWindowManagerStore, type WindowState } from '@/state/windowManagerStore'
import { useSnapPreviewStore } from '@/state/snapPreviewStore'
import { useContentKey } from '@/state/restoreRevisionStore'
import { COMPONENT_REGISTRY } from './componentRegistry'
import { CoreGate } from '@/components/onboarding/CoreGate'
import { gatedWindowLabel, isGatedWindow } from '@/components/onboarding/featureGate'
import { DOCK_WIDTH } from '@/lib/layout-constants'
import { canvasWidth } from '@/lib/canvas'
import { getDockIconRect } from '@/lib/dock-refs'

// ---------------------------------------------------------------------------
// WindowContext — provides bound navigation actions to content components
// ---------------------------------------------------------------------------

export const WindowContext = createContext<{
  windowId: string
  pushHistory: (route: string) => void
  navigateHistory: (delta: -1 | 1) => void
} | null>(null)

export function useWindowContext() {
  const ctx = useContext(WindowContext)
  if (!ctx) throw new Error('useWindowContext must be used inside WindowFrame')
  return ctx
}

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
  right: 'absolute right-0 top-0 h-full w-1.5 cursor-ew-resize z-50',
  bottom: 'absolute bottom-0 left-0 w-full h-1.5 cursor-ns-resize z-50',
  left: 'absolute left-0 top-0 h-full w-1.5 cursor-ew-resize z-50',
  top: 'absolute top-0 left-0 w-full h-1.5 cursor-ns-resize z-50',
  'bottom-right': 'absolute bottom-0 right-0 w-3 h-3 cursor-nwse-resize z-50',
  'bottom-left': 'absolute bottom-0 left-0 w-3 h-3 cursor-nesw-resize z-50',
  'top-right': 'absolute top-0 right-0 w-3 h-3 cursor-nesw-resize z-50',
  'top-left': 'absolute top-0 left-0 w-3 h-3 cursor-nwse-resize z-50',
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
// WindowBorderDraw — SVG pathLength animation, fires once on mount
// ---------------------------------------------------------------------------

function WindowBorderDraw({ width, height }: { focused: boolean; width: number; height: number }) {
  const animationFired = useRef(false)
  const opacityRef = useRef<SVGRectElement>(null)

  if (animationFired.current) {
    return (
      <svg
        className="absolute inset-0 pointer-events-none z-10"
        width={width}
        height={height}
        style={{ position: 'absolute', top: 0, left: 0 }}
      >
        <rect
          ref={opacityRef}
          x={0.5}
          y={0.5}
          width={width - 1}
          height={height - 1}
          fill="none"
          stroke="rgba(217,119,6,0.08)"
          strokeWidth="1"
        />
      </svg>
    )
  }

  return (
    <AnimatePresence>
      <svg
        key="border-draw"
        className="absolute inset-0 pointer-events-none z-10"
        width={width}
        height={height}
        style={{ position: 'absolute', top: 0, left: 0 }}
      >
        <motion.rect
          x={0.5}
          y={0.5}
          width={width - 1}
          height={height - 1}
          fill="none"
          stroke="rgba(217,119,6,1)"
          strokeWidth="1"
          initial={{ pathLength: 0, opacity: 1 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.5, ease: 'easeInOut' }}
          onAnimationComplete={() => {
            animationFired.current = true
            if (opacityRef.current) {
              opacityRef.current.style.opacity = '1'
            }
          }}
        />
      </svg>
    </AnimatePresence>
  )
}

// ---------------------------------------------------------------------------
// WindowFrame
// ---------------------------------------------------------------------------

export function WindowFrame({ window: win }: { window: WindowState }) {
  const {
    focusWindow, closeWindow, minimizeWindow, maximizeWindow, snapWindow, moveWindow, resizeWindow,
    navigateHistory, pushHistory, setActiveTab, createTabGroup, addToTabGroup, removeFromTabGroup,
  } = useWindowManagerStore()
  const dragControls = useDragControls()

  // useMotionValue for drag offset — avoids position doubling when store updates win.x/win.y
  // Pattern: left/top CSS = store position; motionX/motionY = framer drag delta (reset to 0 on drag end)
  const motionX = useMotionValue(0)
  const motionY = useMotionValue(0)

  const Component = COMPONENT_REGISTRY[win.componentKey]
  const contentKey = useContentKey(win.componentKey)

  // Tab group for this window — derived selector to avoid re-renders from unrelated groups
  const tabGroup = useWindowManagerStore((s) => s.tabGroups.find((g) => g.windowIds.includes(win.id)) ?? null)
  const allWindows = useWindowManagerStore((s) => s.windows)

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

  // Minimize-to-dock directional animation
  function getMinimizeTarget(): { x: number; y: number } {
    const dockRect = getDockIconRect(win.componentKey)
    if (dockRect) {
      // Convert dock icon center to an offset from this window's current canvas position.
      // The canvas starts at x=DOCK_WIDTH, y=40 in viewport coordinates.
      // motionX/motionY are currently 0 (drag always resets them on dragEnd).
      const winViewportX = DOCK_WIDTH + win.x
      const winViewportY = 40 + win.y
      return {
        x: (dockRect.left + dockRect.width / 2) - winViewportX - win.width / 2,
        y: (dockRect.top + dockRect.height / 2) - winViewportY - win.height / 2,
      }
    }
    // Fallback: unpinned/not-in-dock — animate toward left-center of dock strip
    return {
      x: (DOCK_WIDTH / 2) - (DOCK_WIDTH + win.x) - win.width / 2,
      y: (window.innerHeight / 2) - (40 + win.y) - win.height / 2,
    }
  }

  useEffect(() => {
    if (win.minimized) {
      const target = getMinimizeTarget()
      fmAnimate(motionX, target.x, { duration: 0.25, ease: [0.4, 0, 0.2, 1] })
      fmAnimate(motionY, target.y, { duration: 0.25, ease: [0.4, 0, 0.2, 1] })
    } else {
      // Restore: fly back to natural position (motionX/Y are offsets; 0 = stored win.x/y)
      fmAnimate(motionX, 0, { duration: 0.2, ease: [0.4, 0, 0.2, 1] })
      fmAnimate(motionY, 0, { duration: 0.2, ease: [0.4, 0, 0.2, 1] })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.minimized])

  function onDrag() {
    const { setZone } = useSnapPreviewStore.getState()
    const canvasW = canvasWidth()
    const currentX = win.x + motionX.get()
    const currentY = win.y + motionY.get()
    const clampedX = Math.max(-win.width + 100, Math.min(canvasW - 100, currentX))

    if (currentY < 20) {
      setZone('full')
    } else if (clampedX < 20) {
      setZone('left')
    } else if (clampedX + win.width > canvasW - 20) {
      setZone('right')
    } else {
      setZone(null)
    }
  }

  function onDragEnd(_event: PointerEvent, info: PanInfo) {
    useSnapPreviewStore.getState().setZone(null)

    // Tab group hit-test: only run when this window is NOT already in a tab group.
    // If it is grouped, all siblings share the same coordinates — the hit-test would
    // find a sibling's title bar and re-group the window into its own group.
    if (!win.tabGroupId) {
      const { x: px, y: py } = info.point
      const els = document.elementsFromPoint(px, py)
      const selfId = containerRef.current?.getAttribute('data-window-id')
      let tabTargetId: string | null = null
      for (const el of els) {
        if (!el.closest('[data-window-titlebar]')) continue
        const wid = el.closest('[data-window-id]')?.getAttribute('data-window-id') ?? null
        if (wid && wid !== selfId) { tabTargetId = wid; break }
      }
      if (tabTargetId) {
        const targetWin = useWindowManagerStore.getState().windows.find((w) => w.id === tabTargetId)
        if (targetWin?.tabGroupId) {
          addToTabGroup(targetWin.tabGroupId, win.id)
        } else {
          createTabGroup(win.id, tabTargetId)
        }
        motionX.set(0)
        motionY.set(0)
        return // skip snap/move logic
      }
    }

    const canvasW = canvasWidth()
    const newX = win.x + motionX.get()
    const newY = win.y + motionY.get()

    // Snap detection: cursor near canvas edges triggers snap
    const clampedX = Math.max(-win.width + 100, Math.min(canvasW - 100, newX))
    const clampedY = Math.max(0, Math.min(window.innerHeight - 40 - 36, newY)) // keep title bar visible

    if (newY < 20) {
      // Top edge -> full-screen snap
      snapWindow(win.id, 'full')
      if (tabGroup) {
        for (const wid of tabGroup.windowIds) {
          if (wid !== win.id) snapWindow(wid, 'full')
        }
      }
    } else if (clampedX < 20) {
      snapWindow(win.id, 'left')
      // Sync all group members to the same snap zone
      if (tabGroup) {
        for (const wid of tabGroup.windowIds) {
          if (wid !== win.id) snapWindow(wid, 'left')
        }
      }
    } else if (clampedX + win.width > canvasW - 20) {
      snapWindow(win.id, 'right')
      if (tabGroup) {
        for (const wid of tabGroup.windowIds) {
          if (wid !== win.id) snapWindow(wid, 'right')
        }
      }
    } else {
      moveWindow(win.id, clampedX, clampedY)
      // Sync all group members to the new position so the group moves as a unit
      if (tabGroup) {
        for (const wid of tabGroup.windowIds) {
          if (wid !== win.id) moveWindow(wid, clampedX, clampedY)
        }
      }
    }

    // Reset Framer's internal drag offset so it doesn't stack on next drag
    motionX.set(0)
    motionY.set(0)
  }

  return (
    <motion.div
      data-window-id={win.id}
      ref={containerRef}
      className={[
        'absolute flex flex-col rounded-none bg-surface overflow-hidden transition-shadow duration-150',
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
      onContextMenu={(e) => e.stopPropagation()}
      animate={{
        opacity: win.minimized ? 0 : 1,
        scale: win.minimized ? 0.15 : 1,
        pointerEvents: win.minimized ? 'none' : 'auto',
      }}
      transition={{ duration: win.minimized ? 0.25 : 0.2, ease: [0.4, 0, 0.2, 1] }}
    >
      {/* NETWATCH corner bracket markers */}
      <div className={`absolute top-0 left-0 w-3 h-3 border-t border-l pointer-events-none z-10 transition-colors duration-150 ${win.focused ? 'border-amber/50' : 'border-amber/20'}`} />
      <div className={`absolute top-0 right-0 w-3 h-3 border-t border-r pointer-events-none z-10 transition-colors duration-150 ${win.focused ? 'border-amber/50' : 'border-amber/20'}`} />
      <div className={`absolute bottom-0 left-0 w-3 h-3 border-b border-l pointer-events-none z-10 transition-colors duration-150 ${win.focused ? 'border-amber/50' : 'border-amber/20'}`} />
      <div className={`absolute bottom-0 right-0 w-3 h-3 border-b border-r pointer-events-none z-10 transition-colors duration-150 ${win.focused ? 'border-amber/50' : 'border-amber/20'}`} />
      {/* Border draw animation — fires once on window open */}
      <WindowBorderDraw focused={win.focused} width={win.width} height={win.height} />
      {/* Diagonal cut — SVG polygon stroke, renders correctly along diagonal edge */}
      <svg
        className="absolute inset-0 pointer-events-none z-0"
        width={win.width}
        height={win.height}
        style={{ position: 'absolute', top: 0, left: 0 }}
      >
        <polygon
          points={`0,0 ${win.width - 14},0 ${win.width},14 ${win.width},${win.height} 0,${win.height}`}
          fill="none"
          stroke={win.focused ? 'rgba(0,240,255,0.15)' : 'rgba(37,43,53,0.6)'}
          strokeWidth="1"
        />
      </svg>
      {/* Title bar — drag handle + right-click context menu */}
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div
            data-window-titlebar
            className={`flex items-center justify-between px-3 h-9 bg-surface-raised border-b border-border border-t-2 cursor-grab active:cursor-grabbing select-none shrink-0 ${win.focused ? 'border-t-amber/60' : 'border-t-amber/15'}`}
            onPointerDown={(e) => dragControls.start(e)}
            onDoubleClick={() => maximizeWindow(win.id)}
          >
            <span className={`text-xs uppercase tracking-widest font-mono truncate flex-1 mr-2 ${win.focused ? 'text-text-primary' : 'text-text-muted'}`}>
              {win.title}
            </span>
            <div className="flex items-center gap-0.5">
              <button
                onClick={(e) => { e.stopPropagation(); navigateHistory(win.id, -1) }}
                disabled={win.historyIndex <= 0}
                className="w-5 h-5 flex items-center justify-center hover:bg-border text-text-muted hover:text-text transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                title="Back"
              >
                <ChevronLeft className="w-3 h-3" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); navigateHistory(win.id, 1) }}
                disabled={win.historyIndex >= win.history.length - 1}
                className="w-5 h-5 flex items-center justify-center hover:bg-border text-text-muted hover:text-text transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                title="Forward"
              >
                <ChevronRight className="w-3 h-3" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); minimizeWindow(win.id) }}
                className="w-5 h-5 flex items-center justify-center hover:bg-border text-text-muted hover:text-text transition-colors"
                title="Minimize"
              >
                <Minus className="w-3 h-3" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); maximizeWindow(win.id) }}
                className="w-5 h-5 flex items-center justify-center hover:bg-border text-text-muted hover:text-text transition-colors"
                title={win.maximized ? 'Restore' : 'Maximize'}
              >
                {win.maximized ? <Square className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); closeWindow(win.id) }}
                className="w-5 h-5 flex items-center justify-center hover:bg-danger/20 text-text-muted hover:text-danger transition-colors"
                title="Close"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="z-[9999] min-w-[160px] rounded-none border border-border border-l-2 border-l-amber/50 bg-surface-raised p-1 shadow-xl">
            <ContextMenu.Item
              onSelect={() => minimizeWindow(win.id)}
              className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
            >
              Minimize
            </ContextMenu.Item>
            <ContextMenu.Item
              onSelect={() => maximizeWindow(win.id)}
              className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
            >
              {win.maximized ? 'Restore' : 'Maximize'}
            </ContextMenu.Item>
            <ContextMenu.Separator className="my-1 h-px bg-amber/15" />
            <ContextMenu.Item
              onSelect={() => snapWindow(win.id, 'left')}
              className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
            >
              Snap Left
            </ContextMenu.Item>
            <ContextMenu.Item
              onSelect={() => snapWindow(win.id, 'right')}
              className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
            >
              Snap Right
            </ContextMenu.Item>
            <ContextMenu.Item
              onSelect={() => snapWindow(win.id, 'full')}
              className="flex cursor-pointer select-none items-center gap-2 px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
            >
              <Maximize2 className="w-4 h-4 shrink-0" />
              Snap Full
            </ContextMenu.Item>
            <ContextMenu.Separator className="my-1 h-px bg-amber/15" />
            {tabGroup && (
              <ContextMenu.Item
                onSelect={() => removeFromTabGroup(win.id)}
                className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
              >
                Detach Tab
              </ContextMenu.Item>
            )}
            <ContextMenu.Item
              onSelect={() => closeWindow(win.id)}
              className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-danger/20 hover:text-danger"
            >
              Close
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      {/* Tab strip — shown when this window is part of a tab group */}
      {tabGroup && (
        <div className="flex border-b border-border bg-void shrink-0">
          {tabGroup.windowIds.map((wid) => {
            const tw = allWindows.find((w) => w.id === wid)
            return tw ? (
              <button
                key={wid}
                onClick={() => setActiveTab(tabGroup.id, wid)}
                className={`px-3 py-1 text-xs truncate max-w-[120px] border-r border-border transition-colors ${
                  wid === tabGroup.activeId ? 'text-text bg-surface' : 'text-text-muted hover:text-text'
                }`}
              >
                {tw.title}
              </button>
            ) : null
          })}
        </div>
      )}

      {/* Window content */}
      <div className="flex-1 overflow-hidden">
        <WindowContext.Provider
          value={{
            windowId: win.id,
            pushHistory: (route) => pushHistory(win.id, route),
            navigateHistory: (delta) => navigateHistory(win.id, delta),
          }}
        >
          <ErrorBoundary key={contentKey}>
            {Component ? (
              isGatedWindow(win.componentKey) ? (
                <CoreGate feature={gatedWindowLabel(win.componentKey)}>
                  <Component {...(win.initialProps ?? {})} />
                </CoreGate>
              ) : (
                <Component {...(win.initialProps ?? {})} />
              )
            ) : (
              <div className="p-4 text-text-muted text-sm">This window could not be loaded.</div>
            )}
          </ErrorBoundary>
        </WindowContext.Provider>
      </div>

      {/* Resize handles — hidden when maximized (handles are meaningless) */}
      {!win.maximized && (
        <ResizeHandle
          win={win}
          onResize={resizeWindow}
          onMove={moveWindow}
          onFocus={() => focusWindow(win.id)}
        />
      )}
    </motion.div>
  )
}
