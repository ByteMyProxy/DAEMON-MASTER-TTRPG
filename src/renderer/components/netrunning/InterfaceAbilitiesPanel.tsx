import { motion } from 'framer-motion'
import { useInterfaceRollStore } from '@/state/interfaceRollStore'
import { NETRUN_ERRORS, floorDv, iceInReach, passwordCloses } from '@shared/netrunning/rules'
import { boosterTerms, type InterfaceAbility } from '@shared/netrunning/programEffects'
import { sumModifiers } from '@shared/dice/modifiers'
import { getNetArchitecture, getProgramByName } from '@shared/data/GameDataLoader'
import { useCatalogStore } from '@/state/catalogStore'
import { useNetrunningStore } from '@/state/netrunningStore'
import { useCampaignStore } from '@/state/campaignStore'
import { ScannerButton } from './ScannerButton'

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
  { id: 'cloak', name: 'Cloak', desc: 'Hide traces of actions and any Virus left', actions: 1, formula: 'Interface vs DV' },
  { id: 'control', name: 'Control', desc: 'Operate a Control Node (cameras, drones, etc.)', actions: 1, formula: 'Interface vs Node DV' },
  { id: 'eye-dee', name: 'Eye-Dee', desc: 'Identify found data and its value', actions: 1, formula: 'Interface vs DV' },
  { id: 'pathfinder', name: 'Pathfinder', desc: 'See as many floors ahead as your check, up to an obstruction it does not beat', actions: 1, formula: 'Interface' },
  { id: 'virus', name: 'Virus', desc: 'On the lowest floor: leave up to 2 lasting changes. The GM sets the DV and the NET Actions', actions: '1+', formula: 'Interface vs GM DV' },
  { id: 'zap', name: 'Zap', desc: 'Deal 1d6 REZ damage to a Program or enemy Netrunner', actions: 1, formula: 'Interface vs DEF+d10' },
] as const

interface InterfaceAbilitiesPanelProps {
  interfaceRank: number
  /** Why no Meat Action is possible now (the Scanner is one). */
  meatBlocked?: string | null
}

export function InterfaceAbilitiesPanel({ interfaceRank, meatBlocked = null }: InterfaceAbilitiesPanelProps) {
  const roll = useInterfaceRollStore((s) => s.roll)
  const busy = useInterfaceRollStore((s) => s.busy)
  const error = useInterfaceRollStore((s) => s.error)
  const programs = useNetrunningStore((s) => s.state?.programs) ?? []
  const spent = useNetrunningStore((s) => (s.state?.net_actions_remaining ?? 0) < 1)
  const run = useNetrunningStore((s) => s.state)
  const fighting = useNetrunningStore((s) => s.loading)
  const fightIce = useNetrunningStore((s) => s.fightIce)
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id)
  const backdoor = useNetrunningStore((s) => s.backdoor)
  const floor = run?.floors[run.current_floor]
  const target = run ? iceInReach(run.floors, run.current_floor)[0] : undefined

  // The server adds the Rezzed Boosters to the roll (#564); the badge reads the same catalog text
  useCatalogStore((c) => c.snapshotVersion)
  const boosterBonus = (ability: InterfaceAbility) => sumModifiers(boosterTerms(programs, ability, getProgramByName))

  // Why an ability the server resolves itself cannot be used here
  const refusal = (id: InterfaceAbility) => {
    if (id === 'zap') return target ? undefined : NETRUN_ERRORS.NO_ICE
    if (id !== 'backdoor') return undefined
    if (!floor || !passwordCloses(floor)) return NETRUN_ERRORS.NO_PASSWORD
    return floorDv(floor, run?.difficulty, getNetArchitecture()) === undefined ? NETRUN_ERRORS.DV_UNKNOWN : undefined
  }

  function handleAbility({ id, name }: (typeof ABILITIES)[number]) {
    if (id === 'backdoor') {
      if (campaignId) void backdoor(campaignId)
      return
    }
    if (id === 'zap') {
      if (campaignId && target) void fightIce(campaignId, 'zap', target)
      return
    }
    void roll({ label: `${name} — Interface`, rank: interfaceRank, ability: id })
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
        <ScannerButton campaignId={campaignId ?? ''} blocked={meatBlocked} />
        {ABILITIES.map((ability, i) => {
          const bonus = boosterBonus(ability.id)
          const blocked = spent ? NETRUN_ERRORS.NO_NET_ACTIONS : refusal(ability.id)
          return (
            <motion.button
              key={ability.name}
              onClick={() => handleAbility(ability)}
              disabled={busy || fighting || blocked !== undefined}
              title={blocked}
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
        {error && <div role="alert" className="px-2 py-1 text-[11px] text-[#FF2040]">{error}</div>}
      </div>
    </motion.div>
  )
}
