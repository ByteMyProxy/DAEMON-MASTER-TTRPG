import { useEffect, useState } from 'react'
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel'
import { Button } from '@/components/ui/button'
import type { CyberpunkCharacter } from '@shared/types/character'
import { getProgramByName } from '@shared/data/GameDataLoader'
import { useNetrunningStore } from '@/state/netrunningStore'
import { useInventoryStore } from '@/state/inventoryStore'
import { ProgramTooltip } from '@/components/character/create/ItemTooltip'

interface CyberDeckTabProps {
  character: CyberpunkCharacter
  campaignId: string
  characterId?: string
}

const TYPE_ORDER: Record<string, number> = {
  booster: 0,
  defender: 1,
  attacker: 2,
  hardware: 3,
  black_ice: 4,
  demon: 5,
}

const TYPE_COLOR: Record<string, string> = {
  booster: '#00BFFF',
  defender: '#00FF94',
  attacker: '#FF2040',
  hardware: '#FF6B00',
  black_ice: '#FF2040',
  demon: '#CC00FF',
}

const TYPE_LABEL: Record<string, string> = {
  booster: 'Booster',
  defender: 'Defender',
  attacker: 'Attacker',
  hardware: 'Hardware',
  black_ice: 'Black ICE',
  cyberdeck: 'Cyberdeck',
  demon: 'Demon',
}

function SlotBar({ used, total }: { used: number; total: number }) {
  const pct = total > 0 ? Math.min((used / total) * 100, 100) : 0
  const overloaded = used > total
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs text-text-muted">
        <span>Option Slots</span>
        <span className={overloaded ? 'text-danger font-bold font-mono' : 'text-text font-mono'}>
          {used} / {total}
          {overloaded && ' — OVERLOADED'}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-none bg-surface-elevated overflow-hidden">
        <div
          className="h-full rounded-none transition-all"
          style={{
            width: `${pct}%`,
            backgroundColor: overloaded ? '#FF2040' : used >= total ? '#FF6B00' : '#00BFFF',
          }}
        />
      </div>
    </div>
  )
}

export function CyberDeckTab({ character, campaignId, characterId }: CyberDeckTabProps) {
  const { loadout, fetchLoadout, updateLoadout } = useNetrunningStore()
  const { items: inventoryItems, fetchInventory, setEquipped } = useInventoryStore()
  const [saving, setSaving] = useState(false)
  const [selectedDeck, setSelectedDeck] = useState<string | null>(null)

  useEffect(() => {
    void fetchLoadout(campaignId)
  }, [campaignId, fetchLoadout])

  useEffect(() => {
    if (characterId) void fetchInventory(characterId)
  }, [characterId, fetchInventory])

  // Derive cyberdecks and programs from inventory if characterId available, else fall back to gear
  const gear = (character.gear ?? []).map(g => typeof g === 'string' ? g : g.name)
  // Cyberware rows are implants, never decks or programs, even when named like one (#288)
  const deckInventory = inventoryItems.filter(i => i.item_category !== 'cyberware')
  const cyberdeckItems = characterId
    ? deckInventory.filter(i => getProgramByName(i.item_name)?.type === 'cyberdeck')
    : gear
        .filter(item => getProgramByName(item)?.type === 'cyberdeck')
        .map(name => ({ id: name, item_name: name }))

  const programEntries = characterId
    ? deckInventory.filter(i => { const e = getProgramByName(i.item_name); return e && e.type !== 'cyberdeck'; })
    : gear
        .filter(item => { const e = getProgramByName(item); return e && e.type !== 'cyberdeck'; })
        .map(name => ({ id: name, item_name: name }))

  // Build display labels — append " #N" when two decks share the same name
  const nameCounters: Record<string, number> = {}
  const deckLabels = cyberdeckItems.map(d => {
    const hasDup = cyberdeckItems.filter(x => x.item_name === d.item_name).length > 1
    if (!hasDup) return d.item_name
    nameCounters[d.item_name] = (nameCounters[d.item_name] ?? 0) + 1
    return `${d.item_name} #${nameCounters[d.item_name]}`
  })

  // Default to first deck on load (keyed by item id)
  useEffect(() => {
    if (!selectedDeck && cyberdeckItems.length > 0) {
      setSelectedDeck(cyberdeckItems[0].id)
    }
  }, [cyberdeckItems, selectedDeck])

  if (cyberdeckItems.length === 0) {
    return (
      <div className="pt-8 flex flex-col items-center gap-3">
        <span
          className="text-[11px] tracking-[0.22em] uppercase text-[#1e3045]"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          No cyberdeck on record
        </span>
      </div>
    )
  }

  // Resolve the selected deck's name (for loadout lookup which is keyed by name)
  const selectedDeckName = cyberdeckItems.find(d => d.id === selectedDeck)?.item_name ?? null

  const deckLoadout = selectedDeckName
    ? (loadout.find((d) => d.deck === selectedDeckName)?.programs ?? [])
    : []

  const deckEntry = selectedDeckName ? getProgramByName(selectedDeckName) : null
  const totalSlots = deckEntry?.slots ?? 7
  const slotsUsed = deckLoadout.reduce((sum, name) => {
    const p = getProgramByName(name)
    return sum + (p?.slot_cost ?? 1)
  }, 0)

  // Count occurrences of each name in the loadout — supports duplicate program names
  const loadoutNameCounts: Record<string, number> = {}
  for (const name of deckLoadout) {
    loadoutNameCounts[name] = (loadoutNameCounts[name] ?? 0) + 1
  }

  // Sort programs by type order, then alphabetically within type
  const sortedProgramEntries = [...programEntries].sort((a, b) => {
    const typeA = getProgramByName(a.item_name)?.type ?? ''
    const typeB = getProgramByName(b.item_name)?.type ?? ''
    const orderDiff = (TYPE_ORDER[typeA] ?? 999) - (TYPE_ORDER[typeB] ?? 999)
    if (orderDiff !== 0) return orderDiff
    return a.item_name.localeCompare(b.item_name)
  })

  // Assign a per-name occurrence index (1-based) to each inventory entry
  const nameSeenCount: Record<string, number> = {}
  const programsWithOccurrence = sortedProgramEntries.map(item => {
    nameSeenCount[item.item_name] = (nameSeenCount[item.item_name] ?? 0) + 1
    return { ...item, occurrenceIndex: nameSeenCount[item.item_name] }
  })

  function isOccurrenceSlotted(name: string, occIdx: number): boolean {
    return (loadoutNameCounts[name] ?? 0) >= occIdx
  }

  async function handleToggle(itemId: string, itemName: string, occurrenceIndex: number) {
    if (!selectedDeckName) return
    setSaving(true)
    try {
      const isSlotted = isOccurrenceSlotted(itemName, occurrenceIndex)
      let nextPrograms: string[]
      if (isSlotted) {
        // Remove only one occurrence of the name
        let removed = false
        nextPrograms = deckLoadout.filter(p => {
          if (!removed && p === itemName) { removed = true; return false }
          return true
        })
      } else {
        nextPrograms = [...deckLoadout, itemName]
      }
      await Promise.all([
        updateLoadout(campaignId, selectedDeckName, nextPrograms),
        characterId ? setEquipped(characterId, itemId, !isSlotted) : Promise.resolve(),
      ])
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4 pt-4">
      {/* Deck selector — only shown when multiple decks exist */}
      {cyberdeckItems.length > 1 && (
        <ScanPanel>
          <SectionLabel label="SELECT DECK" />
          <div className="flex flex-wrap gap-2 px-3 pb-3">
            {cyberdeckItems.map((deck, idx) => (
              <button
                key={deck.id}
                onClick={() => setSelectedDeck(deck.id)}
                className="px-3 py-1.5 text-xs rounded-none border transition-colors"
                style={{
                  borderColor: selectedDeck === deck.id ? '#00BFFF' : '#334155',
                  color: selectedDeck === deck.id ? '#00BFFF' : '#8BBFD4',
                  backgroundColor: selectedDeck === deck.id ? 'rgba(0,191,255,0.08)' : 'transparent',
                  fontFamily: "'JetBrains Mono', monospace",
                }}
              >
                {deckLabels[idx]}
              </button>
            ))}
          </div>
        </ScanPanel>
      )}

      {/* Active deck + slots */}
      {selectedDeckName && (
        <ScanPanel>
          <SectionLabel label={selectedDeckName} />
          <div className="px-3 pb-3">
            <SlotBar used={slotsUsed} total={totalSlots} />
          </div>
        </ScanPanel>
      )}

      {/* Program list */}
      <ScanPanel>
        <SectionLabel label="PROGRAMS" />
        <div className="px-3 pb-3">
          {programEntries.length === 0 ? (
            <span
              className="text-[11px] tracking-[0.22em] uppercase text-[#1e3045]"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              No programs in inventory
            </span>
          ) : (
            <div className="space-y-1">
              {programsWithOccurrence.map((item) => {
                const entry = getProgramByName(item.item_name)
                const slotted = isOccurrenceSlotted(item.item_name, item.occurrenceIndex)
                const slotCost = entry?.slot_cost ?? 1
                const typeLabel = entry ? TYPE_LABEL[entry.type] ?? entry.type : 'Unknown'
                const typeColor = entry ? TYPE_COLOR[entry.type] ?? '#8BBFD4' : '#8BBFD4'

                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between py-1.5 px-2 rounded-none border transition-colors"
                    style={{
                      borderColor: slotted ? typeColor + '60' : '#1E293B',
                      backgroundColor: slotted ? typeColor + '0D' : 'transparent',
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="text-xs font-medium px-1.5 py-0.5 rounded-none"
                        style={{
                          color: typeColor,
                          backgroundColor: typeColor + '18',
                          border: `1px solid ${typeColor}30`,
                          fontFamily: "'Rajdhani', sans-serif",
                          letterSpacing: '0.08em',
                          textTransform: 'uppercase',
                        }}
                      >
                        {typeLabel}
                      </span>
                      {entry ? (
                        <ProgramTooltip item={entry}>
                          <span
                            className="text-sm text-text underline decoration-dotted underline-offset-2 cursor-help"
                            style={{ fontFamily: "'JetBrains Mono', monospace" }}
                          >{item.item_name}</span>
                        </ProgramTooltip>
                      ) : (
                        <span
                          className="text-sm text-text"
                          style={{ fontFamily: "'JetBrains Mono', monospace" }}
                        >{item.item_name}</span>
                      )}
                      <span className="text-xs text-text-muted font-mono">{slotCost} slot{slotCost !== 1 ? 's' : ''}</span>
                    </div>
                    <Button
                      size="sm"
                      variant={slotted ? 'default' : 'outline'}
                      disabled={saving || !selectedDeckName}
                      onClick={() => void handleToggle(item.id, item.item_name, item.occurrenceIndex)}
                      className="h-7 px-3 text-xs rounded-none"
                      style={slotted ? { backgroundColor: typeColor + '25', color: typeColor, borderColor: typeColor + '60' } : {}}
                    >
                      {slotted ? 'Unslot' : 'Slot'}
                    </Button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </ScanPanel>
    </div>
  )
}
