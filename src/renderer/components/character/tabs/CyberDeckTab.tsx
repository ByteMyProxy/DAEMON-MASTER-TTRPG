import { useEffect, useMemo, useState } from 'react'
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel'
import { Button } from '@/components/ui/button'
import type { CyberpunkCharacter } from '@shared/types/character'
import { getCyberware, getProgramByName, getNetrunnerPrograms } from '@shared/data/GameDataLoader'
import { cachedCyberwareLookup } from '@shared/data/cyberwareInstall'
import { DECK_ERRORS, deckJobs, deckUnusable, installOf, installProblem, isSaved, ownedDecks, pickDeck, savedIn, slotsUsed, wearsSuit, type DeckRow } from '@shared/netrunning/deck'
import { foreignLocks, savedOnDeck } from '@shared/netrunning/hardware'
import { apiClient } from '@/lib/api'
import { nightMarketChanged } from '@/lib/nightMarket'
import { streetEncounterChanged } from '@/lib/streetEncounterChanges'
import { useCatalogStore } from '@/state/catalogStore'
import { CatalogNotice } from '@/components/catalog/CatalogNotice'
import { catalogAvailability } from '@/components/catalog/catalogAvailability'
import { catalogProgramFor, classifyDeckRow, deckLabels, programOfRow, programView, toDeckRows, unknownProgramGearCount, type DeckSourceRow } from './deckView'
import { safeParseItemData } from './gearDetail'
import { useNetrunningStore } from '@/state/netrunningStore'
import { useInventoryStore } from '@/state/inventoryStore'
import { useCombatStore } from '@/state/combatStore'
import { useGmControlledSheet } from '../GmControl'
import { ProgramTooltip } from '@/components/character/create/ItemTooltip'

interface CyberDeckTabProps {
  character: CyberpunkCharacter
  /** Absent for a library character: no time passes there, so installs are done at once. */
  campaignId?: string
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

/** Type badge, name and slot cost of one program or piece of hardware, with its actions. */
function ProgramLine({ row, installed, children }: { row: DeckSourceRow; installed: boolean; children?: React.ReactNode }) {
  const entry = catalogProgramFor(row, getProgramByName)
  const view = programView(entry, safeParseItemData(row.item_data))
  const color = view.type === null ? DEFAULT_TYPE_COLOR : TYPE_COLOR.get(view.type) ?? DEFAULT_TYPE_COLOR
  const mono = { fontFamily: "'JetBrains Mono', monospace" }
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 py-1.5 px-2 rounded-none border transition-colors"
      style={{ borderColor: installed ? color + '60' : '#1E293B', backgroundColor: installed ? color + '0D' : 'transparent' }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="text-xs font-medium px-1.5 py-0.5 rounded-none"
          style={{
            color, backgroundColor: color + '18', border: `1px solid ${color}30`,
            fontFamily: "'Rajdhani', sans-serif", letterSpacing: '0.08em', textTransform: 'uppercase',
          }}
        >
          {view.type === null ? 'Unknown' : TYPE_LABEL.get(view.type) ?? view.type}
        </span>
        {entry ? (
          <ProgramTooltip item={entry}>
            <span className="text-sm text-text underline decoration-dotted underline-offset-2 cursor-help" style={mono}>{row.item_name}</span>
          </ProgramTooltip>
        ) : (
          <>
            <span className="text-sm text-text" style={mono}>{row.item_name}</span>
            <span className="text-[10px] text-warning font-mono">(not in catalog)</span>
          </>
        )}
        <span className="text-xs text-text-muted font-mono">{view.slotCost} slot{view.slotCost !== 1 ? 's' : ''}</span>
      </div>
      {children}
    </div>
  )
}

const byType = (a: DeckSourceRow, b: DeckSourceRow): number => {
  const order = (r: DeckSourceRow) => TYPE_ORDER.get(programView(catalogProgramFor(r, getProgramByName), safeParseItemData(r.item_data)).type ?? '') ?? 999
  return order(a) - order(b) || a.item_name.localeCompare(b.item_name)
}

function EmptyLine({ text }: { text: string }) {
  return (
    <span className="text-[11px] tracking-[0.22em] uppercase text-text-muted" style={{ fontFamily: "'Rajdhani', sans-serif" }}>{text}</span>
  )
}

export function CyberDeckTab({ character, campaignId, characterId }: CyberDeckTabProps) {
  // Gone from the deck in a run: Destroyed (#566) or in the Backup Drive (#571)
  const lost = useNetrunningStore((s) => `${s.state?.programs?.filter((p) => p.status === 'destroyed').length ?? 0}/${s.state?.saved_programs?.length ?? 0}`)
  const combatStatus = useCombatStore((s) => s.status) // read again after a rest, which is 24 hours of work
  const { items: inventoryItems, fetchInventory, installProgram, uninstallProgram } = useInventoryStore()
  const [busy, setBusy] = useState(false)
  const gmControlled = useGmControlledSheet() // #557
  const [error, setError] = useState<string | null>(null)
  const [lockNote, setLockNote] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)

  useEffect(() => {
    if (characterId) void fetchInventory(characterId)
  }, [characterId, fetchInventory, lost, combatStatus])

  const catalogStatus = useCatalogStore((s) => s.status)
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion)
  const unknownGearCount = characterId ? 0 : unknownProgramGearCount(character.gear, getProgramByName)

  const { rows, decks, labels, programs } = useMemo(() => {
    // the shared store can still hold another sheet's rows
    const own: DeckRow[] = characterId ? toDeckRows(inventoryItems.filter((i) => i.character_id === characterId)) : []
    const found = ownedDecks(own, programOfRow(getProgramByName), cachedCyberwareLookup(getCyberware()))
    return {
      rows: own, decks: found, labels: deckLabels(found),
      programs: own.filter((r) => classifyDeckRow(r, getProgramByName) === 'program').sort(byType),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog reads
  }, [inventoryItems, characterId, catalogVersion])

  const notices = (
    <>
      <CatalogNotice availability={catalogAvailability(catalogStatus, catalogVersion, getNetrunnerPrograms())} label="programs" />
      {unknownGearCount > 0 && (
        <div role="status" className="border border-l-2 border-warning/50 border-l-warning bg-surface-raised px-3 py-2 font-mono text-xs text-warning">
          {unknownGearCount} program or cyberdeck item(s) are not in the current catalog.
        </div>
      )}
    </>
  )

  // A campaign from before characters had an inventory: nothing to record an install on, so the gear is only listed
  if (!characterId) {
    const gear: DeckSourceRow[] = (character.gear ?? []).map((g) => ({ item_name: typeof g === 'string' ? g : g.name, item_category: '', item_data: '{}' }))
    const listed = gear.filter((r) => classifyDeckRow(r, getProgramByName) !== null)
    return (
      <div className="space-y-4 pt-4">
        {notices}
        <ScanPanel>
          <SectionLabel label="CYBERDECK AND PROGRAMS" />
          <div className="px-3 pb-3 space-y-1">
            {listed.length === 0 ? <EmptyLine text="No cyberdeck on record" /> : listed.map((r, i) => <ProgramLine key={i} row={r} installed={false} />)}
            <p className="mt-2 text-xs text-text-muted font-mono">This campaign's character has no inventory, so what is installed cannot be changed here.</p>
          </div>
        </ScanPanel>
      </div>
    )
  }

  const programOf = programOfRow(getProgramByName)
  const deck = decks.find((d) => d.row.id === picked) ?? pickDeck(decks) ?? decks[0]
  const jobs = deckJobs(rows)
  const saved = decks.flatMap((d) => savedOnDeck(rows, d.row.id, programOf))
  const locked = deck !== undefined && foreignLocks(rows, deck.row.id, characterId, programOf).length > 0

  async function run(act: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    setLockNote(null)
    try {
      await act()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Change failed')
    } finally {
      setBusy(false)
    }
  }
  const passHour = () => run(async () => {
    await apiClient.post('/api/game/pass-time', { campaign_id: campaignId, hours: 1 })
    nightMarketChanged()
    streetEncounterChanged(campaignId!)
    // An hour also ends what Black ICE did to a STAT (#570)
    await Promise.all([fetchInventory(characterId!), useCombatStore.getState().fetchStatus(campaignId!)])
  })

  const putBack = () => run(async () => {
    await apiClient.post(`/api/netrunning/restore-programs/${campaignId!}`, {})
    await Promise.all([fetchInventory(characterId!), useNetrunningStore.getState().fetchState(campaignId!)])
  })
  const unlock = () => run(async () => {
    const { unlocked, dv, roll } = await apiClient.post<{ unlocked: boolean; dv: number; roll: { total: number } }>(`/api/netrunning/unlock-deck/${campaignId!}`, { deck: deck!.row.id })
    setLockNote(`${roll.total} against DV ${dv}: ${unlocked ? 'the lock now answers to you' : 'the lock holds'}`)
    if (unlocked) await fetchInventory(characterId!)
  })

  function actionsOf(row: DeckRow) {
    if (isSaved(row)) return <span className="text-xs text-warning font-mono">In the Backup Drive</span>
    const at = installOf(row)
    const here = at !== null && at.deck === deck?.row.id
    if (at !== null && !here) {
      const other = decks.findIndex((d) => d.row.id === at.deck)
      return <span className="text-xs text-text-muted font-mono">On {labels[other] ?? 'another cyberdeck'}</span>
    }
    if (!deck || locked) return null
    const install = () => void run(() => installProgram(characterId!, row.id, deck.row.id))
    const uninstall = () => void run(() => uninstallProgram(characterId!, row.id))
    if (at?.job) {
      const hours = jobs.findIndex((j) => j.row.id === row.id) + 1
      const removing = at.job.kind === 'uninstall'
      return (
        <div className="flex items-center gap-2">
          <span className="text-xs text-warning font-mono">{removing ? 'Removing' : 'Installing'}: {hours} hour{hours === 1 ? '' : 's'} left</span>
          <Button size="sm" variant="outline" disabled={busy || gmControlled} onClick={removing ? install : uninstall} className="h-7 px-3 text-xs rounded-none">
            {removing ? 'Keep installed' : 'Cancel install'}
          </Button>
        </div>
      )
    }
    const holds = here ? savedIn(rows, row.id).length : 0
    const problem = here ? null : installProblem(row, deck, rows, programOf)
    return (
      <div className="flex flex-wrap items-center gap-2">
        {holds > 0 && <span className="text-xs text-warning font-mono">Uninstalling it erases {holds} saved program{holds === 1 ? '' : 's'}</span>}
        {problem && <span className="text-xs text-text-muted font-mono">{problem}</span>}
        <Button size="sm" variant={here ? 'default' : 'outline'} disabled={busy || gmControlled || problem !== null} onClick={here ? uninstall : install} className="h-7 px-3 text-xs rounded-none">
          {here ? 'Uninstall' : 'Install'}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-4 pt-4">
      {notices}
      {error && <p role="alert" className="text-sm text-danger font-mono">{error}</p>}
      {/* Deck selector: only with several decks */}
      {decks.length > 1 && (
        <ScanPanel>
          <SectionLabel label="SELECT DECK" />
          <div className="flex flex-wrap gap-2 px-3 pb-3">
            {decks.map((d, i) => {
              const on = d.row.id === deck?.row.id
              return (
                <button
                  key={d.row.id}
                  onClick={() => setPicked(d.row.id)}
                  aria-pressed={on}
                  className="px-3 py-1.5 text-xs rounded-none border transition-colors"
                  style={{
                    borderColor: on ? '#00BFFF' : '#334155', color: on ? '#00BFFF' : '#8BBFD4',
                    backgroundColor: on ? 'rgba(0,191,255,0.08)' : 'transparent', fontFamily: "'JetBrains Mono', monospace",
                  }}
                >
                  {labels[i]}
                </button>
              )
            })}
          </div>
        </ScanPanel>
      )}

      {deck ? (
        <ScanPanel>
          <SectionLabel label={labels[decks.indexOf(deck)]} />
          <div className="px-3 pb-3 space-y-2">
            {deck.slots === null
              ? <p role="alert" className="text-xs text-danger font-mono">{DECK_ERRORS.NO_SLOT_DATA}</p>
              : <SlotBar used={slotsUsed(rows, deck.row.id, programOf)} total={deck.slots} />}
            {!deck.usable && <p role="alert" className="text-xs text-danger font-mono">{deckUnusable(deck)}</p>}
            {wearsSuit(rows) && <p className="text-xs text-text-muted font-mono">Your Bodyweight Suit has room for one 1-slot piece of hardware. It takes no slot here.</p>}
            {locked && (
              <div className="flex flex-wrap items-center gap-2">
                <span role="alert" className="text-xs text-danger font-mono">{DECK_ERRORS.DECK_LOCKED}.</span>
                {campaignId && (
                  <Button size="sm" variant="outline" disabled={busy || gmControlled} onClick={() => void unlock()} className="h-7 px-3 text-xs rounded-none">
                    Pick the lock (Electronics/Security Tech)
                  </Button>
                )}
              </div>
            )}
            {lockNote && <p role="status" className="text-xs text-text font-mono">{lockNote}</p>}
          </div>
        </ScanPanel>
      ) : <div className="pt-4 flex justify-center"><EmptyLine text="No cyberdeck on record" /></div>}

      {saved.length > 0 && campaignId && (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-warning/50 px-3 py-2">
          <span className="text-xs text-warning font-mono">The Backup Drive saved: {saved.map((r) => r.item_name).join(', ')}</span>
          <Button size="sm" variant="outline" disabled={busy || gmControlled} onClick={() => void putBack()} className="h-7 px-3 text-xs rounded-none">Put back (Meat Action)</Button>
        </div>
      )}

      {jobs.length > 0 && campaignId && (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-warning/50 px-3 py-2">
          <span className="text-xs text-warning font-mono">Installing or removing one piece takes an hour. It cannot be used until then.</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void passHour()} className="h-7 px-3 text-xs rounded-none">1 hour passes</Button>
        </div>
      )}

      <ScanPanel>
        <SectionLabel label="PROGRAMS AND HARDWARE" />
        <div className="px-3 pb-3 space-y-1">
          {programs.length === 0
            ? <EmptyLine text="No programs in inventory" />
            : programs.map((row) => <ProgramLine key={row.id} row={row} installed={installOf(row)?.deck === deck?.row.id && deck !== undefined}>{actionsOf(row)}</ProgramLine>)}
        </div>
      </ScanPanel>
    </div>
  )
}
