import { AnimatePresence, motion } from 'framer-motion'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { useSnapPreviewStore } from '@/state/snapPreviewStore'
import { WindowFrame } from './WindowFrame'

export function DesktopCanvas() {
  const { windows } = useWindowManagerStore()
  const snapPreviewZone = useSnapPreviewStore((s) => s.zone)

  return (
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
  )
}
