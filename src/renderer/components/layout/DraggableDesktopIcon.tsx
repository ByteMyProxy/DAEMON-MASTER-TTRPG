import { useRef } from 'react'
import { motion } from 'framer-motion'
import type { LucideIcon } from 'lucide-react'
import { useWindowManagerStore } from '@/state/windowManagerStore'

interface DesktopIconProps {
  componentKey: string
  label: string
  Icon: LucideIcon
}

export function DraggableDesktopIcon({ componentKey, label, Icon }: DesktopIconProps) {
  const { openWindow } = useWindowManagerStore()
  const isDragging = useRef(false)

  return (
    <motion.button
      drag
      dragMomentum={false}
      onDragStart={() => { isDragging.current = true }}
      onDragEnd={() => { setTimeout(() => { isDragging.current = false }, 0) }}
      onClick={() => { if (!isDragging.current) openWindow(componentKey) }}
      className="pointer-events-auto flex flex-col items-center gap-1 w-16 p-2 rounded-lg hover:bg-white/5 active:bg-white/10 cursor-default select-none group"
      whileHover={{ scale: 1.05 }}
      whileTap={{ scale: 0.95 }}
    >
      <div className="w-10 h-10 flex items-center justify-center rounded-lg bg-surface border border-border group-hover:border-neon-cyan/50 transition-colors">
        <Icon className="w-5 h-5 text-neon-cyan" />
      </div>
      <span className="text-xs text-text-muted group-hover:text-text transition-colors text-center leading-tight">
        {label}
      </span>
    </motion.button>
  )
}
