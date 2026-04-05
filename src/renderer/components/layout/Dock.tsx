import { useRef, useEffect } from 'react'
import { Reorder } from 'framer-motion'
import * as Popover from '@radix-ui/react-popover'
import {
  MoreHorizontal, Pin, Dice6, Search,
  MessageSquare, LayoutDashboard, Bot, Users, Swords, Cpu, Map, Globe, Star, BookOpen, Users2, TrendingUp,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ComponentKey } from './componentRegistry'
import { useDockStore, type DockItem } from '@/state/dockStore'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { registerDockIconRef } from '@/lib/dock-refs'
import { DockIcon } from './DockIcon'

function DiceTrayDockButton({ showLabel }: { showLabel: boolean }) {
  const { openWindow, focusWindow } = useWindowManagerStore()
  const win = useWindowManagerStore((s) => s.windows.find((w) => w.componentKey === 'diceTray'))
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    registerDockIconRef('diceTray', buttonRef.current)
    return () => registerDockIconRef('diceTray', null)
  }, [])

  const isRunning = !!win && !win.minimized
  const isMinimized = !!win && win.minimized
  const isFocused = !!win && win.focused

  function handleClick() {
    if (!win) {
      openWindow('diceTray')
    } else {
      focusWindow(win.id)
    }
  }

  const indicatorClass = isFocused && (isRunning || isMinimized)
    ? 'h-6 bg-neon-cyan shadow-[0_0_6px_rgba(0,240,255,0.8)]'
    : isRunning
    ? 'h-4 bg-amber/60'
    : isMinimized
    ? 'h-3 bg-amber/30'
    : 'h-0'

  return (
    <button
      ref={buttonRef}
      onClick={handleClick}
      className="relative w-full flex flex-col items-center justify-center py-1.5 gap-1 rounded-none hover:bg-amber/5 transition-colors group"
      title={showLabel ? undefined : 'Dice Tray'}
    >
      <div className={`absolute left-0 top-1/2 -translate-y-1/2 w-1 transition-all duration-200 ${indicatorClass}`} />
      <Dice6 className={`w-5 h-5 transition-colors ${isFocused ? 'text-neon-cyan' : isRunning || isMinimized ? 'text-text' : 'text-text-muted group-hover:text-text'}`} />
      {showLabel && (
        <span className={`text-[11px] leading-tight transition-colors ${isFocused ? 'text-neon-cyan' : 'text-text-muted group-hover:text-text'}`}>
          Dice
        </span>
      )}
    </button>
  )
}

// Icon mapping for all dockable components
const ICON_MAP: Record<string, LucideIcon> = {
  chat: MessageSquare,
  dashboard: LayoutDashboard,
  agent: Bot,
  character: Users,
  combat: Swords,
  netrunning: Cpu,
  missions: Map,
  world: Globe,
  reputation: Star,
  journal: BookOpen,
  npc: Users2,
  playerIp: TrendingUp,
}

export function Dock({ onOpenPalette }: { onOpenPalette?: () => void }) {
  const { items, showLabels, reorder, togglePin } = useDockStore()
  const { openWindow } = useWindowManagerStore()

  const pinned = items.filter((i) => i.pinned).sort((a, b) => a.order - b.order)
  const unpinned = items.filter((i) => !i.pinned).sort((a, b) => a.order - b.order)

  function handleReorder(reordered: DockItem[]) {
    // Preserve unpinned items; pinned items take orders 0..N-1,
    // unpinned items take orders N..total-1
    const unpinnedItems = items.filter((i) => !i.pinned)
    reorder([...reordered, ...unpinnedItems])
  }

  return (
    <aside className="flex-none w-24 h-full flex flex-col bg-void/80 backdrop-blur-sm border-r border-amber/20 z-40 overflow-hidden">
      {/* Pinned icons — drag to reorder */}
      <Reorder.Group
        as="div"
        axis="y"
        values={pinned}
        onReorder={handleReorder}
        className="flex flex-col gap-1 p-2 flex-1 overflow-y-auto overflow-x-hidden"
        style={{ listStyle: 'none', margin: 0, padding: '8px' }}
      >
        {pinned.map((item) => {
          const Icon = ICON_MAP[item.id]
          if (!Icon) return null
          return (
            <Reorder.Item
              key={item.id}
              value={item}
              as="div"
              dragListener={true}
              className="list-none select-none"
              style={{ listStyle: 'none' }}
              whileDrag={{ scale: 1.05, opacity: 0.9 }}
            >
              <DockIcon
                id={item.id as ComponentKey}
                label={item.label}
                Icon={Icon}
                badge={item.badge}
                showLabel={showLabels}
                onTogglePin={togglePin}
              />
            </Reorder.Item>
          )
        })}
      </Reorder.Group>

      {/* Command Palette trigger — above Dice Tray */}
      <div className="p-2 border-t border-border/30 shrink-0">
        <button
          onClick={onOpenPalette}
          className="relative w-full flex flex-col items-center justify-center py-1.5 gap-1 rounded-none hover:bg-amber/5 transition-colors text-text-muted hover:text-text"
          title="Command Palette (⌘K)"
        >
          <Search className="w-5 h-5" />
          {showLabels && <span className="text-[11px] leading-tight">Search</span>}
        </button>
      </div>

      {/* Dice Tray — always visible, above More */}
      <div className="p-2 border-t border-border/30 shrink-0">
        <DiceTrayDockButton showLabel={showLabels} />
      </div>

      {/* Overflow: unpinned apps */}
      {unpinned.length > 0 && (
        <div className="p-2 border-t border-border/30 shrink-0">
          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                className="w-full flex flex-col items-center justify-center py-1.5 gap-1 rounded-none hover:bg-amber/5 transition-colors text-text-muted hover:text-text"
                title="More apps"
              >
                <MoreHorizontal className="w-5 h-5" />
                {showLabels && (
                  <span className="text-[11px] leading-tight">More</span>
                )}
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="right"
                sideOffset={8}
                className="z-[9999] w-48 rounded-none border border-border border-l-2 border-l-amber/50 bg-surface-raised p-2 shadow-xl"
              >
                <p className="text-[11px] text-text-muted uppercase tracking-widest mb-2 px-1">
                  Unpinned
                </p>
                {unpinned.map((item) => {
                  const Icon = ICON_MAP[item.id]
                  if (!Icon) return null
                  return (
                    <div
                      key={item.id}
                      className="flex items-center gap-2 px-2 py-1.5 hover:bg-amber/5 transition-colors group"
                    >
                      <button
                        className="flex items-center gap-2 flex-1 text-left min-w-0"
                        onClick={() => openWindow(item.id as ComponentKey)}
                      >
                        <Icon className="w-4 h-4 text-text-muted group-hover:text-text shrink-0" />
                        <span className="text-xs text-text-muted group-hover:text-text truncate">
                          {item.label}
                        </span>
                      </button>
                      <button
                        title="Pin to dock"
                        onClick={() => togglePin(item.id as ComponentKey)}
                        className="text-text-muted hover:text-neon-cyan transition-colors shrink-0"
                      >
                        <Pin className="w-3 h-3" />
                      </button>
                    </div>
                  )
                })}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      )}
    </aside>
  )
}
