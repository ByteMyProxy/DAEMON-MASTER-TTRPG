import { useMemo } from 'react'
import { motion } from 'framer-motion'
import type { ActiveProgram } from '@shared/types/netrun'
import { NETRUN_ERRORS, activationProblem, deactivationProblem } from '@shared/netrunning/rules'
import { getProgramByName } from '@shared/data/GameDataLoader'
import { useCatalogStore } from '@/state/catalogStore'
import { ProgramTooltip } from '@/components/character/create/ItemTooltip'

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

// Map, not a plain object: program type/status are stored run-state strings (never index a prototype)
const TYPE_COLORS: ReadonlyMap<string, string> = new Map(Object.entries({
  attacker: '#FF4466',
  defender: '#00BFFF',
  booster: '#00FF94',
  anti_program: '#FF4466',
  anti_personnel: '#FF4466',
  hardware: '#8BBFD4',
}))

// Map, not a plain object: program type/status are stored run-state strings (never index a prototype)
const TYPE_BADGES: ReadonlyMap<string, string> = new Map(Object.entries({
  attacker: 'ATK',
  defender: 'DEF',
  booster: 'BST',
  anti_program: 'ATK',
  anti_personnel: 'ATK',
  hardware: 'HW',
}))

// Map, not a plain object: program type/status are stored run-state strings (never index a prototype)
const STATUS_COLORS: ReadonlyMap<string, string> = new Map(Object.entries({
  ready: '#00FF94',
  rezzed: '#00BFFF',
  deactivated: '#FF6B00',
  derezzed: '#FF6B00',
  spent: '#4A7A9A',
  destroyed: '#FF2040',
}))

interface ProgramRowProps {
  program: ActiveProgram
  /** The whole deck: a second copy of a running Defender stays off. */
  programs: readonly ActiveProgram[]
  /** Why no NET Action can be spent now, or null. */
  blocked: string | null
  busy?: boolean
  onSwitch: (on: boolean) => void
}

export function ProgramRow({ program, programs, blocked, busy, onSwitch }: ProgramRowProps) {
  const typeColor = TYPE_COLORS.get(program.type) ?? '#8BBFD4'
  const typeBadge = TYPE_BADGES.get(program.type) ?? 'HW'
  const statusColor = STATUS_COLORS.get(program.status ?? 'ready') ?? '#8BBFD4'
  const isDestroyed = program.status === 'destroyed'
  const activation = activationProblem(program, programs)
  const canDeactivate = deactivationProblem(program) === null
  const reason = blocked ?? (canDeactivate ? null : activation)
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  const catalogEntry = useMemo(() => getProgramByName(program.name), [program.name, catalogVersion])

  return (
    <div
      className="flex items-center gap-2 px-2 py-1 text-xs font-['JetBrains_Mono',monospace]"
      style={{ opacity: isDestroyed ? 0.35 : 1 }}
    >
      {/* Type badge */}
      <span
        className="text-[10px] font-bold tracking-[0.1em] px-1 py-0.5 rounded-sm shrink-0"
        style={{ color: typeColor, backgroundColor: `${typeColor}15`, border: `1px solid ${typeColor}30` }}
      >
        {typeBadge}
      </span>

      {/* Name */}
      {catalogEntry ? (
        <ProgramTooltip item={catalogEntry}>
          <span className="text-[#D4EEF8] flex-1 truncate underline decoration-dotted underline-offset-2 cursor-help">{program.name}</span>
        </ProgramTooltip>
      ) : (
        <span className="text-[#D4EEF8] flex-1 truncate">{program.name}</span>
      )}

      {/* REZ bar */}
      {program.rez != null && (
        <div className="w-7 shrink-0">
          <RezBar current={program.rez.current} max={program.rez.max} color={typeColor} />
        </div>
      )}

      {/* Status */}
      <span
        className="text-[10px] font-semibold tracking-[0.1em] uppercase shrink-0"
        style={{ color: statusColor }}
      >
        {program.status ?? 'ready'}
      </span>

      {/* Boosters and Defenders are switched by hand; an Attacker switches itself (Core PDF p.202) */}
      {(canDeactivate || activation !== NETRUN_ERRORS.PROGRAM_KIND) && !isDestroyed && (
        <button
          onClick={() => onSwitch(!canDeactivate)}
          disabled={busy || reason !== null}
          title={reason ?? (program.status !== 'derezzed' ? '1 NET Action'
            : program.used_this_run ? 'Derezzed for the rest of this Netrun (1 NET Action to deactivate)'
            : `Deactivate, then activate again${program.used_this_round ? ' next Round' : ''} for full REZ (1 NET Action each)`)}
          aria-label={`${canDeactivate ? 'Deactivate' : 'Activate'} ${program.name}`}
          className="text-[9px] font-bold tracking-[0.1em] uppercase px-1.5 py-0.5 rounded-sm shrink-0 border transition-[filter] enabled:hover:brightness-150 disabled:opacity-40"
          style={{ color: typeColor, borderColor: `${typeColor}50`, backgroundColor: `${typeColor}10` }}
        >
          {canDeactivate ? 'OFF' : 'REZ'}
        </button>
      )}
    </div>
  )
}
