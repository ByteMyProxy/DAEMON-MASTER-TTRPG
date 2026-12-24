import { motion, AnimatePresence } from 'framer-motion'

interface JackOutModalProps {
  open: boolean
  safeBlockReason?: string | null
  /** Black ICE that hits on an emergency exit. */
  hits?: readonly string[]
  onSafe: () => void
  onUnsafe: () => void
  onCancel: () => void
}

export function JackOutModal({ open, safeBlockReason = null, hits = [], onSafe, onUnsafe, onCancel }: JackOutModalProps) {
  const safeBlocked = safeBlockReason !== null
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[100] flex items-center justify-center"
          onClick={onCancel}
        >
          {/* Backdrop */}
          <div className="absolute inset-0 bg-black/70" />

          {/* Modal */}
          <motion.div
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.9, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="relative z-10 w-[380px] bg-[#070F1C] border border-[#1E3D5C] rounded-sm shadow-2xl"
          >
            {/* Header */}
            <div className="px-4 py-3 border-b border-[#152233]">
              <span className="font-['Rajdhani',sans-serif] text-[12px] font-semibold tracking-[0.15em] text-[#FF2040] uppercase">
                Jack Out Confirmation
              </span>
            </div>

            {/* Body */}
            <div className="p-4">
              <p className="text-[11px] text-[#8BBFD4] font-['JetBrains_Mono',monospace] leading-relaxed mb-4">
                A safe Jack Out costs one NET Action. An emergency exit costs none, but every Black ICE you met that is
                not Derezzed hits you on the way out{hits.length > 0
                  ? `: ${hits.slice(0, 10).join(', ')}${hits.length > 10 ? ` and ${hits.length - 10} more` : ''}.`
                  : '. Right now there is none.'}
              </p>

              <div className="flex flex-col gap-2">
                <button
                  onClick={safeBlocked ? undefined : onSafe}
                  disabled={safeBlocked}
                  title={safeBlockReason ?? undefined}
                  className={`w-full px-4 py-2 text-xs font-semibold tracking-[0.15em] uppercase rounded-sm font-['Rajdhani',sans-serif] transition-colors ${
                    safeBlocked
                      ? 'border border-[#1E3D5C] text-[#2A4A5C] cursor-not-allowed'
                      : 'border border-[#00BFFF]/50 text-[#00BFFF] hover:bg-[#00BFFF]/10 cursor-pointer'
                  }`}
                >
                  Safe Disconnect
                </button>
                {safeBlocked && (
                  <p className="text-[10px] text-[#FF6B00] font-['JetBrains_Mono',monospace] -mt-1">
                    {safeBlockReason}
                  </p>
                )}
                <button
                  onClick={onUnsafe}
                  className="w-full px-4 py-2 text-xs font-semibold tracking-[0.15em] uppercase border border-[#FF2040] bg-[#FF2040]/10 text-[#FF2040] rounded-sm hover:bg-[#FF2040]/20 transition-colors font-['Rajdhani',sans-serif]"
                >
                  Emergency Exit
                </button>
                <button
                  onClick={onCancel}
                  className="w-full px-4 py-1.5 text-[11px] tracking-[0.1em] uppercase text-[#4A7A9A] hover:text-[#8BBFD4] transition-colors font-['Rajdhani',sans-serif]"
                >
                  Cancel
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
