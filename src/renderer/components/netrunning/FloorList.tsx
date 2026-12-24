import { motion } from 'framer-motion'
import type { DefenseView, NetrunState } from '@shared/types/netrun'
import { NETRUN_ERRORS, moveProblem, passwordCloses } from '@shared/netrunning/rules'
import { FloorRow } from './FloorRow'
import { summarizeFloor } from './floorSummary'

function PanelHeader({ label, accent }: { label: string; accent?: string }) {
  return (
    <div className="px-[10px] py-[4px] border-b border-[#152233] flex justify-between items-center">
      <span className="font-['Rajdhani',sans-serif] text-xs font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">{label}</span>
      {accent && <span className="text-[11px] text-[#4A7A9A] tracking-[0.1em]">{accent}</span>}
    </div>
  )
}

type Status = 'cleared' | 'revealed' | 'active' | 'scouted' | 'next' | 'hidden' | 'bypassed'

interface FloorListProps {
  run: Pick<NetrunState, 'floors' | 'current_floor' | 'visited_floors' | 'scouted_floors' | 'status_effects' | 'turn_number'> & { architecture_name?: string | null }
  /** The Defenses in play, to say which are off (#581). */
  defenses?: readonly DefenseView[]
  onNavigate: (targetIndex: number) => void
  busy?: boolean
}

/** What the runner knows of a floor. `next` is one step away and not seen yet: it can be entered, its contents stay hidden. */
function floorStatus(run: FloorListProps['run'], i: number, nextDoor: boolean): Status {
  const floor = run.floors[i]
  const has = (status: string) => floor.demon?.status === status || floor.ice.some((ice) => ice.status === status)
  const quiet = has('bypassed') ? 'bypassed' : passwordCloses(floor) ? 'revealed' : 'cleared'
  if (i === run.current_floor) return has('active') ? 'active' : quiet
  if (run.visited_floors.includes(i)) return has('active') ? 'revealed' : quiet
  if (run.scouted_floors.includes(floor.level)) return 'scouted'
  return nextDoor ? 'next' : 'hidden'
}

export function FloorList({ run, defenses, onNavigate, busy = false }: FloorListProps) {
  const rows = run.floors.map((floor, i) => {
    const problem = i === run.current_floor ? NETRUN_ERRORS.NOT_ADJACENT : moveProblem(run, i)
    // A Kraken's lock is refused before the distance is looked at, so ask without it: it must not show floors further down
    const nextDoor = moveProblem({ ...run, status_effects: [] }, i) !== NETRUN_ERRORS.NOT_ADJACENT
    return { floor, i, problem, status: floorStatus(run, i, nextDoor) }
  })
  const known = rows.filter((r) => r.status !== 'hidden' && r.status !== 'next').length
  const all = known === rows.length
  // One reason for every way that is barred: a Kraken or a closed Password
  const barred = rows.find((r) => r.status !== 'hidden' && r.problem && r.problem !== NETRUN_ERRORS.NOT_ADJACENT)?.problem

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="bg-[#0B1826] border border-[#152233] rounded-sm overflow-hidden"
    >
      <PanelHeader label="Net Architecture" accent={`${known}${all ? '' : '+'} FLOORS`} />
      <div className="p-1 flex flex-col gap-px max-h-[300px] overflow-y-auto">
        {rows.map(({ floor, i, problem, status }) => status !== 'hidden' && (
          // Two floors can carry one label, so the key is the place in the list
          <motion.div
            key={i}
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.2, delay: i * 0.04 }}
          >
            <FloorRow
              level={floor.level}
              floorType={floor.floor_type}
              content={summarizeFloor(floor, defenses?.filter((d) => d.architecture === run.architecture_name))}
              password={floor.floor_type === 'password' ? (passwordCloses(floor) ? 'CLOSED' : 'OPEN') : undefined}
              status={status}
              isCurrent={i === run.current_floor}
              onClick={problem === null && !busy ? () => onNavigate(i) : undefined}
            />
          </motion.div>
        ))}
        {barred && <p role="note" className="px-[4px] py-[3px] text-[11px] text-[#FF6B00]">{barred}</p>}
        {!all && (
          <div className="px-[4px] py-[3px] text-[11px] font-['JetBrains_Mono',monospace] text-[#4A7A9A] tracking-[0.05em] select-none">
            ▼ deeper floors unknown
          </div>
        )}
      </div>
    </motion.div>
  )
}
