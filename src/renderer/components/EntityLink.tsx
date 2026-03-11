import { useWindowManagerStore } from '@/state/windowManagerStore'
import type { EntityCandidate } from '@/lib/entityTokenizer'

export function EntityLink({ candidate, text }: { candidate: EntityCandidate; text: string }) {
  const openWindow = useWindowManagerStore((s) => s.openWindow)
  return (
    <button
      onClick={() => openWindow(candidate.componentKey, candidate.props)}
      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-xs
        bg-neon-cyan/10 text-neon-cyan border border-neon-cyan/30
        hover:bg-neon-cyan/20 transition-colors font-mono"
    >
      {text}
    </button>
  )
}
