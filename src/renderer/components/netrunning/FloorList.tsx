import { motion } from 'framer-motion'
import type { NetFloor } from '@shared/types/netrun'
import { FloorRow } from './FloorRow'

function PanelHeader({ label, accent }: { label: string; accent?: string }) {
  return (
    <div className="px-[10px] py-[4px] border-b border-[#152233] flex justify-between items-center">
      <span className="font-['Rajdhani',sans-serif] text-xs font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">{label}</span>
      {accent && <span className="text-[11px] text-[#4A7A9A] tracking-[0.1em]">{accent}</span>}
    </div>
  )
}

interface FloorListProps {
  floors: NetFloor[]
  currentFloor: number
  visitedFloors: number[]
  scoutedFloors: string[]
  pursuingIce: string[]
  onNavigate?: (targetIndex: number) => void
}

/** Parse the leading integer from a level string, e.g. "3a" → 3, "2" → 2 */
function getFloorDepth(level: string): number {
  const m = level.match(/^(\d+)/)
  return m ? parseInt(m[1], 10) : 0
}

function getFloorStatus(
  floor: NetFloor,
  floorIndex: number,
  currentFloor: number,
  visitedFloors: number[],
  scoutedFloors: string[],
): 'cleared' | 'revealed' | 'active' | 'scouted' | 'hidden' | 'bypassed' {
  const hasActiveIce = floor.ice.some((ice) => ice.status === 'active')
  const hasBypassedIce = floor.ice.some((ice) => ice.status === 'bypassed')
  if (floorIndex === currentFloor) return hasActiveIce ? 'active' : (hasBypassedIce ? 'bypassed' : 'cleared')
  if (visitedFloors.includes(floorIndex)) return hasActiveIce ? 'revealed' : (hasBypassedIce ? 'bypassed' : 'cleared')
  if (scoutedFloors.includes(String(floor.level))) return 'scouted'
  return 'hidden'
}

const ICE_STATUS_TAG: Record<string, string> = {
  active: 'ACTIVE',
  bypassed: 'BYPSD',
  derezzed: 'DRZD',
  not_encountered: '',
}

function summarizeFloor(floor: NetFloor, pursuingIce: string[]): string | null {
  const parts: string[] = []
  if (floor.ice.length > 0) {
    const iceDesc = floor.ice.map((ic) => {
      const tag = pursuingIce.includes(ic.name)
        ? 'PRSNG'
        : (ICE_STATUS_TAG[ic.status] ?? '')
      return tag ? `${ic.name}[${tag}]` : ic.name
    })
    parts.push(iceDesc.join(', '))
  }
  if (floor.files && floor.files.length > 0) {
    parts.push(`Files: ${floor.files.length}`)
  }
  if (floor.controls && floor.controls.length > 0) {
    parts.push(`Controls: ${floor.controls.length}`)
  }
  return parts.length > 0 ? parts.join(' | ') : null
}

export function FloorList({ floors, currentFloor, visitedFloors, scoutedFloors, pursuingIce, onNavigate }: FloorListProps) {
  const statuses = floors.map((floor, i) => getFloorStatus(floor, i, currentFloor, visitedFloors, scoutedFloors))
  const hasHiddenFloors = statuses.some((s) => s === 'hidden')
  const knownCount = statuses.filter((s) => s !== 'hidden').length
  const accentLabel = hasHiddenFloors ? `${knownCount}+ FLOORS` : `${floors.length} FLOORS`

  const currentDepth = getFloorDepth(floors[currentFloor]?.level ?? String(currentFloor))

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="bg-[#0B1826] border border-[#152233] rounded-sm overflow-hidden"
    >
      <PanelHeader label="Net Architecture" accent={accentLabel} />
      <div className="p-1 flex flex-col gap-px max-h-[300px] overflow-y-auto">
        {floors.map((floor, i) => {
          const status = statuses[i]
          if (status === 'hidden') return null
          // Navigable if adjacent depth (±1 level number) — handles branches like 3a/3b both reachable from 2
          const depthDelta = getFloorDepth(floor.level) - currentDepth
          const isNavigable = onNavigate !== undefined && (depthDelta === 1 || depthDelta === -1)
          return (
            <motion.div
              key={floor.level}
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.2, delay: i * 0.04 }}
            >
              <FloorRow
                level={floor.level}
                floorType={floor.floor_type}
                content={summarizeFloor(floor, pursuingIce)}
                status={status}
                isCurrent={i === currentFloor}
                isNavigable={isNavigable}
                onClick={isNavigable ? () => onNavigate(i) : undefined}
              />
            </motion.div>
          )
        })}
        {hasHiddenFloors && (
          <div className="px-[4px] py-[3px] text-[11px] font-['JetBrains_Mono',monospace] text-[#4A7A9A] tracking-[0.05em] select-none">
            ▼ deeper floors unknown
          </div>
        )}
      </div>
    </motion.div>
  )
}
