import { motion } from 'framer-motion'
import type { ActiveProgram } from '@shared/types/netrun'
import { ProgramRow } from './ProgramRow'

function PanelHeader({ label, accent }: { label: string; accent?: string }) {
  return (
    <div className="px-[10px] py-[4px] border-b border-[#152233] flex justify-between items-center">
      <span className="font-['Rajdhani',sans-serif] text-xs font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">{label}</span>
      {accent && <span className="text-[11px] text-[#4A7A9A] tracking-[0.1em]">{accent}</span>}
    </div>
  )
}

interface ProgramLoadoutProps {
  programs: ActiveProgram[]
  /** Why no NET Action can be spent now, or null. */
  blocked: string | null
  busy?: boolean
  onSwitch: (id: string, on: boolean) => void
  slotsUsed: number
  /** Absent when the deck's slots are not known (a run from before #567). */
  totalSlots?: number
}

export function ProgramLoadout({ programs, blocked, busy, onSwitch, slotsUsed, totalSlots }: ProgramLoadoutProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: 0.1 }}
      className="bg-[#0B1826] border border-[#152233] rounded-sm overflow-hidden"
    >
      <PanelHeader label="Program Loadout" accent={totalSlots === undefined ? `${slotsUsed} SLOTS USED` : `${slotsUsed} / ${totalSlots} SLOTS`} />
      <div className="p-1 flex flex-col gap-px">
        {programs.map((prog, i) => (
          <motion.div
            key={prog.id ?? i}
            initial={{ opacity: 0, x: -4 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.2, delay: i * 0.03 }}
          >
            <ProgramRow
              program={prog}
              programs={programs}
              blocked={blocked}
              busy={busy}
              onSwitch={(on) => { if (prog.id) onSwitch(prog.id, on) }}
            />
          </motion.div>
        ))}
      </div>

      {/* Slot usage bar */}
      <div className="px-2 py-1.5 border-t border-[#152233] flex gap-[2px]">
        {Array.from({ length: totalSlots ?? 0 }).map((_, i) => (
          <div
            key={i}
            className="h-[4px] flex-1 rounded-[1px]"
            style={{
              backgroundColor: i < slotsUsed ? '#00BFFF' : '#152233',
              opacity: i < slotsUsed ? 0.8 : 1,
            }}
          />
        ))}
      </div>
    </motion.div>
  )
}
