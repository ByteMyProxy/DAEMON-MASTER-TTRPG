import { motion } from 'framer-motion'

interface ICEPursuitBannerProps {
  pursuingIce: string[]
}

export function ICEPursuitBanner({ pursuingIce }: ICEPursuitBannerProps) {
  if (pursuingIce.length === 0) return null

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
        {pursuingIce.join(', ')}
      </span>
    </motion.div>
  )
}
