import { useState } from 'react'
import { motion } from 'framer-motion'
import type { ICENode, ActiveProgram } from '@shared/types/netrun'
import type { PlayerRollBlock } from '@shared/types/chat'
import { NETRUN_ERRORS } from '@shared/netrunning/rules'
import { iceAttackProblem } from '@shared/netrunning/programEffects'
import { getProgramByName } from '@shared/data/GameDataLoader'
import { useCampaignStore } from '@/state/campaignStore'
import { useCatalogStore } from '@/state/catalogStore'
import { RollFeedback } from './RollFeedback'
import { useNetrunningStore } from '@/state/netrunningStore'
import { useInterfaceRollStore } from '@/state/interfaceRollStore'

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
  ice: ICENode | null
  isPursuing?: boolean
  interfaceRank: number
  lastRoll: PlayerRollBlock | null
}

const ICE_CLASS_COLORS: Record<string, string> = {
  'anti-personnel': '#FF6B00',
  'anti-program': '#00BFFF',
}

function classifyIce(type: string): string {
  // Anti-Program: deals damage to Programs (Dragon, Killer, Sabertooth) — RAG/PDF-verified
  const antiProgram = ['dragon', 'killer', 'sabertooth']
  return antiProgram.includes(type) ? 'anti-program' : 'anti-personnel'
}

export function ICEEncounterPanel({ ice, isPursuing = false, interfaceRank, lastRoll }: ICEEncounterPanelProps) {
  const { state, fightIce, loading } = useNetrunningStore()
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id)
  useCatalogStore((c) => c.snapshotVersion) // the attack rules read the catalog
  const roll = useInterfaceRollStore((s) => s.roll)
  const rolling = useInterfaceRollStore((s) => s.busy)
  const busy = rolling || loading
  const error = useInterfaceRollStore((s) => (s.errorFor === 'ice' ? s.error : null))
  const [showAttackerPicker, setShowAttackerPicker] = useState(false)

  const programs = state?.programs ?? []
  const available = programs.filter((p) => iceAttackProblem(p, getProgramByName) === null)
  const attackers = programs.filter((p) => p.type === 'attacker')
  const noAttacker = available.length > 0 ? null
    : attackers.length === 0 ? 'No Attacker in the deck.'
    : iceAttackProblem(attackers[0], getProgramByName)
  const atkOf = (p: ActiveProgram) => getProgramByName(p.name)?.stats?.atk ?? 0

  function fight(using: ActiveProgram | 'zap') {
    setShowAttackerPicker(false)
    if (campaignId && ice) void fightIce(campaignId, using, ice)
  }

  function handleAttackClick() {
    if (available.length > 1) setShowAttackerPicker((s) => !s)
    else if (available[0]) fight(available[0])
  }

  // The player sends the roll card and the GM's ice_combat fence resolves it (the server takes it over in #572)
  function handleSlide() {
    void roll('ice', { label: `Slide vs ${ice?.name ?? 'ICE'} PER`, rank: interfaceRank })
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="bg-[#0B1826] border border-[#152233] rounded-sm overflow-hidden"
    >
      <PanelHeader label="ICE Encounter" accent={isPursuing ? 'PURSUING' : undefined} />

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
            ) : (
              <span
                className="text-[10px] font-bold tracking-[0.1em] uppercase px-1.5 py-0.5 rounded-sm"
                style={{
                  color: ICE_CLASS_COLORS[classifyIce(ice.type)] ?? '#8BBFD4',
                  backgroundColor: `${ICE_CLASS_COLORS[classifyIce(ice.type)] ?? '#8BBFD4'}15`,
                  border: `1px solid ${ICE_CLASS_COLORS[classifyIce(ice.type)] ?? '#8BBFD4'}30`,
                }}
              >
                {classifyIce(ice.type).replace('-', ' ')}
              </span>
            )}
          </div>

          {/* REZ bar */}
          <div className="mb-3">
            <div className="flex items-center justify-between text-[11px] text-[#4A7A9A] mb-0.5 font-['JetBrains_Mono',monospace]">
              <span>REZ</span>
              <span>{ice.rez.current} / {ice.rez.max}</span>
            </div>
            <RezBar current={ice.rez.current} max={ice.rez.max} color="#FF2040" />
          </div>

          {/* Stats grid */}
          <div className="grid grid-cols-4 gap-2 mb-3">
            {(['per', 'spd', 'atk', 'def'] as const).map((stat) => (
              <div key={stat} className="text-center">
                <div className="text-[10px] text-[#4A7A9A] tracking-[0.15em] uppercase font-['Rajdhani',sans-serif]">
                  {stat}
                </div>
                <div className="text-[14px] text-[#D4EEF8] font-bold font-['JetBrains_Mono',monospace]">
                  {ice[stat]}
                </div>
              </div>
            ))}
          </div>

          {/* Effects */}
          {ice.effects && ice.effects.length > 0 && (
            <div className="text-[11px] text-[#FF6B00] font-['JetBrains_Mono',monospace] mb-3 italic">
              {ice.effects.join(', ')}
            </div>
          )}

          {/* Action buttons */}
          {(() => {
            const spent = (state?.net_actions_remaining ?? 0) < 1
            const slideTried = state?.slide_failed_this_turn === true
            const slideBlocked = slideTried || spent
            return (
              <div className="mb-3">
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
                          disabled={busy || spent}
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
                      disabled={busy || spent || noAttacker !== null}
                      title={spent ? NETRUN_ERRORS.NO_NET_ACTIONS : noAttacker ?? undefined}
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
                    disabled={busy || spent}
                    title={spent ? NETRUN_ERRORS.NO_NET_ACTIONS : undefined}
                    className="disabled:opacity-50 py-1.5 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#00BFFF]/50 text-[#00BFFF] rounded-sm hover:bg-[#00BFFF]/10 transition-colors font-['Rajdhani',sans-serif]"
                  >
                    <div>Zap</div>
                    <div className="text-[9px] text-[#00BFFF]/60 font-normal">1d6 REZ, no program</div>
                  </button>
                  <button
                    disabled={slideBlocked || busy}
                    onClick={() => !slideBlocked && handleSlide()}
                    className={`py-1.5 text-[11px] font-semibold tracking-[0.15em] uppercase rounded-sm transition-colors font-['Rajdhani',sans-serif] ${
                      slideBlocked
                        ? 'border border-[#FF6B00]/20 text-[#FF6B00]/30 cursor-not-allowed'
                        : 'border border-[#FF6B00]/50 text-[#FF6B00] hover:bg-[#FF6B00]/10 cursor-pointer'
                    }`}
                  >
                    <div>Slide</div>
                    <div className={`text-[9px] font-normal ${slideBlocked ? 'text-[#FF6B00]/25' : 'text-[#FF6B00]/60'}`}>
                      {slideTried ? 'Already attempted this turn' : spent ? 'No NET Actions left' : 'Interface vs PER+d10'}
                    </div>
                  </button>
                </div>
                <div className="text-[10px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] text-center">
                  It attacks by itself at the start of every Round
                </div>
              </div>
            )
          })()}

          {error && <div role="alert" className="mb-2 text-[11px] text-[#FF2040]">{error}</div>}
        </div>
      )}

      {/* Stays after the roll that took the last ICE out */}
      {lastRoll && <div className="px-3 pb-3"><RollFeedback block={lastRoll} /></div>}
    </motion.div>
  )
}
