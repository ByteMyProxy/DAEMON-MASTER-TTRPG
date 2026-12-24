import { useEffect, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'

type FilterTab = 'all' | 'combat' | 'interface' | 'system'

const FILTER_TABS: { id: FilterTab; label: string; activeColor: string }[] = [
  { id: 'all',       label: 'ALL',       activeColor: '#8BBFD4' },
  { id: 'combat',    label: 'COMBAT',    activeColor: '#FF2040' },
  { id: 'interface', label: 'INTERFACE', activeColor: '#00FF94' },
  { id: 'system',    label: 'SYSTEM',    activeColor: '#00BFFF' },
]

function isTurnDivider(entry: string): boolean {
  return entry.startsWith('--- Turn') || /^TURN \d+/.test(entry)
}

function getCategory(entry: string): 'combat' | 'interface' | 'system' {
  const t = entry.toUpperCase()
  if (/^(ATTACK|ZAP|ICE ATTACK|YOUR ICE|TRAP|DEMON|AMBUSH|UNSAFE JACK OUT|DAMAGE|DEFEND|SLIDE)/.test(t)) return 'combat'
  if (/^(SCANNER|BACKDOOR|PASSWORD|CLOAK|CONTROL|EYE-DEE|PATHFINDER|VIRUS|INTERFACE)/.test(t)) return 'interface'
  return 'system'
}

function filterLog(log: string[], filter: FilterTab): string[] {
  if (filter === 'all') return log
  return log.filter(e => isTurnDivider(e) || getCategory(e) === filter)
}

function countCategory(log: string[], cat: Exclude<FilterTab, 'all'>): number {
  return log.filter(e => !isTurnDivider(e) && getCategory(e) === cat).length
}

/** How an Interface Ability ends in the log. */
const WON = /— (OPEN|TAKEN|IDENTIFIED|PLANTED)$/
const LOST = /— (IT HOLDS|IT RESISTS|IT STAYS A MYSTERY|IT DOES NOT TAKE)$/

function getEntryColor(entry: string): string {
  const lower = entry.toLowerCase()
  if (lower.startsWith('ice attack') || lower.startsWith('demon zap')) return lower.includes('— hit') ? '#FF2040' : '#00FF94'
  if (/^(your ice|trap)/.test(lower)) return lower.includes('miss') || lower.includes('nothing') ? '#FF2040' : '#00FF94'
  if (lower.includes('success') || lower.includes('hit') || WON.test(entry)) return '#00FF94'
  if (lower.includes('damage') || lower.includes('destroyed') || lower.includes('failed') || lower.includes('miss') || LOST.test(entry)) return '#FF2040'
  if (lower.includes('derezzed') || lower.includes('deactivated')) return '#FF6B00'
  if (lower.includes('moved') || lower.includes('floor') || lower.includes('jack')) return '#00BFFF'
  const cat = getCategory(entry)
  if (cat === 'interface') return '#00FF94'
  if (cat === 'combat') return '#FF6B6B'
  return '#8BBFD4'
}

const CATEGORY_RAIL: Record<string, string> = {
  combat:    '#FF2040',
  interface: '#00FF94',
  system:    '#00BFFF',
}

interface Props {
  log: string[]
  turnNumber: number
}

export function EncounterLog({ log, turnNumber }: Props) {
  const [activeFilter, setActiveFilter] = useState<FilterTab>('all')
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [log.length, activeFilter])

  const filtered = filterLog(log, activeFilter)
  const activeCfg = FILTER_TABS.find(t => t.id === activeFilter)!

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: 0.15 }}
      className="bg-[#0B1826] border border-[#152233] rounded-sm overflow-hidden"
    >
      {/* Header */}
      <div className="px-[10px] py-[4px] border-b border-[#152233] flex justify-between items-center bg-[#080E18]">
        <span className="font-['Rajdhani',sans-serif] text-xs font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">
          Encounter Log
        </span>
        <span className="text-[10px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] tracking-[0.1em]">
          Turn-{String(turnNumber).padStart(3, '0')}
        </span>
      </div>

      {/* Filter tabs */}
      <div className="flex border-b border-[#152233]">
        {FILTER_TABS.map((tab, idx) => {
          const count = tab.id !== 'all'
            ? countCategory(log, tab.id)
            : log.filter(e => !isTurnDivider(e)).length
          const isActive = activeFilter === tab.id
          return (
            <button
              key={tab.id}
              onClick={() => setActiveFilter(tab.id)}
              className="flex-1 flex items-center justify-center gap-1 py-[5px] transition-colors relative"
              style={{
                background: isActive ? `${tab.activeColor}10` : 'transparent',
                borderRight: idx < FILTER_TABS.length - 1 ? '1px solid #152233' : 'none',
              }}
            >
              <span
                className="font-['Rajdhani',sans-serif] text-[10px] font-semibold tracking-[0.12em] transition-colors"
                style={{ color: isActive ? tab.activeColor : '#4A7A9A' }}
              >
                {tab.label}
              </span>
              {count > 0 && (
                <span
                  className="text-[9px] font-['JetBrains_Mono',monospace] px-[4px] py-[1px] rounded-sm leading-none tabular-nums"
                  style={{
                    color:      isActive ? tab.activeColor : '#4A7A9A',
                    background: isActive ? `${tab.activeColor}20` : 'rgba(74,122,154,0.12)',
                    minWidth: 16,
                    textAlign: 'center',
                  }}
                >
                  {count}
                </span>
              )}
              {isActive && (
                <motion.div
                  layoutId="encounter-tab-indicator"
                  className="absolute bottom-0 left-0 right-0 h-[2px]"
                  style={{ background: `linear-gradient(90deg, transparent, ${tab.activeColor}, transparent)` }}
                  transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                />
              )}
            </button>
          )
        })}
      </div>

      {/* Log entries */}
      <div ref={scrollRef} className="p-[6px] max-h-[160px] overflow-y-auto flex flex-col gap-0">
        <AnimatePresence mode="popLayout">
          {filtered.length === 0 ? (
            <motion.span
              key="empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="text-[11px] text-[#4A7A9A] font-['JetBrains_Mono',monospace] tracking-[0.1em] italic px-1 py-2"
            >
              {activeFilter === 'all' ? 'No events logged.' : `No ${activeFilter} events.`}
            </motion.span>
          ) : (
            filtered.map((entry, i) => {
              if (isTurnDivider(entry)) {
                return (
                  <div key={`div-${i}`} className="flex items-center gap-2 py-[3px] px-1">
                    <div
                      className="flex-1 h-px"
                      style={{ background: 'repeating-linear-gradient(90deg, #152233 0, #152233 3px, transparent 3px, transparent 7px)' }}
                    />
                    <span className="text-[9px] text-[#2E4A5A] font-['JetBrains_Mono',monospace] tracking-[0.2em] uppercase">
                      {entry.replace('--- ', '')}
                    </span>
                    <div
                      className="flex-1 h-px"
                      style={{ background: 'repeating-linear-gradient(90deg, #152233 0, #152233 3px, transparent 3px, transparent 7px)' }}
                    />
                  </div>
                )
              }

              const cat = getCategory(entry)
              const rail = CATEGORY_RAIL[cat]

              return (
                <motion.div
                  key={`${i}-${entry}`}
                  initial={{ opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.15 }}
                  className="relative pl-[9px] pr-[6px] py-[3px] font-['JetBrains_Mono',monospace] text-[11px] leading-normal"
                  style={{ color: getEntryColor(entry) }}
                >
                  {/* Category rail — absolute so it never fights text height */}
                  <div className="absolute left-0 top-0 bottom-0 w-[2px]" style={{ background: rail, opacity: 0.45 }} />
                  {entry}
                </motion.div>
              )
            })
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  )
}
