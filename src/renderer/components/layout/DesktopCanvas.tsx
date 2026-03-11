import { AnimatePresence, motion } from 'framer-motion'
import * as ContextMenu from '@radix-ui/react-context-menu'
import {
  MessageSquare, LayoutDashboard, Bot, Users, Swords, Cpu, Map, Globe, Star,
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
]

export function DesktopCanvas() {
  const { windows, openWindow } = useWindowManagerStore()
  const snapPreviewZone = useSnapPreviewStore((s) => s.zone)

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div className="relative flex-1 overflow-hidden bg-void w-full h-full">
          {/* Snap zone preview overlay */}
          <AnimatePresence>
            {snapPreviewZone && (
              <motion.div
                key={snapPreviewZone}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.1 }}
                className={`absolute top-0 bottom-0 w-1/2 pointer-events-none z-[150] border-2 border-neon-cyan/40 bg-neon-cyan/[0.07] ${
                  snapPreviewZone === 'left' ? 'left-0' : 'right-0'
                }`}
                style={{ boxShadow: 'inset 0 0 40px 0 rgba(0,255,255,0.06)' }}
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
        <ContextMenu.Content className="z-[9999] w-48 rounded-md border border-border bg-surface-raised p-1 shadow-xl">
          <p className="text-[9px] text-text-muted uppercase tracking-widest px-2 py-1">
            Open App
          </p>
          {CANVAS_APPS.map(({ key, label, Icon }) => (
            <ContextMenu.Item
              key={key}
              onSelect={() => openWindow(key)}
              className="flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-xs text-text-muted outline-none hover:bg-border hover:text-text"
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
