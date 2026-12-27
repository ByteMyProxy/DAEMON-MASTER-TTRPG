import { useEffect, useState } from 'react'
import type { DefenseView } from '@shared/types/netrun'
import { defenseLine, orderProblem, type DefenseOrder } from '@shared/netrunning/defenses'
import type { PlayerRollBlock } from '@shared/types/chat'
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis'
import { useGmControlled } from '@/components/character/GmControl'
import { useCombatStore } from '@/state/combatStore'
import { useNetrunningStore } from '@/state/netrunningStore'
import { playerRollFromServer } from '@/lib/diceTrayRoll'
import { DEFENSE_BUTTONS } from './ControlledNodes'
import { RollFeedback } from './RollFeedback'

const BUTTON = 'shrink-0 rounded-sm border border-[#00BFFF]/40 px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.1em] text-[#00BFFF] uppercase hover:bg-[#00BFFF]/10 disabled:opacity-50'

/** Reads them again whenever the run or the fight changed: both decide who controls a Defense and whether it stands. */
export function useFetchDefenses(campaignId: string | undefined, on = true): void {
  const fetchDefenses = useNetrunningStore((s) => s.fetchDefenses)
  const run = useNetrunningStore((s) => s.state)
  const encounter = useCombatStore((s) => s.encounter)
  useEffect(() => {
    if (on && campaignId) void fetchDefenses(campaignId)
  }, [on, campaignId, run, encounter, fetchDefenses])
}

/** The Defenses of NET Architectures in play (Core PDF p.213-217): who runs each, and what a character can do in Meatspace. */
export function DefensePanel({ campaignId, fetches = true }: { campaignId: string; /** False where somebody else reads them. */ fetches?: boolean }) {
  const { defenses, defenseAction, loading } = useNetrunningStore()
  const run = useNetrunningStore((s) => s.state)
  const encounter = useCombatStore((s) => s.encounter)
  const gmControlled = useGmControlled(campaignId)
  const [roll, setRoll] = useState<PlayerRollBlock | null>(null)
  const [error, setError] = useState<string | null>(null)

  useFetchDefenses(campaignId, fetches)

  if (defenses.length === 0) return null
  const noTime = gmControlled ? CONTROL_ERRORS.GM : run?.active ? 'Not during a run' : encounter ? 'Not during a fight' : undefined

  const act = async (d: DefenseView, action: 'counter' | DefenseOrder) => {
    setError(null)
    setRoll(null)
    try {
      const { roll: made, countered } = await defenseAction(campaignId, d, action)
      if (made) setRoll({ ...playerRollFromServer(made, `Counter ${d.name}`, made.skill ?? 0).block, hit: countered })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Change failed')
    }
  }

  return (
    <section aria-label="Defenses" className="flex flex-col gap-1.5 rounded-sm border border-[#152233] bg-[#0B1826] px-3 py-2 text-xs text-[#8BBFD4]">
      <h3 className="font-['Rajdhani',sans-serif] font-semibold uppercase tracking-[0.15em] text-[#00BFFF]">Defenses</h3>
      {defenses.map((d) => (
        <div key={`${d.architecture}/${d.id}`} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="text-[#D4EEF8]">{d.name}</span>
          <span title={d.problem}>{defenseLine(d, d.controller)}</span>
          {d.can_counter && <button type="button" className={BUTTON} disabled={loading || noTime !== undefined} title={noTime} aria-label={`Counter ${d.name}`} onClick={() => void act(d, 'counter')}>Counter</button>}
          {d.controller === 'agent' && DEFENSE_BUTTONS.map(({ order, label }) => orderProblem(d, order) === null && (
            <button key={order} type="button" className={BUTTON} disabled={loading || gmControlled} aria-label={`${label} ${d.name}`} onClick={() => void act(d, order)}>{label}</button>
          ))}
          {d.weapons && <span className="w-full break-words">{d.weapons.map((w) => (w.ammo === undefined ? w.name : `${w.name} (${w.ammo} left)`)).join(', ')}</span>}
          {d.on && <span className="w-full break-words text-[#FF2040]">Still on it: {d.on.join(', ')}. It hits again at the end of each of their Turns until they get off.</span>}
          {d.said && <span className="w-full break-words text-[#D4EEF8]">{d.said}</span>}
          {d.ready && <span className="w-full">{d.area ? 'Tell the GM in chat who is in its area.' : 'Make its attack in the Attack form of the Combat window: choose it as the attacker.'}</span>}
        </div>
      ))}
      {defenses.some((d) => d.can_counter) && <p>Countering takes Electronics/Security Tech and minutes of work, so not during a run or a fight. After a failure, try again only when your chances have improved.</p>}
      {defenses.some((d) => d.controller === 'agent') && <p>By Agent: an Action, within 6 m of an access point. {defenses.some((d) => d.controller === 'agent' && !d.weapons) && 'Tell the GM in chat what you use it on.'}</p>}
      <RollFeedback block={roll} outcome={['COUNTERED', 'IT HOLDS']} />
      {error && <span role="alert" className="text-[#FF2040]">{error}</span>}
    </section>
  )
}
