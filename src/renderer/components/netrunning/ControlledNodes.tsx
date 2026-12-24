import type { NetrunState } from '@shared/types/netrun'
import { RUNNER, operateProblem } from '@shared/netrunning/abilities'
import { useNetrunningStore } from '@/state/netrunningStore'

interface Props { campaignId: string; run: NetrunState; busy: boolean; blocked: string | null }

const BUTTON = 'shrink-0 rounded-sm border border-[#00BFFF]/40 px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.1em] text-[#00BFFF] uppercase hover:bg-[#00BFFF]/10 disabled:opacity-50 max-w-full truncate'

/** The Control Nodes the runner holds: each works once per Turn, from any floor (Core PDF p.200). */
export function ControlledNodes({ campaignId, run, busy, blocked }: Props) {
  const operate = useNetrunningStore((s) => s.operateNode)
  const held = run.floors.filter((f) => f.control?.by === RUNNER)
  if (held.length === 0) return null
  return (
    <section aria-label="Control Nodes you hold" className="mb-1 flex flex-col gap-1 rounded-sm border border-[#152233] px-2 py-1 text-[11px] text-[#8BBFD4]">
      {held.map((floor) => {
        const problem = blocked ?? operateProblem(floor)
        const devices = floor.controls?.length ? [...new Set(floor.controls)] : [undefined]
        return (
          <div key={floor.level} className="flex flex-wrap items-center gap-1.5">
            <span>Control Node, floor {floor.level}</span>
            {devices.map((device) => (
              <button key={device ?? ''} className={BUTTON} disabled={busy || problem !== null} title={problem ?? device} onClick={() => void operate(campaignId, floor.level, device)}>
                {device ?? 'Operate'}
              </button>
            ))}
          </div>
        )
      })}
    </section>
  )
}
