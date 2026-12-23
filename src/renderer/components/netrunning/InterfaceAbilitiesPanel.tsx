import { motion } from 'framer-motion'
import { useInterfaceRollStore } from '@/state/interfaceRollStore'
import { NETRUN_ERRORS } from '@shared/netrunning/rules'
import { useNetrunningStore } from '@/state/netrunningStore'

function PanelHeader({ label, accent }: { label: string; accent?: string }) {
  return (
    <div className="px-[10px] py-[4px] border-b border-[#152233] flex justify-between items-center">
      <span className="font-['Rajdhani',sans-serif] text-xs font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">{label}</span>
      {accent && <span className="text-[11px] text-[#4A7A9A] tracking-[0.1em]">{accent}</span>}
    </div>
  )
}

// Rezzed Booster programs grant +2 to a specific Interface Ability (CPR p.201)
const BOOSTER_ABILITY_MAP: Record<string, string> = {
  'Eraser': 'Cloak',
  'See Ya': 'Pathfinder',
  'Worm': 'Backdoor',
}

const ABILITIES = [
  { name: 'Backdoor', desc: 'Break through Passwords and obstructions', actions: 1, formula: 'Interface vs Password DV' },
  { name: 'Cloak', desc: 'Hide traces of actions and any Virus left', actions: 1, formula: 'Interface vs DV' },
  { name: 'Control', desc: 'Operate a Control Node (cameras, drones, etc.)', actions: 1, formula: 'Interface vs Node DV' },
  { name: 'Eye-Dee', desc: 'Identify found data and its value', actions: 1, formula: 'Interface vs DV' },
  { name: 'Pathfinder', desc: 'Scout the Architecture ahead; higher roll = more floors revealed', actions: 1, formula: 'Interface vs DV' },
  { name: 'Virus', desc: 'Leave a persistent Virus at the Architecture bottom (up to 2 effects)', actions: 1, formula: 'Interface vs DV' },
  { name: 'Zap', desc: 'Deal 1d6 REZ damage to a Program or enemy Netrunner', actions: 1, formula: 'Interface vs DEF+d10' },
] as const

interface InterfaceAbilitiesPanelProps {
  interfaceRank: number
}

export function InterfaceAbilitiesPanel({ interfaceRank }: InterfaceAbilitiesPanelProps) {
  const roll = useInterfaceRollStore((s) => s.roll)
  const busy = useInterfaceRollStore((s) => s.busy)
  const error = useInterfaceRollStore((s) => (s.errorFor === 'abilities' ? s.error : null))
  const programs = useNetrunningStore((s) => s.state?.programs) ?? []
  const spent = useNetrunningStore((s) => (s.state?.net_actions_remaining ?? 0) < 1)

  // Collect +2 bonuses from each rezzed Booster program
  const boosterBonuses: Record<string, number> = {}
  for (const prog of programs) {
    if (prog.type === 'booster' && prog.status === 'rezzed') {
      const ability = BOOSTER_ABILITY_MAP[prog.name]
      if (ability) boosterBonuses[ability] = (boosterBonuses[ability] ?? 0) + 2
    }
  }

  function handleAbility(abilityName: string) {
    const bonus = boosterBonuses[abilityName] ?? 0
    const boosterName = Object.entries(BOOSTER_ABILITY_MAP).find(([, v]) => v === abilityName)?.[0]
    const label = bonus > 0
      ? `${abilityName} — Interface [+${bonus} ${boosterName}]`
      : `${abilityName} — Interface`
    void roll('abilities', { label, rank: interfaceRank, program: { name: boosterName, bonus } })
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: 0.2 }}
      className="bg-[#0B1826] border border-[#152233] rounded-sm overflow-hidden"
    >
      <PanelHeader label="Interface Abilities" accent={`RANK ${interfaceRank}`} />
      <div className="p-1.5 flex flex-col gap-0.5">
        {ABILITIES.map((ability, i) => {
          const bonus = boosterBonuses[ability.name] ?? 0
          return (
            <motion.button
              key={ability.name}
              onClick={() => handleAbility(ability.name)}
              disabled={busy || spent}
              title={spent ? NETRUN_ERRORS.NO_NET_ACTIONS : undefined}
              initial={{ opacity: 0, x: -4 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.2, delay: i * 0.03 }}
              className="flex items-center gap-2 px-2 py-1 rounded-sm text-left hover:bg-[#152233]/50 transition-colors group w-full disabled:opacity-50"
            >
              {/* Name */}
              <span className="font-['Rajdhani',sans-serif] text-xs font-semibold text-[#D4EEF8] tracking-[0.05em] w-[70px] shrink-0 group-hover:text-[#00BFFF] transition-colors">
                {ability.name}
              </span>

              {/* Description */}
              <span className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] flex-1 truncate">
                {ability.desc}
              </span>

              {/* Active Booster bonus badge */}
              {bonus > 0 && (
                <span className="text-[10px] font-bold tracking-[0.1em] px-1 py-0.5 rounded-sm shrink-0 text-[#00FF94] bg-[#00FF94]/10 border border-[#00FF94]/30">
                  +{bonus} BST
                </span>
              )}

              {/* Actions cost */}
              <span
                className="text-[10px] font-bold tracking-[0.1em] px-1 py-0.5 rounded-sm shrink-0"
                style={{
                  color: ability.actions > 1 ? '#FF6B00' : '#00BFFF',
                  backgroundColor: ability.actions > 1 ? '#FF6B0015' : '#00BFFF15',
                  border: `1px solid ${ability.actions > 1 ? '#FF6B0030' : '#00BFFF30'}`,
                }}
              >
                {ability.actions} ACT
              </span>

              {/* Formula */}
              <span className="text-[10px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] tracking-[0.05em] w-[130px] shrink-0 text-right">
                {ability.formula}
              </span>
            </motion.button>
          )
        })}
        {error && <div role="alert" className="px-2 py-1 text-[11px] text-[#FF2040]">{error}</div>}
      </div>
    </motion.div>
  )
}
