import { useState } from 'react'
import { apiClient } from '@/lib/api'
import { useCombatStore } from '@/state/combatStore'
import { timePassed } from '@/lib/campaignCharacter'
import { isVacuumLoss } from '@shared/combat/hazards'
import { timedPenaltyLines } from '@shared/combat/timedPenalties'

/** STATs a Liche or a Scorpion lowered (#570): what and by whom, and the way to end it. It ends with the next hour that passes. */
export function TimedPenaltyNotice({ campaignId }: { campaignId: string }) {
  const all = useCombatStore((s) => s.status?.timed_penalties)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const penalties = all?.filter((p) => !isVacuumLoss(p)) // #537: those come back with the first breath, not with an hour
  if (!penalties?.length) return null
  const passHour = async () => {
    setBusy(true)
    setError(null)
    try {
      await apiClient.post('/api/game/pass-time', { campaign_id: campaignId, hours: 1 })
      await timePassed(campaignId) // an hour of deck work or repair is over too
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Change failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-sm border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-warning">
      <span>Lowered for an hour, never below 1: {timedPenaltyLines(penalties).join(', ')}.</span>
      <button
        type="button"
        disabled={busy}
        onClick={() => void passHour()}
        className="rounded-sm border border-warning px-3 py-1 text-xs font-semibold uppercase tracking-wide hover:bg-warning/20 disabled:opacity-40"
      >
        1 hour passes
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
