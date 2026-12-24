import { motion } from 'framer-motion'
import { NETRUN_ERRORS, floorDv, foesInReach, type Foe } from '@shared/netrunning/rules'
import { abilityProblem } from '@shared/netrunning/abilities'
import type { NetFloor } from '@shared/types/netrun'
import { boosterTerms, type InterfaceAbility } from '@shared/netrunning/programEffects'
import { sumModifiers } from '@shared/dice/modifiers'
import { getNetArchitecture, getProgramByName } from '@shared/data/GameDataLoader'
import { useCatalogStore } from '@/state/catalogStore'
import { useNetrunningStore } from '@/state/netrunningStore'
import { useCampaignStore } from '@/state/campaignStore'
import { ControlledNodes } from './ControlledNodes'
import { ScannerButton } from './ScannerButton'
import { VirusProgress } from './VirusProgress'

function PanelHeader({ label, accent }: { label: string; accent?: string }) {
  return (
    <div className="px-[10px] py-[4px] border-b border-[#152233] flex justify-between items-center">
      <span className="font-['Rajdhani',sans-serif] text-xs font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">{label}</span>
      {accent && <span className="text-[11px] text-[#4A7A9A] tracking-[0.1em]">{accent}</span>}
    </div>
  )
}

const ABILITIES = [
  { id: 'backdoor', name: 'Backdoor', desc: 'Break through Passwords and obstructions', actions: 1, formula: 'Interface vs Password DV' },
  { id: 'cloak', name: 'Cloak', desc: 'Hide traces of actions and any Virus left', actions: 1, formula: 'Interface' },
  { id: 'control', name: 'Control', desc: 'Take the Control Node on this floor (cameras, drones, etc.)', actions: 1, formula: 'Interface vs Node DV' },
  { id: 'eye-dee', name: 'Eye-Dee', desc: 'Identify found data and its value', actions: 1, formula: 'Interface vs File DV' },
  { id: 'pathfinder', name: 'Pathfinder', desc: 'See as many floors ahead as your check, up to an obstruction it does not beat', actions: 1, formula: 'Interface' },
  { id: 'virus', name: 'Virus', desc: 'On the lowest floor: leave up to 2 lasting changes. The GM sets the DV and the NET Actions', actions: '1+', formula: 'Interface vs GM DV' },
  { id: 'zap', name: 'Zap', desc: 'Deal 1d6 REZ damage to a Program or enemy Netrunner', actions: 1, formula: 'Interface vs DEF+d10' },
] as const

interface InterfaceAbilitiesPanelProps {
  interfaceRank: number
  /** Why no NET Action can be spent now, or null. */
  netBlocked: string | null
  /** Why no Meat Action is possible now (the Scanner is one). */
  meatBlocked?: string | null
  /** What a Zap aims at; without it the first one in reach. */
  target?: Foe
}

export function InterfaceAbilitiesPanel({ interfaceRank, netBlocked, meatBlocked = null, target: aim }: InterfaceAbilitiesPanelProps) {
  const programs = useNetrunningStore((s) => s.state?.programs) ?? []
  const run = useNetrunningStore((s) => s.state)
  const busy = useNetrunningStore((s) => s.loading)
  const fightIce = useNetrunningStore((s) => s.fightIce)
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id)
  const tryAbility = useNetrunningStore((s) => s.tryAbility)
  const workOnVirus = useNetrunningStore((s) => s.workOnVirus)
  const target = aim ?? (run ? foesInReach(run.floors, run.current_floor, run.netrunners)[0] : undefined)

  // The server adds the Rezzed Boosters to the roll (#564); the badge reads the same catalog text
  useCatalogStore((c) => c.snapshotVersion)
  const boosterBonus = (ability: InterfaceAbility) => sumModifiers(boosterTerms(programs, ability, getProgramByName))

  const dvOf = (floor: NetFloor) => floorDv(floor, run?.difficulty, getNetArchitecture())

  function handleAbility(id: InterfaceAbility) {
    if (!campaignId) return
    if (id === 'virus') void workOnVirus(campaignId)
    else if (id !== 'zap') void tryAbility(campaignId, id)
    else if (target) void fightIce(campaignId, 'zap', target)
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
        {run && campaignId && <VirusProgress campaignId={campaignId} run={run} busy={busy} blocked={netBlocked} />}
        {run && campaignId && <ControlledNodes campaignId={campaignId} run={run} busy={busy} blocked={netBlocked} />}
        <ScannerButton campaignId={campaignId ?? ''} blocked={meatBlocked} />
        {ABILITIES.map((ability, i) => {
          const bonus = boosterBonus(ability.id)
          const blocked = netBlocked ?? (run && abilityProblem(run, ability.id, dvOf))
          return (
            <motion.button
              key={ability.name}
              onClick={() => handleAbility(ability.id)}
              disabled={busy || blocked !== null}
              title={blocked ?? undefined}
              initial={{ opacity: 0, x: -4 }}
              // The animation writes the opacity inline, so a disabled class would not show
              animate={{ opacity: blocked === null ? 1 : 0.45, x: 0 }}
              transition={{ duration: 0.2, delay: i * 0.03 }}
              className="flex items-center gap-2 px-2 py-1 rounded-sm text-left hover:bg-[#152233]/50 transition-colors group w-full"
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
                  color: ability.actions !== 1 ? '#FF6B00' : '#00BFFF',
                  backgroundColor: ability.actions !== 1 ? '#FF6B0015' : '#00BFFF15',
                  border: `1px solid ${ability.actions !== 1 ? '#FF6B0030' : '#00BFFF30'}`,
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
      </div>
    </motion.div>
  )
}
