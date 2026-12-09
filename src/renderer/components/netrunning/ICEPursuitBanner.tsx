import { motion } from 'framer-motion'
import type { NetFloor } from '@shared/types/netrun'
import { pursuitSummary, pursuitText } from '@shared/data/pursuit'

interface ICEPursuitBannerProps {
  floors: NetFloor[]
}

/** #395: the first 20 pursuing names plus the count of the rest (every pursuer still acts). */
export function ICEPursuitBanner({ floors }: ICEPursuitBannerProps) {
  const { names, more } = pursuitSummary(floors)
  if (names.length === 0) return null

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      className="border-l-2 border-[#FF6B00] bg-[#FF6B00]/5 px-3 py-1.5 flex items-center gap-2 font-['JetBrains_Mono',monospace] text-xs"
    >
      <motion.span
        animate={{ opacity: [1, 0.4, 1] }}
        transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut' }}
        className="text-[#FF6B00] font-bold tracking-[0.15em] uppercase"
      >
        &#9650; Pursuit
      </motion.span>
      <span className="text-[#8BBFD4]">
        {pursuitText(names, more)}
      </span>
    </motion.div>
  )
}
