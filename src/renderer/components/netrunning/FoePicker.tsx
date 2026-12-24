import { foeHealth, type Foe } from '@shared/netrunning/rules'

/** Which Black ICE, Demon or enemy Netrunner the attack buttons aim at. Only with a choice. */
export function FoePicker({ foes, target, onPick }: { foes: readonly Foe[]; target: Foe | null; onPick: (id: string | undefined) => void }) {
  if (foes.length < 2) return null
  return (
    <div role="group" aria-label="Target" className="flex flex-wrap items-center gap-1.5 text-[11px] font-['Rajdhani',sans-serif]">
      <span className="tracking-[0.15em] text-[#4A7A9A] uppercase">Target</span>
      {foes.map((foe) => (
        <button
          key={foe.id}
          type="button"
          aria-pressed={foe === target}
          onClick={() => onPick(foe.id)}
          className={`rounded-sm border px-2 py-0.5 font-semibold tracking-[0.08em] uppercase transition-colors ${
            foe === target ? 'border-[#FF2040] bg-[#FF2040]/15 text-[#FF2040]' : 'border-[#4A7A9A]/60 text-[#8BBFD4] hover:bg-[#152233]'
          }`}
        >
          {foe.name} {foeHealth(foe).current}/{foeHealth(foe).max}
        </button>
      ))}
    </div>
  )
}
