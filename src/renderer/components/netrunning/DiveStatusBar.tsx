import { useEffect } from 'react'
import { motion } from 'framer-motion'
import type { NetrunState } from '@shared/types/netrun'
import { BLIND_IN_MEATSPACE, NETRUN_ERRORS } from '@shared/netrunning/rules'
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis'
import { useGmControlled } from '@/components/character/GmControl'
import { runnerWaits, useCombatStore } from '@/state/combatStore'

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

interface DiveStatusBarProps {
  state: NetrunState
  campaignId: string
  onJackOut: () => void
  onEndTurn: () => void
  onExtinguishFire?: () => void
  onMeatAction: () => void
}

export function DiveStatusBar({ state, campaignId, onJackOut, onEndTurn, onExtinguishFire, onMeatAction }: DiveStatusBarProps) {
  const combatHp = useCombatStore((s) => s.status?.hp)
  const fetchStatus = useCombatStore((s) => s.fetchStatus)
  // #472: HP is the saved character HP (the server writes brain damage and fire to it); read it on mount and jack-in
  useEffect(() => {
    void fetchStatus(campaignId)
  }, [fetchStatus, campaignId, state.active])
  const fetchEncounter = useCombatStore((s) => s.fetchEncounter);
  useEffect(() => { void fetchEncounter(campaignId) }, [fetchEncounter, campaignId])
  // #562: in combat the NET Actions are the character's Turn in the Initiative queue
  const waiting = useCombatStore(runnerWaits)
  const gmControlled = useGmControlled(campaignId)
  const meatBlocked = waiting ? NETRUN_ERRORS.NOT_YOUR_TURN
    : state.blind_in_meatspace ? NETRUN_ERRORS.BLIND_MEAT
    : state.turn_action === 'net' ? NETRUN_ERRORS.NET_TAKEN
    : null
  const visitedFloors = state.visited_floors ?? [state.current_floor]
  const hasHiddenFloors = state.floors.some((f, i) =>
    i !== state.current_floor &&
    !visitedFloors.includes(i) &&
    !state.scouted_floors.includes(String(f.level))
  )
  const currentLevel = state.floors[state.current_floor]?.level ?? String(state.current_floor)
  const floorDisplay = hasHiddenFloors
    ? `${currentLevel} / ?`
    : `${currentLevel} / ${state.floor_count}`

  const hasCyberdeckFire = state.status_effects?.some((e) => e.type === 'cyberdeck_fire') ?? false

  const actionsColor =
    state.net_actions_remaining === 0
      ? '#FF2040'
      : state.net_actions_remaining === 1
        ? '#FF6B00'
        : '#00FF94'

  return (
    <div className="flex items-center gap-4 px-3 py-2 bg-[#070F1C] border-b border-[#152233] font-['JetBrains_Mono',monospace] text-xs">
      {/* Pulsing JACKED IN badge */}
      <motion.div
        animate={{ opacity: [1, 0.5, 1] }}
        transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
        className="flex items-center gap-1.5"
      >
        <span className="w-[6px] h-[6px] rounded-full bg-[#00FF94] inline-block" />
        <span className="text-[#00FF94] font-semibold tracking-[0.15em] uppercase">Jacked In</span>
      </motion.div>

      <div className="h-3 w-px bg-[#152233]" />

      {/* Floor */}
      <div className="flex items-center gap-1.5">
        <span className="text-[#4A7A9A] tracking-[0.1em] uppercase">Floor</span>
        <span className="text-[#D4EEF8] font-semibold">{floorDisplay}</span>
      </div>

      <div className="h-3 w-px bg-[#152233]" />

      {/* Net Actions */}
      <div className="flex items-center gap-1.5">
        <span className="text-[#4A7A9A] tracking-[0.1em] uppercase">Net Actions</span>
        <span style={{ color: actionsColor }} className="font-semibold">
          {state.net_actions_remaining} / {state.net_actions_per_turn}
        </span>
      </div>

      <div className="h-3 w-px bg-[#152233]" />

      {/* Interface Rank */}
      <div className="flex items-center gap-1.5">
        <span className="text-[#4A7A9A] tracking-[0.1em] uppercase">Interface Rank</span>
        <span className="text-[#D4EEF8] font-semibold">{state.interface_rank}</span>
      </div>

      <div className="h-3 w-px bg-[#152233]" />

      {/* HP: the saved character HP from the combat status (brain damage and fire are written there, #472) */}
      <div className="flex items-center gap-1.5 min-w-[140px]">
        <span className="text-[#4A7A9A] tracking-[0.1em] uppercase">HP</span>
        <span className="text-[#FF2040] font-semibold">
          {combatHp ? `${combatHp.current} / ${combatHp.max}` : '—'}
        </span>
        {combatHp && (
          <div className="w-16">
            <RezBar current={combatHp.current} max={combatHp.max} color="#FF2040" />
          </div>
        )}
      </div>

      {(waiting || state.turn_action === 'meat') && (
        <span role="status" className="px-1.5 py-0.5 rounded-sm text-[10px] font-semibold tracking-[0.1em] uppercase text-[#8BBFD4] border border-[#8BBFD4]/30">
          {waiting ? 'Waiting for your Turn' : 'Meat Action taken'}
        </span>
      )}

      {state.blind_in_meatspace && (
        <span title={BLIND_IN_MEATSPACE} className="px-1.5 py-0.5 rounded-sm text-[10px] font-semibold tracking-[0.1em] uppercase bg-[#FF6B00]/10 text-[#FF6B00] border border-[#FF6B00]/30">
          No goggles
        </span>
      )}

      {/* Status Effects */}
      {state.status_effects && state.status_effects.length > 0 && (
        <>
          <div className="h-3 w-px bg-[#152233]" />
          <div className="flex items-center gap-1">
            {state.status_effects.map((fx, i) => (
              <span
                key={i}
                className="px-1.5 py-0.5 rounded-sm text-[10px] font-semibold tracking-[0.1em] uppercase bg-[#FF6B00]/10 text-[#FF6B00] border border-[#FF6B00]/30"
              >
                {fx.type.replace(/_/g, ' ')}
              </span>
            ))}
          </div>
        </>
      )}

      <div className="flex-1" />

      {/* Extinguish Fire — only shown when cyberdeck_fire status effect is active */}
      {hasCyberdeckFire && (
        <motion.button
          animate={{ opacity: [1, 0.6, 1] }}
          transition={{ duration: 0.8, repeat: Infinity, ease: 'easeInOut' }}
          onClick={onExtinguishFire}
          disabled={meatBlocked !== null}
          title={meatBlocked ?? undefined}
          className="disabled:cursor-not-allowed flex flex-col items-center px-3 py-1 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#FF2040] bg-[#FF2040]/20 text-[#FF2040] rounded-sm hover:bg-[#FF2040]/30 transition-colors leading-tight"
          style={{ color: '#FF2040', borderColor: '#FF2040' }}
        >
          <span>EXTINGUISH FIRE</span>
          <span className="text-[9px] font-normal tracking-[0.1em] opacity-70">Meat Action</span>
        </motion.button>
      )}

      {/* Meat Action (Core PDF p.198): instead of the NET Actions of this Turn */}
      <button
        onClick={onMeatAction}
        disabled={gmControlled || meatBlocked !== null || state.turn_action === 'meat'}
        title={(gmControlled ? CONTROL_ERRORS.GM : meatBlocked) ?? 'Do something in Meatspace instead of your NET Actions this Turn'}
        className="disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#8BBFD4]/50 text-[#8BBFD4] rounded-sm hover:bg-[#8BBFD4]/10 transition-colors"
      >
        Meat Action
      </button>

      {/* End Turn */}
      <button
        onClick={onEndTurn}
        disabled={waiting}
        title={waiting ? NETRUN_ERRORS.NOT_YOUR_TURN : undefined}
        className="disabled:opacity-40 px-3 py-1 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#00BFFF]/50 text-[#00BFFF] rounded-sm hover:bg-[#00BFFF]/10 transition-colors"
      >
        End Turn
      </button>

      {/* Jack Out */}
      <button
        onClick={onJackOut}
        className="px-3 py-1 text-[11px] font-semibold tracking-[0.15em] uppercase border border-[#FF2040] bg-[#FF2040]/10 text-[#FF2040] rounded-sm hover:bg-[#FF2040]/20 transition-colors"
      >
        Jack Out
      </button>
    </div>
  )
}
