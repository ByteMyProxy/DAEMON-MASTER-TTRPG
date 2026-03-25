import { AnimatePresence, motion } from 'framer-motion'
import * as ContextMenu from '@radix-ui/react-context-menu'
import {
  MessageSquare, LayoutDashboard, Bot, Users, Swords, Cpu, Map, Globe, Star,
  Layout, Minus, Maximize2, BookOpen, Dice6, Users2, TrendingUp,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { useSnapPreviewStore } from '@/state/snapPreviewStore'
import type { ComponentKey } from './componentRegistry'
import { WindowFrame } from './WindowFrame'

const CANVAS_APPS: Array<{ key: ComponentKey; label: string; Icon: LucideIcon }> = [
  { key: 'chat',       label: 'Chat',       Icon: MessageSquare },
  { key: 'dashboard',  label: 'Session Hub', Icon: LayoutDashboard },
  { key: 'agent',      label: 'Agent',      Icon: Bot },
  { key: 'character',  label: 'Dossier',    Icon: Users },
  { key: 'combat',     label: 'Combat',     Icon: Swords },
  { key: 'netrunning', label: 'Netrunning', Icon: Cpu },
  { key: 'missions',   label: 'Missions',   Icon: Map },
  { key: 'world',      label: 'World',      Icon: Globe },
  { key: 'reputation', label: 'Reputation', Icon: Star },
  { key: 'journal',    label: 'Journal',    Icon: BookOpen },
  { key: 'diceTray',   label: 'Dice Tray',  Icon: Dice6 },
  { key: 'npc',        label: 'NPCs',        Icon: Users2 },
  { key: 'playerIp',  label: 'Player IP',  Icon: TrendingUp },
]

export function DesktopCanvas() {
  const { windows, openWindow, minimizeAll, restoreAll, arrangeTile } = useWindowManagerStore()
  const snapPreviewZone = useSnapPreviewStore((s) => s.zone)

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div className="relative flex-1 overflow-hidden bg-void w-full h-full canvas-scanline">
          {/* Tactical grid */}
          <div className="absolute inset-0 canvas-grid opacity-[0.03] pointer-events-none z-0" />
          {/* Radial vignette */}
          <div
            className="absolute inset-0 pointer-events-none z-0"
            style={{ background: 'radial-gradient(ellipse at center, transparent 50%, rgba(0,0,0,0.35) 100%)' }}
          />
          {/* Snap zone preview overlay */}
          <AnimatePresence>
            {snapPreviewZone && (
              <motion.div
                key={snapPreviewZone}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.1 }}
                className={[
                  'absolute pointer-events-none z-[9999] border-2 border-dashed border-neon-cyan/50',
                  snapPreviewZone === 'full'
                    ? 'inset-0'
                    : snapPreviewZone === 'left'
                      ? 'top-0 bottom-0 left-0 w-1/2'
                      : 'top-0 bottom-0 right-0 w-1/2',
                ].join(' ')}
                style={{ boxShadow: 'inset 0 0 60px 0 rgba(0,240,255,0.04)' }}
              />
            )}
          </AnimatePresence>

          <AnimatePresence>
            {windows.map((win) => (
              <WindowFrame key={win.id} window={win} />
            ))}
          </AnimatePresence>
        </div>
      </ContextMenu.Trigger>

      <ContextMenu.Portal>
        <ContextMenu.Content className="z-[9999] w-48 rounded-none border border-border border-l-2 border-l-amber/50 bg-surface-raised p-1 shadow-xl">
          {/* Window management commands */}
          <ContextMenu.Item
            onSelect={() => arrangeTile()}
            className="flex cursor-pointer select-none items-center gap-2 px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
          >
            <Layout className="w-4 h-4 shrink-0" />
            Arrange Windows
          </ContextMenu.Item>
          <ContextMenu.Item
            onSelect={() => minimizeAll()}
            className="flex cursor-pointer select-none items-center gap-2 px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
          >
            <Minus className="w-4 h-4 shrink-0" />
            Minimize All
          </ContextMenu.Item>
          <ContextMenu.Item
            onSelect={() => restoreAll()}
            className="flex cursor-pointer select-none items-center gap-2 px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
          >
            <Maximize2 className="w-4 h-4 shrink-0" />
            Restore All
          </ContextMenu.Item>

          {/* Separator between management and app launcher */}
          <ContextMenu.Separator className="my-1 h-px bg-amber/15" />

          {/* Existing "Open App" section — unchanged */}
          <p className="text-[11px] text-text-muted uppercase tracking-widest px-2 py-1">
            Open App
          </p>
          {CANVAS_APPS.map(({ key, label, Icon }) => (
            <ContextMenu.Item
              key={key}
              onSelect={() => openWindow(key)}
              className="flex cursor-pointer select-none items-center gap-2 px-2 py-1.5 text-xs uppercase tracking-wide text-text-muted outline-none hover:bg-border hover:text-text"
            >
              <Icon className="w-4 h-4 shrink-0" />
              {label}
            </ContextMenu.Item>
          ))}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
