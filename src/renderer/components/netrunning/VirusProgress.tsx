import type { NetrunState } from '@shared/types/netrun'
import { abilityProblem } from '@shared/netrunning/abilities'
import { useNetrunningStore } from '@/state/netrunningStore'

interface Props { campaignId: string; run: NetrunState; busy: boolean; blocked: string | null }

const BUTTON = 'shrink-0 rounded-sm border border-[#00BFFF]/40 px-1.5 py-0.5 text-[10px] font-semibold tracking-[0.1em] text-[#00BFFF] uppercase hover:bg-[#00BFFF]/10 disabled:opacity-50'

/** The Virus the GM priced: what it does, how far it is, and NET Actions to put into it. Its DV stays the GM's. */
export function VirusProgress({ campaignId, run, busy, blocked }: Props) {
  const work = useNetrunningStore((s) => s.workOnVirus)
  const drop = useNetrunningStore((s) => s.dropVirus)
  const { virus } = run
  if (!virus) return null
  const problem = blocked ?? abilityProblem(run, 'virus', () => undefined)
  const off = busy || problem !== null
  return (
    <section aria-label="Virus" className="mb-1 flex flex-col gap-1 rounded-sm border border-[#152233] px-2 py-1 text-[11px] text-[#8BBFD4]">
      <ul className="list-disc pl-4 break-words">{virus.changes.map((c, i) => <li key={i}>{c.text}</li>)}</ul>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="flex-1">{virus.spent} of {virus.cost} NET Actions done</span>
        <button className={BUTTON} disabled={off} title={problem ?? undefined} onClick={() => void work(campaignId, 1)}>Work 1</button>
        <button className={BUTTON} disabled={off} title={problem ?? undefined} onClick={() => void work(campaignId)}>Work all</button>
        <button className={BUTTON} disabled={busy} title="What you put into it is lost" onClick={() => void drop(campaignId)}>Drop</button>
      </div>
    </section>
  )
}
