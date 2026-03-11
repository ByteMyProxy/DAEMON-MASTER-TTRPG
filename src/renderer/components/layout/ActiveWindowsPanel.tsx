import { motion, AnimatePresence } from 'framer-motion'
import { X } from 'lucide-react'
import { useWindowManagerStore } from '@/state/windowManagerStore'

interface ActiveWindowsPanelProps {
  open: boolean
  onClose: () => void
}

export function ActiveWindowsPanel({ open, onClose }: ActiveWindowsPanelProps) {
  const { windows, focusWindow, closeWindow } = useWindowManagerStore()

  function handleFocus(id: string) {
    focusWindow(id)
    onClose()
  }

  function handleClose(e: React.MouseEvent, id: string) {
    e.stopPropagation()
    closeWindow(id)
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.15 }}
          className="absolute right-2 top-11 z-50 w-64 rounded-none border border-border border-l-2 border-l-amber/50 bg-surface shadow-2xl overflow-hidden"
        >
          <div className="flex items-center justify-between px-3 py-2 border-b border-border">
            <span className="text-xs font-medium text-text-muted uppercase tracking-wider">Active Windows</span>
            {windows.length > 0 && (
              <button
                onClick={() => { windows.forEach((w) => closeWindow(w.id)); onClose() }}
                className="text-xs text-text-muted hover:text-danger transition-colors"
              >
                Close All
              </button>
            )}
          </div>

          {windows.length === 0 ? (
            <div className="px-3 py-4 text-xs text-text-muted text-center">No open windows</div>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              {windows.map((win) => (
                <div
                  key={win.id}
                  onClick={() => handleFocus(win.id)}
                  className="flex items-center justify-between px-3 py-2 cursor-pointer hover:bg-surface-raised transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {win.focused && (
                      <span className="w-1.5 h-1.5 rounded-full bg-neon-cyan shrink-0" />
                    )}
                    {!win.focused && (
                      <span className="w-1.5 h-1.5 rounded-full bg-border shrink-0" />
                    )}
                    <span className={`text-xs truncate ${win.focused ? 'text-text-primary' : 'text-text-muted'}`}>
                      {win.title}
                    </span>
                    {win.minimized && (
                      <span className="text-xs text-text-muted shrink-0">(–)</span>
                    )}
                  </div>
                  <button
                    onClick={(e) => handleClose(e, win.id)}
                    className="ml-2 p-0.5 border border-border hover:border-danger/50 text-text-muted hover:text-danger transition-colors shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
