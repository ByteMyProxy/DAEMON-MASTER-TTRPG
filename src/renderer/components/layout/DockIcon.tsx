import { useRef, useEffect } from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import type { LucideIcon } from 'lucide-react'
import type { ComponentKey } from './componentRegistry'
import { useDockStore } from '@/state/dockStore'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { registerDockIconRef } from '@/lib/dock-refs'

interface DockIconProps {
  id: ComponentKey
  label: string
  Icon: LucideIcon
  badge?: number
  showLabel?: boolean
  onTogglePin: (id: ComponentKey) => void
}

export function DockIcon({ id, label, Icon, badge, showLabel, onTogglePin }: DockIconProps) {
  const { openWindow, focusWindow, closeWindow } = useWindowManagerStore()
  const win = useWindowManagerStore((s) => s.windows.find((w) => w.componentKey === id))

  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    registerDockIconRef(id, buttonRef.current)
    return () => registerDockIconRef(id, null)
  }, [id])

  const isRunning = !!win && !win.minimized
  const isMinimized = !!win && win.minimized
  const isFocused = !!win && win.focused

  function handleClick() {
    if (!win) {
      openWindow(id)
    } else if (win.minimized) {
      // Un-minimize by focusing (windowManagerStore handles this)
      focusWindow(win.id)
    } else {
      focusWindow(win.id)
    }
  }

  // Left-edge running indicator state
  const indicatorClass = isFocused && (isRunning || isMinimized)
    ? 'h-6 bg-neon-cyan shadow-[0_0_6px_rgba(0,240,255,0.8)]'
    : isRunning
    ? 'h-4 bg-amber/60'
    : isMinimized
    ? 'h-3 bg-amber/30'
    : 'h-0'

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <button
          ref={buttonRef}
          onClick={handleClick}
          className="relative flex flex-col items-center justify-center w-full py-1.5 gap-1 rounded-none hover:bg-amber/5 transition-colors group"
          title={showLabel ? undefined : label}
        >
          {/* Left-edge running indicator */}
          <div
            className={`absolute left-0 top-1/2 -translate-y-1/2 w-1 transition-all duration-200 ${indicatorClass}`}
          />

          {/* Icon */}
          <div className="relative">
            <Icon
              className={`w-5 h-5 transition-colors ${
                isFocused ? 'text-neon-cyan' : isRunning || isMinimized ? 'text-text' : 'text-text-muted group-hover:text-text'
              }`}
            />
            {/* Badge */}
            {badge !== undefined && badge > 0 && (
              <div className="absolute -top-1.5 -right-1.5 min-w-[14px] h-[14px] flex items-center justify-center rounded-full bg-warning text-void text-[9px] font-bold px-0.5">
                {badge > 99 ? '99+' : badge}
              </div>
            )}
          </div>

          {/* Label */}
          {showLabel && (
            <span className={`text-[11px] leading-tight truncate max-w-full px-1 transition-colors ${
              isFocused ? 'text-neon-cyan' : 'text-text-muted group-hover:text-text'
            }`}>
              {label}
            </span>
          )}
        </button>
      </ContextMenu.Trigger>

      <ContextMenu.Portal>
        <ContextMenu.Content className="z-[9999] min-w-[140px] rounded-none border border-border border-l-2 border-l-amber/50 bg-surface-raised p-1 shadow-xl">
          {!win ? (
            <ContextMenu.Item
              onSelect={() => openWindow(id)}
              className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
            >
              Open
            </ContextMenu.Item>
          ) : (
            <>
              <ContextMenu.Item
                onSelect={() => focusWindow(win.id)}
                className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
              >
                Focus
              </ContextMenu.Item>
              <ContextMenu.Item
                onSelect={() => closeWindow(win.id)}
                className="flex cursor-pointer select-none items-center px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-danger/20 hover:text-danger"
              >
                Close
              </ContextMenu.Item>
            </>
          )}
          <ContextMenu.Separator className="my-1 h-px bg-amber/15" />
          <ContextMenu.Item
            onSelect={() => onTogglePin(id)}
            className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-xs text-text-muted outline-none hover:bg-border hover:text-text"
          >
            Unpin
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
