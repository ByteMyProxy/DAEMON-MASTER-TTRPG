import { useEffect, useMemo, useState } from 'react'
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel'
import { Button } from '@/components/ui/button'
import type { CyberpunkCharacter } from '@shared/types/character'
import { getProgramByName, getNetrunnerPrograms } from '@shared/data/GameDataLoader'
import { useCatalogStore } from '@/state/catalogStore'
import { CatalogNotice } from '@/components/catalog/CatalogNotice'
import { catalogAvailability } from '@/components/catalog/catalogAvailability'
import { catalogProgramFor, classifyDeckRow, deckSlots, effectiveDeckLoadout, programView, unknownProgramGearCount } from './deckView'
import { safeParseItemData } from './gearDetail'
import { useNetrunningStore } from '@/state/netrunningStore'
import { useInventoryStore } from '@/state/inventoryStore'
import { ProgramTooltip } from '@/components/character/create/ItemTooltip'

interface CyberDeckTabProps {
  character: CyberpunkCharacter
  campaignId: string
  characterId?: string
}

// Maps, not plain objects: program types can come from stored item_data (never a plain-object key)
const TYPE_ORDER: ReadonlyMap<string, number> = new Map([
  ['booster', 0],
  ['defender', 1],
  ['attacker', 2],
  ['hardware', 3],
  ['black_ice', 4],
  ['demon', 5],
])

const TYPE_COLOR: ReadonlyMap<string, string> = new Map([
  ['booster', '#00BFFF'],
  ['defender', '#00FF94'],
  ['attacker', '#FF2040'],
  ['hardware', '#FF6B00'],
  ['black_ice', '#FF2040'],
  ['demon', '#CC00FF'],
])

const TYPE_LABEL: ReadonlyMap<string, string> = new Map([
  ['booster', 'Booster'],
  ['defender', 'Defender'],
  ['attacker', 'Attacker'],
  ['hardware', 'Hardware'],
  ['black_ice', 'Black ICE'],
  ['cyberdeck', 'Cyberdeck'],
  ['demon', 'Demon'],
])

const DEFAULT_TYPE_COLOR = '#8BBFD4'

interface DeckRow { id: string; item_name: string; item_category: string; item_data: string; item_key?: string; equipped: number }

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
  const lost = useNetrunningStore((s) => s.state?.programs?.filter((p) => p.status === 'destroyed').length ?? 0) // #566: gone from the deck and the inventory
  const { items: inventoryItems, fetchInventory, setEquipped } = useInventoryStore()
  const [saving, setSaving] = useState(false)
  const [selectedDeck, setSelectedDeck] = useState<string | null>(null)

  useEffect(() => {
    void fetchLoadout(campaignId)
  }, [campaignId, fetchLoadout, lost])

  useEffect(() => {
    if (characterId) void fetchInventory(characterId)
  }, [characterId, fetchInventory, lost])

  const catalogStatus = useCatalogStore((s) => s.status)
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion)

  // Derive cyberdecks and programs from inventory if characterId available, else fall back to gear.
  // Inventory rows the catalog lacks are classified from their stored item_data; cyberware never counts (#288).
  const { cyberdeckItems, programEntries, unknownGearCount } = useMemo(() => {
    const rows: DeckRow[] = characterId
      ? inventoryItems.filter(i => i.character_id === characterId).map(i => ({ // the shared store can still hold another sheet's rows
          id: i.id, item_name: i.item_name, item_category: i.item_category, item_data: i.item_data, item_key: i.item_key,
          equipped: i.equipped,
        }))
      : (character.gear ?? []).map(g => {
          const name = typeof g === 'string' ? g : g.name
          // Gear rows carry no item_data: only the catalog can classify them (unknown ones are counted below)
          return { id: name, item_name: name, item_category: '', item_data: '{}', equipped: 0 }
        })
    const decks: DeckRow[] = []
    const programs: DeckRow[] = []
    for (const r of rows) {
      const kind = classifyDeckRow(r, getProgramByName)
      if (kind === 'cyberdeck') decks.push(r)
      else if (kind === 'program') programs.push(r)
    }
    return {
      cyberdeckItems: decks,
      programEntries: programs,
      unknownGearCount: characterId ? 0 : unknownProgramGearCount(character.gear, getProgramByName),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog reads
  }, [inventoryItems, character.gear, characterId, catalogVersion])

  const programsAvailability = catalogAvailability(catalogStatus, catalogVersion, getNetrunnerPrograms())
  const notices = (
    <>
      <CatalogNotice availability={programsAvailability} label="programs" />
      {unknownGearCount > 0 && (
        <div role="status" className="border border-l-2 border-warning/50 border-l-warning bg-surface-raised px-3 py-2 font-mono text-xs text-warning">
          {unknownGearCount} program or cyberdeck item(s) are not in the current catalog.
        </div>
      )}
    </>
  )

  // Build display labels — append " #N" when two decks share the same name
  const nameCounters = new Map<string, number>()
  const deckLabels = cyberdeckItems.map(d => {
    const hasDup = cyberdeckItems.filter(x => x.item_name === d.item_name).length > 1
    if (!hasDup) return d.item_name
    const n = (nameCounters.get(d.item_name) ?? 0) + 1
    nameCounters.set(d.item_name, n)
    return `${d.item_name} #${n}`
  })

  // Default to the equipped deck, else the first deck (keyed by item id)
  useEffect(() => {
    if (!selectedDeck && cyberdeckItems.length > 0) {
      setSelectedDeck((cyberdeckItems.find(d => d.equipped === 1) ?? cyberdeckItems[0]).id)
    }
  }, [cyberdeckItems, selectedDeck])

  if (cyberdeckItems.length === 0) {
    return (
      <div className="space-y-4 pt-4">
        {notices}
        <div className="pt-4 flex flex-col items-center gap-3">
          <span
            className="text-[11px] tracking-[0.22em] uppercase text-[#1e3045]"
            style={{ fontFamily: "'Rajdhani', sans-serif" }}
          >
            No cyberdeck on record
          </span>
        </div>
      </div>
    )
  }

  // Resolve the selected deck's name (for loadout lookup which is keyed by name)
  const selectedDeckName = cyberdeckItems.find(d => d.id === selectedDeck)?.item_name ?? null

  const selectedDeckRow = cyberdeckItems.find(d => d.id === selectedDeck)
  // #473: the loadout entry for this deck, else (like jack-in) the equipped catalog programs of an equipped or only deck
  const deckLoadout = selectedDeckName && selectedDeckRow
    ? effectiveDeckLoadout(loadout, selectedDeckName, selectedDeckRow.equipped === 1, cyberdeckItems.length, programEntries, getProgramByName)
    : []

  const deckEntry = selectedDeckRow ? catalogProgramFor(selectedDeckRow, getProgramByName) : undefined
  const totalSlots = deckSlots(deckEntry, selectedDeckRow ? safeParseItemData(selectedDeckRow.item_data) : {})

  // Program type and slot cost from the catalog, else the row's stored item_data
  const viewOf = (row: DeckRow) => programView(catalogProgramFor(row, getProgramByName), safeParseItemData(row.item_data))
  const slotsUsed = deckLoadout.reduce((sum, name) => {
    const row = programEntries.find(r => r.item_name === name)
    return sum + (row ? viewOf(row).slotCost : programView(getProgramByName(name), {}).slotCost)
  }, 0)

  // Count occurrences of each name in the loadout — supports duplicate program names
  const loadoutNameCounts = new Map<string, number>()
  for (const name of deckLoadout) {
    loadoutNameCounts.set(name, (loadoutNameCounts.get(name) ?? 0) + 1)
  }

  // Sort programs by type order, then alphabetically within type
  const sortedProgramEntries = [...programEntries].sort((a, b) => {
    const typeA = viewOf(a).type ?? ''
    const typeB = viewOf(b).type ?? ''
    const orderDiff = (TYPE_ORDER.get(typeA) ?? 999) - (TYPE_ORDER.get(typeB) ?? 999)
    if (orderDiff !== 0) return orderDiff
    return a.item_name.localeCompare(b.item_name)
  })

  // Assign a per-name occurrence index (1-based) to each inventory entry
  const nameSeenCount = new Map<string, number>()
  const programsWithOccurrence = sortedProgramEntries.map(item => {
    const n = (nameSeenCount.get(item.item_name) ?? 0) + 1
    nameSeenCount.set(item.item_name, n)
    return { ...item, occurrenceIndex: n }
  })
  const hasUnknownPrograms = programEntries.some(r => catalogProgramFor(r, getProgramByName) === undefined)

  function isOccurrenceSlotted(name: string, occIdx: number): boolean {
    return (loadoutNameCounts.get(name) ?? 0) >= occIdx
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
      {notices}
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
                const entry = catalogProgramFor(item, getProgramByName)
                const slotted = isOccurrenceSlotted(item.item_name, item.occurrenceIndex)
                const view = viewOf(item)
                const slotCost = view.slotCost
                const typeLabel = view.type === null ? 'Unknown' : TYPE_LABEL.get(view.type) ?? view.type
                const typeColor = view.type === null ? DEFAULT_TYPE_COLOR : TYPE_COLOR.get(view.type) ?? DEFAULT_TYPE_COLOR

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
                      {!entry && (
                        <span className="text-[10px] text-warning font-mono">(not in catalog)</span>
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
          {hasUnknownPrograms && (
            <p className="mt-2 text-[10px] text-text-muted font-mono">
              Programs not in the current catalog are not loaded into a dive.
            </p>
          )}
        </div>
      </ScanPanel>
    </div>
  )
}
