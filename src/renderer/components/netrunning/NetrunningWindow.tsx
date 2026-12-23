import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import { useNetrunningStore } from '@/state/netrunningStore'
import { runnerWaits, useCombatStore } from '@/state/combatStore'
import { useCampaignStore } from '@/state/campaignStore'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { NETRUN_ERRORS } from '@shared/netrunning/rules'
import { DiveStatusBar } from './DiveStatusBar'
import { ICEPursuitBanner } from './ICEPursuitBanner'
import { JackOutModal } from './JackOutModal'
import { FloorList } from './FloorList'
import { ProgramLoadout } from './ProgramLoadout'
import { ICEEncounterPanel } from './ICEEncounterPanel'
import { EncounterLog } from './EncounterLog'
import { InterfaceAbilitiesPanel } from './InterfaceAbilitiesPanel'

const SCAN = `repeating-linear-gradient(0deg,transparent,transparent 2px,rgba(0,0,0,0.08) 2px,rgba(0,0,0,0.08) 4px)`

export function NetrunningWindow() {
  const { state, lastRoll, fetchState, endTurn, jackOut, navigateToFloor, extinguishFire, takeMeatAction, switchProgram, loading, error } = useNetrunningStore()
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id ?? '')
  const waiting = useCombatStore(runnerWaits)
  const [showJackOutModal, setShowJackOutModal] = useState(false)
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (campaignId) void fetchState(campaignId)
  }, [campaignId, fetchState])

  // Session timer
  useEffect(() => {
    if (!state?.active) return
    const interval = setInterval(() => setElapsed((e) => e + 1), 1000)
    return () => clearInterval(interval)
  }, [state?.active])

  const formatTime = (s: number) => {
    const m = Math.floor(s / 60)
    const sec = s % 60
    return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  }

  const handleEndTurn = () => {
    if (campaignId) void endTurn(campaignId)
  }

  const handleSafeJackOut = () => {
    setShowJackOutModal(false)
    if (campaignId) void jackOut(campaignId, true)
  }

  const handleUnsafeJackOut = () => {
    setShowJackOutModal(false)
    if (campaignId) void jackOut(campaignId, false)
  }

  // Not in a dive
  if (!state || !state.active) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-[#030810] gap-4 p-8">
        <span className="font-['Rajdhani',sans-serif] text-[14px] font-semibold tracking-[0.2em] text-[#4A7A9A] uppercase">
          Not In A Dive
        </span>
        <button
          onClick={() => useWindowManagerStore.getState().openWindow('architectureGenerator')}
          className="px-4 py-2 text-[10px] font-semibold tracking-[0.15em] uppercase border border-[#00BFFF]/50 text-[#00BFFF] rounded-sm hover:bg-[#00BFFF]/10 transition-colors font-['Rajdhani',sans-serif]"
        >
          Open Architecture Generator
        </button>
      </div>
    )
  }

  // Find active ICE on current floor — current_floor is an array index, not a level string
  const currentFloorData = state.floors[state.current_floor]
  const activeIce = currentFloorData?.ice.find((i) => i.status === 'active') ?? null

  // If no floor ICE is active, surface the first pursuing ICE so the player can Slide past it
  const firstPursuingIce = activeIce === null
    ? state.floors.flatMap((f) => f.ice).find((i) => i.status === 'active' && i.pursuing === true) ?? null
    : null
  const encounterIce = activeIce ?? firstPursuingIce

  // Calculate program slots
  const slotsUsed = state.programs.reduce((sum, p) => sum + (p.slots ?? 1), 0)
  const totalSlots = 7
  const netBlocked = waiting ? NETRUN_ERRORS.NOT_YOUR_TURN
    : state.turn_action === 'meat' ? NETRUN_ERRORS.MEAT_TAKEN
    : state.net_actions_remaining < 1 ? NETRUN_ERRORS.NO_NET_ACTIONS
    : null

  return (
    <div className="flex-1 flex flex-col bg-[#030810] relative overflow-hidden w-full h-full">
      {/* Scanline overlay */}
      <div
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 50, background: SCAN, opacity: 0.4 }}
      />

      {/* Blue glow border */}
      <div className="absolute inset-0 pointer-events-none z-40 rounded-sm"
        style={{ boxShadow: 'inset 0 0 30px rgba(0,191,255,0.04), 0 0 1px rgba(0,191,255,0.2)' }}
      />

      {/* Window chrome header */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-[#070F1C] border-b border-[#1E3D5C] z-10">
        <div className="flex items-center gap-2">
          <motion.span
            animate={{ opacity: [1, 0.3, 1] }}
            transition={{ duration: 1.5, repeat: Infinity }}
            className="w-[5px] h-[5px] rounded-full bg-[#FF2040] inline-block"
          />
          <span className="font-['Rajdhani',sans-serif] text-[11px] font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">
            NETWATCH // Intrusion Monitor v4.1.2
          </span>
        </div>
        <span className="font-['JetBrains_Mono',monospace] text-[10px] text-[#4A7A9A]">
          {formatTime(elapsed)}
        </span>
      </div>

      {/* Status bar */}
      <DiveStatusBar
        state={state}
        campaignId={campaignId}
        onJackOut={() => setShowJackOutModal(true)}
        onEndTurn={handleEndTurn}
        onMeatAction={() => { if (campaignId) void takeMeatAction(campaignId) }}
        onExtinguishFire={() => { if (campaignId) void extinguishFire(campaignId) }}
      />

      {error && <div role="alert" className="px-3 py-1 text-[11px] text-[#FF2040] font-['JetBrains_Mono',monospace] z-10">{error.replace(/^\w*Error: /, '')}</div>}

      {/* ICE Pursuit Banner */}
      <ICEPursuitBanner floors={state.floors} />

      {/* Main body - two columns */}
      <div className="flex flex-1 overflow-hidden z-10">
        {/* Left column */}
        <div className="w-[260px] shrink-0 flex flex-col gap-2 p-2 overflow-y-auto border-r border-[#152233]">
          <FloorList
            floors={state.floors}
            currentFloor={state.current_floor}
            visitedFloors={state.visited_floors ?? [state.current_floor]}
            scoutedFloors={state.scouted_floors}
            onNavigate={(idx) => { if (campaignId) void navigateToFloor(campaignId, idx) }}
          />
          <ProgramLoadout
            programs={state.programs}
            blocked={netBlocked}
            busy={loading}
            onSwitch={(id, on) => { if (campaignId) void switchProgram(campaignId, { id }, on) }}
            slotsUsed={slotsUsed}
            totalSlots={totalSlots}
          />
        </div>

        {/* Right column */}
        <div className="flex-1 flex flex-col gap-2 p-2 overflow-y-auto">
          <ICEEncounterPanel
            ice={encounterIce}
            isPursuing={encounterIce !== null && activeIce === null}
            interfaceRank={state.interface_rank}
            lastRoll={lastRoll}
          />
          <div className="h-px bg-[#152233]" />
          <EncounterLog
            log={state.encounter_log}
            turnNumber={state.turn_number}
          />
          <InterfaceAbilitiesPanel
            interfaceRank={state.interface_rank}
          />
        </div>
      </div>

      {/* Jack Out Modal */}
      <JackOutModal
        open={showJackOutModal}
        safeBlockReason={
          state.net_actions_remaining < 1
            ? NETRUN_ERRORS.NO_NET_ACTIONS
          : state.pursuing_ice.length > 0
            ? 'Pursuit active — Slide to escape or use Emergency Exit'
            : activeIce !== null
              ? 'Active ICE on this floor — defeat or Slide past it first'
              : null
        }
        onSafe={handleSafeJackOut}
        onUnsafe={handleUnsafeJackOut}
        onCancel={() => setShowJackOutModal(false)}
      />
    </div>
  )
}
