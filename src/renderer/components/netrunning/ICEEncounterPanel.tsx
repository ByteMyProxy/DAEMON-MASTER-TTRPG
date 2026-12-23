import { useState } from 'react'
import { motion } from 'framer-motion'
import type { ICENode, ActiveProgram } from '@shared/types/netrun'
import { activeSpeedBonus } from './speedBonus'
import type { PlayerRollBlock } from '@shared/types/chat'
import { NETRUN_ERRORS } from '@shared/netrunning/rules'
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
  const { state } = useNetrunningStore()
  const roll = useInterfaceRollStore((s) => s.roll)
  const busy = useInterfaceRollStore((s) => s.busy)
  const error = useInterfaceRollStore((s) => (s.errorFor === 'ice' ? s.error : null))
  const [showAttackerPicker, setShowAttackerPicker] = useState(false)

  const availableAttackers = (state?.programs ?? []).filter(
    (p) => p.type === 'attacker' && !['spent', 'derezzed', 'destroyed'].includes(p.status ?? 'ready')
  )

  function executeAttack(program: ActiveProgram | null) {
    setShowAttackerPicker(false)
    const atkBonus = program?.rez_cost ?? 0
    const programSuffix = program ? ` [${program.name}]` : ''
    void roll('ice', {
      label: `Attack vs ${ice?.name ?? 'ICE'} DEF${programSuffix}`,
      rank: interfaceRank,
      program: { name: program?.name, bonus: atkBonus },
    })
  }

  function handleAttackClick() {
    if (availableAttackers.length > 1) {
      setShowAttackerPicker((s) => !s)
    } else {
      executeAttack(availableAttackers[0] ?? null)
    }
  }

  function handleCombatAction(action: 'defend' | 'slide') {
    const labels = {
      defend: `Defend vs ${ice?.name ?? 'ICE'} ATK`,
      slide: `Slide vs ${ice?.name ?? 'ICE'} PER`,
    }
    void roll('ice', { label: labels[action], rank: interfaceRank })
    // Slide is now GM-driven (same pipeline as Attack/Defend):
    // player sends the roll card to the GM, GM emits the ice_combat fence, backend resolves.
  }

  function handleInitiative() {
    // #411: the encounter check is Interface + any active SPEED bonus + 1d10 vs the ICE's SPD + 1d10 (Core Rulebook
    // PDF p.206); a rezzed Speedy Gonzalvez adds +2 Speed (PDF p.204).
    const speedBonus = activeSpeedBonus(state?.programs)
    const label = speedBonus > 0
      ? `Initiative vs ${ice?.name ?? 'ICE'} SPD [+${speedBonus} Speedy Gonzalvez]`
      : `Initiative vs ${ice?.name ?? 'ICE'}`
    void roll('ice', { label, rank: interfaceRank, program: { name: 'Speedy Gonzalvez', bonus: speedBonus } })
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
                <div className="grid grid-cols-2 gap-1.5 mb-1.5">
                  <button
                    onClick={handleInitiative}
                    disabled={busy}
                    className="disabled:opacity-50 py-1.5 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#00FF94]/50 text-[#00FF94] rounded-sm hover:bg-[#00FF94]/10 transition-colors font-['Rajdhani',sans-serif]"
                  >
                    <div>Initiative</div>
                    <div className="text-[9px] text-[#00FF94]/60 font-normal">Interface vs SPD+d10</div>
                  </button>
                  {showAttackerPicker ? (
                    <div className="bg-[#0D1F36] border border-[#FF2040]/30 rounded-sm p-2 flex flex-col gap-1">
                      <div className="text-[9px] text-[#FF2040]/70 tracking-[0.15em] uppercase font-['Rajdhani',sans-serif] mb-0.5">
                        Select Program
                      </div>
                      {availableAttackers.map((p: ActiveProgram) => (
                        <button
                          key={p.name}
                          onClick={() => executeAttack(p)}
                          disabled={busy || spent}
                          className="disabled:opacity-50 py-1 px-1.5 text-[10px] text-left font-semibold tracking-[0.08em] border border-[#FF2040]/40 text-[#FF2040] rounded-sm hover:bg-[#FF2040]/10 transition-colors font-['Rajdhani',sans-serif] flex justify-between items-center"
                        >
                          <span>{p.name}</span>
                          <span className="text-[9px] text-[#FF2040]/50">ATK +{p.rez_cost ?? 0}</span>
                        </button>
                      ))}
                      <button
                        onClick={() => executeAttack(null)}
                        disabled={busy || spent}
                        className="disabled:opacity-50 text-[9px] text-[#4A7A9A] hover:text-[#8BBFD4] transition-colors font-['Rajdhani',sans-serif] text-left pt-0.5"
                      >
                        No program
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={handleAttackClick}
                      disabled={busy || spent}
                      title={spent ? NETRUN_ERRORS.NO_NET_ACTIONS : undefined}
                      className="disabled:opacity-50 py-1.5 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#FF2040] bg-[#FF2040]/10 text-[#FF2040] rounded-sm hover:bg-[#FF2040]/20 transition-colors font-['Rajdhani',sans-serif]"
                    >
                      <div>Attack</div>
                      <div className="text-[9px] text-[#FF2040]/60 font-normal">
                        {availableAttackers.length === 1
                          ? `+${availableAttackers[0].rez_cost ?? 0} vs DEF+d10`
                          : 'Interface vs DEF+d10'}
                      </div>
                    </button>
                  )}
                  <button
                    onClick={() => handleCombatAction('defend')}
                    disabled={busy}
                    className="disabled:opacity-50 py-1.5 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#00BFFF]/50 text-[#00BFFF] rounded-sm hover:bg-[#00BFFF]/10 transition-colors font-['Rajdhani',sans-serif]"
                  >
                    <div>Defend</div>
                    <div className="text-[9px] text-[#00BFFF]/60 font-normal">Interface vs ATK+d10</div>
                  </button>
                  <button
                    disabled={slideBlocked || busy}
                    onClick={() => !slideBlocked && handleCombatAction('slide')}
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
                {isPursuing && (
                  <div className="text-[10px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] text-center">
                    ICE attacks automatically at end of turn
                  </div>
                )}
              </div>
            )
          })()}

          {error && <div role="alert" className="mb-2 text-[11px] text-[#FF2040]">{error}</div>}

          {/* Roll feedback */}
          <RollFeedback block={lastRoll} />
        </div>
      )}
    </motion.div>
  )
}
