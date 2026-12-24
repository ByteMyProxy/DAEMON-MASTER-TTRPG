import { useState } from 'react'
import { motion } from 'framer-motion'
import type { ActiveProgram } from '@shared/types/netrun'
import type { PlayerRollBlock } from '@shared/types/chat'
import { NETRUN_ERRORS, depthDelta, foeHealth, isDemon, isLocked, isRunner, netActionsForRank, slideFloors, type Foe } from '@shared/netrunning/rules'
import { iceAttackProblem, iceClass, type IceClass } from '@shared/netrunning/programEffects'
import { timedPenaltyLines } from '@shared/combat/timedPenalties'
import { getBlackICEByType, getProgramByName } from '@shared/data/GameDataLoader'
import { useCampaignStore } from '@/state/campaignStore'
import { useCatalogStore } from '@/state/catalogStore'
import { RollFeedback } from './RollFeedback'
import { ABILITY_ROLLS, useNetrunningStore } from '@/state/netrunningStore'

function RezBar({ current, max, color = '#00BFFF' }: { current: number; max: number; color?: string }) {
  const pct = max > 0 ? (current / max) * 100 : 0
  const barColor = pct > 50 ? color : pct > 25 ? '#FF6B00' : '#FF2040'
  return (
    <div className="h-[3px] bg-[#152233] rounded-[1px] overflow-hidden w-full">
      <motion.div
        initial={{ width: 0 }}
        animate={{ width: `${pct}%` }}
        transition={{ duration: 0.4, ease: 'easeOut' }}
        style={{ height: '100%', background: barColor, borderRadius: 1 }}
      />
    </div>
  )
}

function PanelHeader({ label, accent }: { label: string; accent?: string }) {
  return (
    <div className="px-[10px] py-[4px] border-b border-[#152233] flex justify-between items-center">
      <span className="font-['Rajdhani',sans-serif] text-xs font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">{label}</span>
      {accent && <span className="text-[11px] text-[#4A7A9A] tracking-[0.1em]">{accent}</span>}
    </div>
  )
}

interface ICEEncounterPanelProps {
  ice: Foe | null
  isPursuing?: boolean
  lastRoll: PlayerRollBlock | null
  /** Why no NET Action can be spent now, or null. */
  netBlocked: string | null
}

const ICE_CLASS_COLORS: Record<IceClass, string> = {
  'anti-personnel': '#FF6B00',
  'anti-program': '#00BFFF',
}

const outcomeOf = (label: string): readonly [string, string] | undefined => (
  label.startsWith('Slide vs ') ? ['ESCAPED', 'CAUGHT'] : Object.values(ABILITY_ROLLS).find((a) => a.label === label)?.outcome
)

export function ICEEncounterPanel({ ice, isPursuing = false, lastRoll, netBlocked }: ICEEncounterPanelProps) {
  const { state, fightIce, slideIce, loading: busy } = useNetrunningStore()
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id)
  useCatalogStore((c) => c.snapshotVersion) // the attack rules read the catalog
  const [showAttackerPicker, setShowAttackerPicker] = useState(false)
  const [showFloorPicker, setShowFloorPicker] = useState(false)

  const demon = ice && isDemon(ice) ? ice : null
  const runner = ice && isRunner(ice) ? ice : null
  const kind = demon ? 'Demon' : runner ? 'Netrunner' : null
  const iceKind = ice && !isDemon(ice) && !isRunner(ice) && iceClass(getBlackICEByType(ice.type))
  const stats: [string, number][] = !ice ? []
    : isDemon(ice) ? [['Interface', ice.interface], ['NET Actions', ice.net_actions], ['Combat Number', ice.combat_number]]
    : isRunner(ice) ? [['Interface', ice.interface], ['NET Actions', netActionsForRank(ice.interface)]]
    : [['per', ice.per], ['spd', ice.spd], ['atk', ice.atk], ['def', ice.def]]
  const programs = state?.programs ?? []
  const available = programs.filter((p) => iceAttackProblem(p, getProgramByName, runner ?? undefined) === null)
  const attackers = programs.filter((p) => p.type === 'attacker')
  const noAttacker = available.length > 0 ? null
    : attackers.length === 0 ? 'No Attacker in the deck.'
    : iceAttackProblem(attackers[0], getProgramByName, runner ?? undefined)
  const running = runner?.programs.filter((p) => p.status === 'rezzed') ?? []
  const effects = runner?.status_effects ?? []
  const fewer = effects.reduce((sum, e) => (e.type === 'net_actions_penalty' ? sum + e.value : sum), 0)
  const fire = effects.find((e) => e.type === 'cyberdeck_fire')
  const conditions = !runner ? [] : [
    ...(fire ? [`Cyberdeck on fire: ${fire.value} HP at the end of their Turn`] : []),
    ...(isLocked({ status_effects: effects, turn_number: state?.turn_number ?? 0 }) ? ['Held: no safe Jack Out'] : []),
    ...(fewer > 0 ? [`${fewer} NET Action${fewer > 1 ? 's' : ''} fewer on their next Turn`] : []),
    ...timedPenaltyLines(runner.timed_penalties ?? []),
  ]
  const atkOf = (p: ActiveProgram) => getProgramByName(p.name)?.stats?.atk ?? 0

  function fight(using: ActiveProgram | 'zap') {
    setShowAttackerPicker(false)
    if (campaignId && ice) void fightIce(campaignId, using, ice)
  }

  function handleAttackClick() {
    if (available.length > 1) setShowAttackerPicker((s) => !s)
    else if (available[0]) fight(available[0])
  }

  const floors = state ? slideFloors(state) : []

  function slide(floor: number) {
    setShowFloorPicker(false)
    if (campaignId && ice && !isDemon(ice) && !isRunner(ice)) void slideIce(campaignId, ice, floor)
  }

  function handleSlideClick() {
    if (floors.length > 1) setShowFloorPicker((s) => !s)
    else if (floors.length === 1) slide(floors[0])
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="bg-[#0B1826] border border-[#152233] rounded-sm overflow-hidden"
    >
      <PanelHeader label={kind ? `${kind} Encounter` : 'ICE Encounter'} accent={isPursuing ? 'PURSUING' : undefined} />

      {!ice ? (
        <div className="p-6 flex items-center justify-center">
          <span className="font-['JetBrains_Mono',monospace] text-[11px] text-[#4A7A9A] tracking-[0.1em] uppercase">
            No Active Threat
          </span>
        </div>
      ) : (
        <div className="p-3">
          {/* ICE Header */}
          <div className="flex items-center gap-2 mb-2">
            <span className="font-['Rajdhani',sans-serif] text-[16px] font-bold text-[#FF2040] uppercase tracking-[0.1em]">
              {ice.name}
            </span>
            {isPursuing ? (
              <span
                className="text-[10px] font-bold tracking-[0.1em] uppercase px-1.5 py-0.5 rounded-sm"
                style={{ color: '#FF6B00', backgroundColor: '#FF6B0015', border: '1px solid #FF6B0030' }}
              >
                pursuing
              </span>
            ) : kind ? (
              <span
                className="text-[10px] font-bold tracking-[0.1em] uppercase px-1.5 py-0.5 rounded-sm"
                style={{ color: '#CC00FF', backgroundColor: '#CC00FF15', border: '1px solid #CC00FF30' }}
              >
                {kind}
              </span>
            ) : iceKind && (
              <span
                className="text-[10px] font-bold tracking-[0.1em] uppercase px-1.5 py-0.5 rounded-sm"
                style={{ color: ICE_CLASS_COLORS[iceKind], backgroundColor: `${ICE_CLASS_COLORS[iceKind]}15`, border: `1px solid ${ICE_CLASS_COLORS[iceKind]}30` }}
              >
                {iceKind.replace('-', ' ')}
              </span>
            )}
          </div>

          {/* REZ bar */}
          <div className="mb-3">
            <div className="flex items-center justify-between text-[11px] text-[#4A7A9A] mb-0.5 font-['JetBrains_Mono',monospace]">
              <span>{runner ? 'HP' : 'REZ'}</span>
              <span>{foeHealth(ice).current} / {foeHealth(ice).max}</span>
            </div>
            <RezBar current={foeHealth(ice).current} max={foeHealth(ice).max} color="#FF2040" />
          </div>

          {/* Stats grid */}
          <div className={`grid gap-2 mb-3 ${stats.length === 2 ? 'grid-cols-2' : stats.length === 3 ? 'grid-cols-3' : 'grid-cols-4'}`}>
            {stats.map(([stat, value]) => (
              <div key={stat} className="text-center">
                <div className="text-[10px] text-[#4A7A9A] tracking-[0.15em] uppercase font-['Rajdhani',sans-serif]">
                  {stat}
                </div>
                <div className="text-[14px] text-[#D4EEF8] font-bold font-['JetBrains_Mono',monospace]">
                  {value}
                </div>
              </div>
            ))}
          </div>

          {runner && running.length > 0 && (
            <div className="text-[11px] text-[#CC00FF] font-['JetBrains_Mono',monospace] mb-3">
              Running: {running.map((p) => `${p.name}${p.rez ? ` ${p.rez.current}/${p.rez.max}` : ''}`).join(', ')}
            </div>
          )}

          {runner?.hardware && runner.hardware.length > 0 && (
            <div className="text-[11px] text-[#8BBFD4] font-['JetBrains_Mono',monospace] mb-3">Hardware: {runner.hardware.join(', ')}</div>
          )}
          {conditions.length > 0 && (
            <ul aria-label="Conditions" className="text-[11px] text-[#FF6B00] font-['JetBrains_Mono',monospace] mb-3">
              {conditions.map((c, i) => <li key={i}>{c}</li>)}
            </ul>
          )}

          {/* Effects */}
          {!isDemon(ice) && !isRunner(ice) && ice.effects && ice.effects.length > 0 && (
            <div className="text-[11px] text-[#FF6B00] font-['JetBrains_Mono',monospace] mb-3 italic">
              {ice.effects.join(', ')}
            </div>
          )}

          {/* Action buttons */}
          {(() => {
            const slideTried = state?.slide_failed_this_turn === true
            const slideReason = demon ? NETRUN_ERRORS.DEMON_SLIDE : runner ? NETRUN_ERRORS.RUNNER_SLIDE : slideTried ? NETRUN_ERRORS.SLIDE_USED : netBlocked ?? (floors.length === 0 ? NETRUN_ERRORS.SLIDE_NOWHERE : undefined)
            const slideBlocked = slideReason !== undefined
            return (
              <div className="mb-3">
                {showFloorPicker && !slideBlocked && state && (
                  <div className="mb-1.5 flex flex-wrap items-center gap-1.5 rounded-sm border border-[#FF6B00]/30 bg-[#0D1F36] p-2">
                    <span className="text-[10px] text-[#FF6B00]/80 font-['Rajdhani',sans-serif] tracking-[0.1em]">Slide to</span>
                    {floors.map((i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => slide(i)}
                        disabled={busy}
                        className="disabled:opacity-50 px-2 py-1 text-[11px] font-semibold border border-[#FF6B00]/50 text-[#FF6B00] rounded-sm hover:bg-[#FF6B00]/10 transition-colors font-['Rajdhani',sans-serif]"
                      >
                        {depthDelta(state.floors, i, state.current_floor) < 0 ? 'Up' : 'Down'} to floor {state.floors[i].level}
                      </button>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-3 gap-1.5 mb-1.5">
                  {showAttackerPicker ? (
                    <div className="bg-[#0D1F36] border border-[#FF2040]/30 rounded-sm p-2 flex flex-col gap-1">
                      <div className="text-[9px] text-[#FF2040]/70 tracking-[0.15em] uppercase font-['Rajdhani',sans-serif] mb-0.5">
                        Select Program
                      </div>
                      {available.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => fight(p)}
                          disabled={busy || netBlocked !== null}
                          className="disabled:opacity-50 py-1 px-1.5 text-[10px] text-left font-semibold tracking-[0.08em] border border-[#FF2040]/40 text-[#FF2040] rounded-sm hover:bg-[#FF2040]/10 transition-colors font-['Rajdhani',sans-serif] flex justify-between items-center"
                        >
                          <span>{p.name}</span>
                          <span className="text-[9px] text-[#FF2040]/50">ATK +{atkOf(p)}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <button
                      onClick={handleAttackClick}
                      disabled={busy || netBlocked !== null || noAttacker !== null}
                      title={netBlocked ?? noAttacker ?? undefined}
                      className="disabled:opacity-50 py-1.5 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#FF2040] bg-[#FF2040]/10 text-[#FF2040] rounded-sm hover:bg-[#FF2040]/20 transition-colors font-['Rajdhani',sans-serif]"
                    >
                      <div>Attack</div>
                      <div className="text-[9px] text-[#FF2040]/60 font-normal">
                        {available.length === 1 ? `${available[0].name} +${atkOf(available[0])}` : available.length > 1 ? 'Pick a program' : 'No program ready'}
                      </div>
                    </button>
                  )}
                  <button
                    onClick={() => fight('zap')}
                    disabled={busy || netBlocked !== null}
                    title={netBlocked ?? undefined}
                    className="disabled:opacity-50 py-1.5 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#00BFFF]/50 text-[#00BFFF] rounded-sm hover:bg-[#00BFFF]/10 transition-colors font-['Rajdhani',sans-serif]"
                  >
                    <div>Zap</div>
                    <div className="text-[9px] text-[#00BFFF]/60 font-normal">{runner ? '1d6 to the brain' : '1d6 REZ, no program'}</div>
                  </button>
                  <button
                    disabled={slideBlocked || busy}
                    onClick={handleSlideClick}
                    title={slideReason}
                    aria-expanded={floors.length > 1 ? showFloorPicker : undefined}
                    className={`py-1.5 text-[11px] font-semibold tracking-[0.15em] uppercase rounded-sm transition-colors font-['Rajdhani',sans-serif] ${
                      slideBlocked
                        ? 'border border-[#FF6B00]/20 text-[#FF6B00]/30 cursor-not-allowed'
                        : 'border border-[#FF6B00]/50 text-[#FF6B00] hover:bg-[#FF6B00]/10 cursor-pointer'
                    }`}
                  >
                    <div>Slide</div>
                    <div className={`text-[9px] font-normal ${slideBlocked ? 'text-[#FF6B00]/25' : 'text-[#FF6B00]/60'}`}>
                      {kind ? `Not from a ${kind}` : slideTried ? 'Already tried this Turn' : netBlocked ? 'No NET Action now' : floors.length === 0 ? 'No floor to go to' : 'Interface vs PER+d10'}
                    </div>
                  </button>
                </div>
                <div className="text-[10px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] text-center">
                  {demon ? 'At the start of every Round it Zaps you with its NET Actions, wherever you are' : runner ? 'On their Turn they use every NET Action against you, wherever you are' : 'It attacks by itself at the start of every Round'}
                </div>
              </div>
            )
          })()}

        </div>
      )}

      {/* Stays after the roll that took the last ICE out */}
      {lastRoll && <div className="px-3 pb-3"><RollFeedback block={lastRoll} outcome={outcomeOf(lastRoll.label)} /></div>}
    </motion.div>
  )
}
