import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import { useNetrunningStore } from '@/state/netrunningStore'
import { runnerWaits, useCombatStore } from '@/state/combatStore'
import { useCampaignStore } from '@/state/campaignStore'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { useCatalogStore } from '@/state/catalogStore'
import { getProgramByName } from '@shared/data/GameDataLoader'
import { iceHunts } from '@shared/netrunning/programEffects'
import { NETRUN_ERRORS, encounteredIce, foesInReach, huntingIce, isDemon, isLocked, isRunner, standingFoe } from '@shared/netrunning/rules'
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis'
import { GmControlNotice, useGmControlled } from '@/components/character/GmControl'
import { DefensePanel } from './DefensePanel'
import { DiveStatusBar } from './DiveStatusBar'
import { FireNotice } from './FireNotice'
import { ICEPursuitBanner } from './ICEPursuitBanner'
import { JackOutModal } from './JackOutModal'
import { FloorList } from './FloorList'
import { ProgramLoadout } from './ProgramLoadout'
import { ICEEncounterPanel } from './ICEEncounterPanel'
import { EncounterLog } from './EncounterLog'
import { FoePicker } from './FoePicker'
import { InterfaceAbilitiesPanel } from './InterfaceAbilitiesPanel'
import { ScannerButton } from './ScannerButton'

const SCAN = `repeating-linear-gradient(0deg,transparent,transparent 2px,rgba(0,0,0,0.08) 2px,rgba(0,0,0,0.08) 4px)`

/** Log lines of the ended run shown until the next jack-in. */
const LAST_RUN_LINES = 30

export function NetrunningWindow() {
  const { state, defenses, lastRoll, fetchState, endTurn, jackOut, navigateToFloor, extinguishFire, takeMeatAction, switchProgram, restorePrograms, loading, error } = useNetrunningStore()
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id ?? '')
  const waiting = useCombatStore(runnerWaits)
  const gmControlled = useGmControlled(campaignId)
  const rolled = useCombatStore((s) => (s.encounter?.round ?? null) !== null)
  const [showJackOutModal, setShowJackOutModal] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [pickedFoe, setPickedFoe] = useState<string>()

  useEffect(() => {
    if (campaignId) void fetchState(campaignId)
  }, [campaignId, fetchState])

  // The status bar reads it during a run; after one it says whether the fire still burns
  const fetchStatus = useCombatStore((s) => s.fetchStatus)
  const active = state?.active === true
  useEffect(() => {
    if (campaignId && !active) void fetchStatus(campaignId)
  }, [campaignId, active, fetchStatus])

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

  useCatalogStore((c) => c.snapshotVersion) // whom own Black ICE hunts is read from the catalog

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
        <GmControlNotice controlled={gmControlled} />
        <FireNotice campaignId={campaignId} />
        <div className="w-full max-w-[560px]"><DefensePanel key={campaignId} campaignId={campaignId} /></div>
        <div className="w-full max-w-[560px] rounded-sm border border-[#152233] bg-[#0B1826] p-1.5">
          <ScannerButton campaignId={campaignId} blocked={gmControlled ? CONTROL_ERRORS.GM : null} />
        </div>
        {state && state.encounter_log.length > 0 && (
          <div className="w-full max-w-[560px]">
            {/* What the exit did: Black ICE can hit on the way out (#568) */}
            <EncounterLog log={state.encounter_log.slice(-LAST_RUN_LINES)} turnNumber={state.turn_number} />
          </div>
        )}
        <button
          onClick={() => useWindowManagerStore.getState().openWindow('architectureGenerator')}
          className="px-4 py-2 text-[10px] font-semibold tracking-[0.15em] uppercase border border-[#00BFFF]/50 text-[#00BFFF] rounded-sm hover:bg-[#00BFFF]/10 transition-colors font-['Rajdhani',sans-serif]"
        >
          Open Architecture Generator
        </button>
      </div>
    )
  }

  const foes = foesInReach(state.floors, state.current_floor, state.netrunners)
  const target = foes.find((f) => f.id === pickedFoe) ?? foes[0] ?? null
  /** Whom own Black ICE of this name would be sent at: the picked enemy when it hunts such a one, else the first it does. */
  const preyOf = (name: string) => {
    const row = getProgramByName(name)
    return target && iceHunts(row, target) ? target : foes.find((f) => iceHunts(row, f)) ?? null
  }

  // Calculate program slots
  const slotsUsed = state.programs.reduce((sum, p) => sum + (p.status === 'destroyed' ? 0 : p.slots ?? 1), 0)
    + (state.hardware ?? []).reduce((sum, h) => sum + (h.in_suit ? 0 : h.slots), 0)
  // #557: the GM plays a character with negative Humanity; ending the Turn, jacking out and the fire stay with the player
  const meatBlocked = gmControlled ? CONTROL_ERRORS.GM : waiting ? NETRUN_ERRORS.NOT_YOUR_TURN
    : state.blind_in_meatspace ? NETRUN_ERRORS.BLIND_MEAT
    : state.turn_action === 'net' ? NETRUN_ERRORS.NET_TAKEN
    : state.turn_action === 'meat' ? NETRUN_ERRORS.MEAT_USED
    : null
  const noNetAction = waiting ? NETRUN_ERRORS.NOT_YOUR_TURN
    : state.turn_action === 'meat' ? NETRUN_ERRORS.MEAT_TAKEN
    : state.net_actions_remaining < 1 ? NETRUN_ERRORS.NO_NET_ACTIONS
    : null
  const netBlocked = gmControlled ? CONTROL_ERRORS.GM : noNetAction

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

      <GmControlNotice controlled={gmControlled} />
      {error && <div role="alert" className="px-3 py-1 text-[11px] text-[#FF2040] font-['JetBrains_Mono',monospace] z-10">{error.replace(/^\w*Error: /, '')}</div>}

      {/* ICE Pursuit Banner */}
      <ICEPursuitBanner floors={state.floors} />

      {/* Main body - two columns */}
      <div className="flex flex-1 overflow-hidden z-10">
        {/* Left column */}
        <div className="w-[260px] shrink-0 flex flex-col gap-2 p-2 overflow-y-auto border-r border-[#152233]">
          <FloorList
            run={state}
            defenses={defenses}
            busy={loading || gmControlled}
            onNavigate={(idx) => { if (campaignId) void navigateToFloor(campaignId, idx) }}
          />
          <ProgramLoadout
            programs={state.programs}
            hardware={state.hardware}
            saved={state.saved_programs}
            restoreBlocked={meatBlocked}
            onRestore={() => { if (campaignId) void restorePrograms(campaignId) }}
            blocked={netBlocked}
            busy={loading}
            preyOf={preyOf}
            fighting={rolled || foes.length > 0 || huntingIce(state).length > 0}
            enemyName={(id) => standingFoe(state, id)?.name}
            onSwitch={(id, on, preyId) => { if (campaignId) void switchProgram(campaignId, { id }, on, preyId) }}
            slotsUsed={slotsUsed}
            totalSlots={state.deck_slots}
          />
        </div>

        {/* Right column */}
        <div className="flex-1 flex flex-col gap-2 p-2 overflow-y-auto *:shrink-0">
          <FoePicker foes={foes} target={target} onPick={setPickedFoe} />
          <ICEEncounterPanel
            ice={target}
            isPursuing={target !== null && !isDemon(target) && !isRunner(target) && target.pursuing === true}
            lastRoll={lastRoll}
            netBlocked={netBlocked}
          />
          <DefensePanel key={campaignId} campaignId={campaignId} />
          <div className="h-px bg-[#152233]" />
          <EncounterLog
            log={state.encounter_log}
            turnNumber={state.turn_number}
          />
          <InterfaceAbilitiesPanel
            interfaceRank={state.interface_rank}
            netBlocked={netBlocked}
            meatBlocked={meatBlocked}
            target={target ?? undefined}
          />
        </div>
      </div>

      {/* Jack Out Modal */}
      <JackOutModal
        open={showJackOutModal}
        safeBlockReason={noNetAction ?? (isLocked(state) ? NETRUN_ERRORS.LOCKED_IN : null)}
        hits={encounteredIce(state.floors).map((i) => i.name)}
        onSafe={handleSafeJackOut}
        onUnsafe={handleUnsafeJackOut}
        onCancel={() => setShowJackOutModal(false)}
      />
    </div>
  )
}
