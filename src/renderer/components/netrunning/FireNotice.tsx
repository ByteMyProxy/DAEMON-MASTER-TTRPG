import { useState } from 'react'
import { useCombatStore } from '@/state/combatStore'
import { useNetrunningStore } from '@/state/netrunningStore'

/** A burning cyberdeck outside the NET (#569), or the character on fire (#773): it hurts at the end of each Turn until a Meat Action puts it out. */
export function FireNotice({ campaignId }: { campaignId: string }) {
  const onFire = useCombatStore((s) => s.status?.on_fire === true)
  const body = useCombatStore((s) => typeof s.encounter?.combatants.find((c) => c.kind === 'player')?.burning === 'number')
  const { state, error, loading, extinguishFire } = useNetrunningStore()
  const [tried, setTried] = useState(false)
  // During a run the status bar has the button, for a deck that burns
  if (!onFire || (state?.active && (!body || state.status_effects.some((e) => e.type === 'cyberdeck_fire')))) return null
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-sm border border-danger/50 bg-danger/10 px-3 py-2 text-sm text-danger">
      <span>{body ? 'You are' : 'Your cyberdeck is'} on fire: it hurts at the end of each of your Turns until you put it out.</span>
      <button
        type="button"
        disabled={loading}
        onClick={() => { setTried(true); void extinguishFire(campaignId) }}
        className="rounded-sm border border-danger px-3 py-1 text-xs font-semibold uppercase tracking-wide hover:bg-danger/20 disabled:opacity-40"
      >
        Put out the fire (Meat Action)
      </button>
      {tried && error && <span role="alert">{error.replace(/^\w*Error: /, '')}</span>}
    </div>
  )
}
