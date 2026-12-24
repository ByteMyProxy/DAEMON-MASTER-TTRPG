import { motion } from 'framer-motion'
import type { PlayerRollBlock } from '@shared/types/chat'

interface RollFeedbackProps {
  block: PlayerRollBlock | null
  /** What a success and a failure are called. */
  outcome?: readonly [string, string]
}

export function RollFeedback({ block, outcome = ['HIT', 'MISS'] }: RollFeedbackProps) {
  if (!block) return null

  // A resolved roll shows its result; a natural 10 or 1 is only the headline while the result is not known
  const result = block.hit !== undefined ? outcome[block.hit ? 0 : 1] : block.crit ? 'CRITICAL' : block.fumble ? 'FUMBLE' : null
  const color = block.hit ?? result === 'CRITICAL' ? '#00FF94' : '#FF2040'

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
        {result && <motion.span
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          transition={{ type: 'spring', stiffness: 500, damping: 20, delay: 0.15 }}
          className="text-[11px] font-bold tracking-[0.15em] uppercase px-2 py-0.5 rounded-sm ml-auto"
          style={{ color, backgroundColor: `${color}15`, border: `1px solid ${color}30` }}
        >
          {result}
        </motion.span>}
      </div>

      {/* Label */}
      <div className="text-[10px] text-[#4A7A9A] mt-1 tracking-[0.1em]">{block.label}</div>
    </motion.div>
  )
}
