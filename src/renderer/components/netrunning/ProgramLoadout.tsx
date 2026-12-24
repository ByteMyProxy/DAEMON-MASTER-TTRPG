import { motion } from 'framer-motion'
import type { ActiveProgram, NetHardware } from '@shared/types/netrun'
import { getProgramByName } from '@shared/data/GameDataLoader'
import { hardwareNotes } from '@shared/netrunning/hardware'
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
  hardware?: NetHardware[]
  /** In the Backup Drive (#571). */
  saved?: ActiveProgram[]
  /** Why the saved ones cannot be put back now, or null. */
  restoreBlocked?: string | null
  onRestore?: () => void
  /** Why no NET Action can be spent now, or null. */
  blocked: string | null
  busy?: boolean
  /** Whom own Black ICE of this name would be sent at (#578, #580); null: nobody in reach that it hunts. */
  preyOf?: (name: string) => { id?: string; name: string } | null
  /** Combat goes on, so own Black ICE cannot lie in wait. */
  fighting?: boolean
  /** The name of an enemy that still runs, by its id. */
  enemyName?: (id: string) => string | undefined
  onSwitch: (id: string, on: boolean, preyId?: string) => void
  slotsUsed: number
  /** Absent when the deck's slots are not known (a run from before #567). */
  totalSlots?: number
}

export function ProgramLoadout({ programs, hardware = [], saved = [], restoreBlocked, onRestore, blocked, busy, preyOf, fighting, enemyName, onSwitch, slotsUsed, totalSlots }: ProgramLoadoutProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: 0.1 }}
      className="bg-[#0B1826] border border-[#152233] rounded-sm overflow-hidden"
    >
      <PanelHeader label="Program Loadout" accent={totalSlots === undefined ? `${slotsUsed} SLOTS USED` : `${slotsUsed} / ${totalSlots} SLOTS`} />
      <div className="p-1 flex flex-col gap-px">
        {programs.map((prog, i) => {
          const prey = prog.type === 'black_ice' ? preyOf?.(prog.name) : null
          return (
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
              prey={prey}
              fighting={fighting}
              hunted={prog.sent && enemyName?.(prog.sent.target)}
              onSwitch={(on) => { if (prog.id) onSwitch(prog.id, on, prey?.id) }}
            />
          </motion.div>
          )
        })}
        {hardware.map((h, i) => (
          <div key={h.item_id ?? `${h.name}-${i}`} className="px-2 py-1 text-[11px] text-[#8BBFD4]">
            <div className="flex justify-between gap-2">
              <span className="break-words">{h.name}</span>
              <span className="shrink-0 text-[#4A7A9A]">{h.in_suit ? 'in the suit' : `${h.slots} slot${h.slots === 1 ? '' : 's'}`}</span>
            </div>
            {hardwareNotes(getProgramByName(h.name)).map((note) => <div key={note} className="text-[10px] text-[#4A7A9A]">{note}</div>)}
          </div>
        ))}
        {saved.length > 0 && (
          <div className="mt-1 px-2 py-1.5 border border-[#FF6B00]/40 text-[11px] text-[#FF6B00] flex flex-col gap-1">
            <span className="break-words">In the Backup Drive: {saved.map((p) => p.name).join(', ')}</span>
            <button
              type="button"
              disabled={busy || Boolean(restoreBlocked)}
              title={restoreBlocked ?? undefined}
              onClick={onRestore}
              className="self-start px-2 py-0.5 border border-[#FF6B00]/50 rounded-sm hover:bg-[#FF6B00]/10 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Put back (Meat Action)
            </button>
          </div>
        )}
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
