import { motion } from 'framer-motion'
import type { PlayerRollBlock } from '@shared/types/chat'

interface RollFeedbackProps {
  block: PlayerRollBlock | null
}

export function RollFeedback({ block }: RollFeedbackProps) {
  if (!block) return null

  const isHit = block.hit === true
  const isCrit = block.crit
  const isFumble = block.fumble

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ type: 'spring', stiffness: 400, damping: 25 }}
      className="bg-[#070F1C] border border-[#152233] rounded-sm p-2 font-['JetBrains_Mono',monospace] text-xs"
    >
      <div className="flex items-center gap-2">
        {/* Roll breakdown */}
        <span className="text-[#8BBFD4]">
          {block.stat > 0 && <>{block.stat} stat + </>}
          {block.skill > 0 && <>{block.skill} skill + </>}
          {/* #468: each named term; old fences (no `modifiers`) keep the summed mod text */}
          {block.modifiers && block.modifiers.length > 0
            ? block.modifiers.map((t, i) => <span key={i}>{t.value} {t.label} + </span>)
            : block.modifier !== 0 && <>{block.modifier} mod + </>}
          <span className="text-[#D4EEF8] font-semibold">{block.d10} d10</span>
          {block.explodingD10 != null && (
            <span className="text-[#00FF94]"> + {block.explodingD10} explode</span>
          )}
          {block.penaltyD10 != null && (
            <span className="text-[#FF2040]"> - {block.penaltyD10} penalty</span>
          )}
          <span className="text-[#4A7A9A]"> = </span>
          <span className="text-[#D4EEF8] font-bold">{block.total}</span>
        </span>

        {block.dv != null && (
          <span className="text-[#4A7A9A]">vs DV {block.dv}</span>
        )}

        {/* Result badge */}
        <motion.span
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          transition={{ type: 'spring', stiffness: 500, damping: 20, delay: 0.15 }}
          className="text-[11px] font-bold tracking-[0.15em] uppercase px-2 py-0.5 rounded-sm ml-auto"
          style={{
            color: isCrit ? '#00FF94' : isFumble ? '#FF2040' : isHit ? '#00FF94' : '#FF2040',
            backgroundColor: isCrit ? '#00FF9415' : isFumble ? '#FF204015' : isHit ? '#00FF9415' : '#FF204015',
            border: `1px solid ${isCrit ? '#00FF9430' : isFumble ? '#FF204030' : isHit ? '#00FF9430' : '#FF204030'}`,
          }}
        >
          {isCrit ? 'CRITICAL' : isFumble ? 'FUMBLE' : isHit ? 'HIT' : 'MISS'}
        </motion.span>
      </div>

      {/* Label */}
      <div className="text-[10px] text-[#4A7A9A] mt-1 tracking-[0.1em]">{block.label}</div>
    </motion.div>
  )
}
