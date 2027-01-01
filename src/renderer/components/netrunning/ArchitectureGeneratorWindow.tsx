import { useState, useEffect, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useNetrunningStore } from '@/state/netrunningStore'
import { useCampaignStore } from '@/state/campaignStore'
import { useCampaignCharacter } from '@/lib/campaignCharacter'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { getProgramByName, getNetArchitecture, getNetrunnerPrograms, getBlackICE, getCyberware } from '@shared/data/GameDataLoader'
import { useCatalogStore } from '@/state/catalogStore'
import { useInventoryRows, useInventoryVersion } from '@/lib/useInventoryRows'
import { jackInDecks, programOfRow, toDeckRows } from '@/components/character/tabs/deckView'
import { architectureFollowUp } from '@/state/netrunErrors'
import { useInventoryStore } from '@/state/inventoryStore'
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis'
import { useGmControlled } from '@/components/character/GmControl'
import { ArchitectureShop } from './ArchitectureShop'
import { CatalogNotice } from '@/components/catalog/CatalogNotice'
import { catalogAvailability } from '@/components/catalog/catalogAvailability'
import { useFrames } from '@/lib/frames'
import { catalogIceStatsComplete } from '@shared/data/iceStats'

import { DEFAULT_NET_RATING, ICE_TYPES, NET_RATINGS, type NetRating } from '@shared/types/netrun'
import { cachedCyberwareLookup } from '@shared/data/cyberwareInstall'
import { DECK_ERRORS, loadedRows, ownedDecks } from '@shared/netrunning/deck'
import { readNetTables } from '@shared/netrunning/architecture'
import { accessRangeM, foreignLocks } from '@shared/netrunning/hardware'
import { wheelPlugs } from '@shared/combat/driving'
import { useCombatStore } from '@/state/combatStore'
import { BLIND_IN_MEATSPACE, NETRUN_ERRORS, interfaceRank, netActionsForRank, netrunningKit } from '@shared/netrunning/rules'

/** ICE types the backend can run (shared ICE_TYPES); a row of another type never counts as usable. */
const VALID_ICE_TYPES: readonly string[] = ICE_TYPES

export function ArchitectureGeneratorWindow() {
  const {
    jackIn, generateArchitecture, fetchArchitectures, deleteArchitecture,
    architectureList, generatedFloors,
    pendingArchitectureName, setPendingArchitectureName,
    loading, error, dataMissing, clearError,
  } = useNetrunningStore()
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id ?? '')
  const own = useCampaignCharacter(campaignId)
  const character = own?.character ?? null
  const gear = character?.gear
  const catalogStatus = useCatalogStore((s) => s.status)
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion)
  // #658: the decks owned now, not the ones bought at creation (gear only when the character has no inventory).
  const characterId = own?.characterId ?? null
  const campaignCharacterId = own?.campaignCharacterId ?? null // the server sells to this one only (#585)
  const { rows, status: rowsStatus } = useInventoryRows(characterId, useInventoryVersion())
  const cyberdecks = useMemo(
    () => jackInDecks(rowsStatus === 'idle' ? undefined : rows, gear, getProgramByName, cachedCyberwareLookup(getCyberware())),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
    [gear, rows, rowsStatus, catalogVersion],
  )
  // The same rules the server applies at jack-in; without loaded rows the server decides about the kit.
  const sheet = interfaceRank(character)
  const [frame] = useFrames(characterId, rows) // #610
  const wheel = useCombatStore((s) => wheelPlugs(s.encounter?.combatants.find((c) => c.kind === 'player')?.driving)) // #589
  const kit = useMemo(
    () => (rowsStatus === 'ready' ? netrunningKit(rows, cachedCyberwareLookup(getCyberware()), wheel + (frame?.working ? frame.plugs : 0)) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
    [rows, rowsStatus, catalogVersion, frame, wheel],
  )
  // Usable Black ICE only: a runnable type with all five stats (matches the backend checks)
  const { programRows, usableIce, netRows, ratings } = useMemo(
    () => ({
      programRows: getNetrunnerPrograms(),
      usableIce: getBlackICE().filter(r => VALID_ICE_TYPES.includes(r.name.toLowerCase()) && catalogIceStatsComplete(r.stats)),
      netRows: getNetArchitecture(),
      ratings: getNetArchitecture().filter(r => r.kind === 'difficulty'),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog reads
    [catalogVersion],
  )

  // Generate form state
  const [generateName, setGenerateName] = useState('')
  const [difficulty, setDifficulty] = useState<NetRating>(DEFAULT_NET_RATING)
  const advice = ratings.find((r) => r.rating === difficulty)
  const [context, setContext] = useState('')

  // Dive state
  const [selectedArchitecture, setSelectedArchitecture] = useState('')
  const [shopOpen, setShopOpen] = useState(false)
  // One that was paid for takes a second click
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [pickedDeck, setPickedDeck] = useState<string>('')
  // A pick that is no longer owned is dropped; without decks no name is sent and the server decides.
  const selectedDeck = (cyberdecks.find((d) => d.id === pickedDeck) ?? cyberdecks[0])?.id
  // #571: what the hardware on that deck does before a run
  const { range, locked } = useMemo(() => {
    const own = toDeckRows(rows)
    const programOf = programOfRow(getProgramByName)
    const deck = ownedDecks(own, programOf, cachedCyberwareLookup(getCyberware())).find((d) => d.row.id === selectedDeck)
    if (!deck || !characterId) return { range: null, locked: false }
    return {
      range: accessRangeM(loadedRows(own, deck, programOf).map((r) => ({ name: r.item_name })), getProgramByName),
      locked: foreignLocks(own, deck.row.id, characterId, programOf).length > 0,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog reads
  }, [rows, selectedDeck, characterId, catalogVersion])
  const gmControlled = useGmControlled(campaignId)
  const blocked = gmControlled ? CONTROL_ERRORS.GM : 'error' in sheet ? sheet.error
    : kit?.error ?? (kit !== null && cyberdecks.length === 0 ? NETRUN_ERRORS.NO_DECK : locked ? DECK_ERRORS.DECK_LOCKED : null)

  useEffect(() => {
    // Another campaign has its own Architectures
    setSelectedArchitecture('')
    setConfirmDelete(null)
    if (campaignId) void fetchArchitectures(campaignId)
  }, [campaignId, fetchArchitectures])

  // Auto-select architecture when GM generates one via GENERATE_ARCHITECTURE fence
  useEffect(() => {
    if (pendingArchitectureName) {
      console.log('[NET:GENERATE] window: auto-selecting architecture:', pendingArchitectureName, '| available:', architectureList);
      setSelectedArchitecture(pendingArchitectureName)
      setPendingArchitectureName(null)
    }
  }, [pendingArchitectureName, setPendingArchitectureName, architectureList])

  // Architecture names must be alphanumeric + hyphens/underscores (backend rule)
  const sanitizeName = (name: string) => name.trim().replace(/ /g, '_')

  const handleGenerate = async () => {
    if (!campaignId || !generateName.trim()) return
    clearError()
    const sanitized = sanitizeName(generateName)
    const outcome = await generateArchitecture(campaignId, sanitized, difficulty, context.trim() || undefined)
    // Auto-select the newly generated architecture only when generation succeeded
    if (architectureFollowUp(outcome) !== 'select') return
    setSelectedArchitecture(sanitized)
  }

  const handleStartDive = async () => {
    if (!campaignId || !selectedArchitecture) return
    clearError()
    await jackIn(campaignId, selectedArchitecture, selectedDeck)
    // Only open the window if jack-in succeeded (state.active will be true)
    if (useNetrunningStore.getState().state?.active) {
      useWindowManagerStore.getState().openWindow('netrunningWindow')
    }
  }

  return (
    <div className="flex flex-col h-full bg-[#070F1C] font-['JetBrains_Mono',monospace] text-xs">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#1E3D5C]">
        <span className="font-['Rajdhani',sans-serif] text-[12px] font-semibold tracking-[0.15em] text-[#00BFFF] uppercase">
          Architecture Generator
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        <CatalogNotice availability={catalogAvailability(catalogStatus, catalogVersion, programRows)} label="programs" />
        <CatalogNotice
          availability={catalogAvailability(catalogStatus, catalogVersion, usableIce)}
          label="Black ICE"
          detail="Architectures cannot be generated or run until Black ICE is in the catalog."
        />
        <CatalogNotice
          availability={catalogAvailability(catalogStatus, catalogVersion, readNetTables(netRows, difficulty) ? netRows : [])}
          label="NET Architecture tables"
          detail="Architectures cannot be generated until these tables are in the catalog. If the Core Rulebook is already imported, re-extract it."
        />

        {/* Saved Architectures */}
        {architectureList.length > 0 && (
          <div>
            <div className="text-[11px] text-[#4A7A9A] tracking-[0.15em] uppercase mb-2 font-['Rajdhani',sans-serif] font-semibold">
              Saved Architectures
            </div>
            <div className="flex flex-col gap-1">
              {architectureList.map((arch) => {
                const isSelected = selectedArchitecture === arch.name
                const outcomeDot = arch.last_outcome === 'safe' ? '#00FF94'
                  : arch.last_outcome === 'unsafe' ? '#FF2040'
                  : arch.last_outcome === 'abandoned' ? '#FF8C00'
                  : null
                return (
                  <div key={arch.name} className="flex items-center gap-1">
                    <button
                      onClick={() => setSelectedArchitecture(arch.name)}
                      title={`Select ${arch.name}`}
                      className="flex-1 text-left px-2 py-1.5 rounded-sm text-xs transition-colors"
                      style={{
                        backgroundColor: isSelected ? 'rgba(0,191,255,0.1)' : 'transparent',
                        border: `1px solid ${isSelected ? '#00BFFF' : '#152233'}`,
                        color: isSelected ? '#00BFFF' : '#8BBFD4',
                      }}
                    >
                      <span className="flex items-center gap-1.5">
                        {outcomeDot && (
                          <span style={{ width: 6, height: 6, borderRadius: '50%', backgroundColor: outcomeDot, flexShrink: 0, display: 'inline-block' }} />
                        )}
                        <span className="truncate">{arch.display ?? arch.name}</span>
                        {arch.owned && <span className="shrink-0 text-[10px] text-[#00FF94]">yours{arch.portable ? ', portable' : ''}</span>}
                        <span className="ml-auto shrink-0 text-[10px] uppercase tracking-[0.1em] text-[#4A7A9A]">{arch.difficulty ?? DEFAULT_NET_RATING}</span>
                        {arch.dive_count > 0 && (
                          <span className="shrink-0 text-[10px] px-1 rounded-sm" style={{ backgroundColor: 'rgba(0,191,255,0.08)', color: '#4A7A9A' }}>
                            {arch.dive_count}
                          </span>
                        )}
                      </span>
                    </button>
                    <button
                      onClick={() => {
                        if (arch.owned && confirmDelete !== arch.name) { setConfirmDelete(arch.name); return }
                        setConfirmDelete(null)
                        if (selectedArchitecture === arch.name) setSelectedArchitecture('')
                        void deleteArchitecture(campaignId, arch.name)
                      }}
                      title={arch.owned ? 'Delete architecture. You paid for it, and nothing is paid back' : 'Delete architecture'}
                      className="px-1.5 py-1.5 rounded-sm text-xs transition-colors"
                      style={{ color: '#4A7A9A', border: '1px solid #152233', backgroundColor: 'transparent' }}
                      onMouseEnter={(e) => { e.currentTarget.style.color = '#FF2040'; e.currentTarget.style.borderColor = '#FF2040'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.color = '#4A7A9A'; e.currentTarget.style.borderColor = '#152233'; }}
                    >
                      {confirmDelete === arch.name ? 'Delete yours?' : '✕'}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {architectureList.length > 0 && (
          <div className="border-t border-[#152233]" />
        )}

        {/* Generate New Architecture */}
        <div>
          <div className="text-[11px] text-[#4A7A9A] tracking-[0.15em] uppercase mb-2 font-['Rajdhani',sans-serif] font-semibold">
            Generate New
          </div>

          <div className="mb-2">
            <label className="block text-[11px] text-[#4A7A9A] mb-1">Name</label>
            <input
              type="text"
              value={generateName}
              onChange={(e) => setGenerateName(e.target.value)}
              placeholder="e.g. Arasaka_Subnet_Alpha"
              className="w-full bg-[#030810] border border-[#152233] rounded-sm px-2 py-1.5 text-[#D4EEF8] placeholder:text-[#2A4A5C] focus:border-[#1E3D5C] focus:outline-none transition-colors"
            />
          </div>

          <div className="mb-2">
            <label className="block text-[11px] text-[#4A7A9A] mb-1">Difficulty</label>
            <div className="flex gap-1">
              {NET_RATINGS.map((d) => (
                <button
                  key={d}
                  onClick={() => setDifficulty(d)}
                  className="flex-1 py-1.5 text-[11px] font-semibold tracking-[0.1em] uppercase rounded-sm transition-colors font-['Rajdhani',sans-serif]"
                  style={{
                    color: difficulty === d ? '#030810' : '#8BBFD4',
                    backgroundColor: difficulty === d ? '#00BFFF' : 'transparent',
                    border: `1px solid ${difficulty === d ? '#00BFFF' : '#152233'}`,
                  }}
                >
                  {d}
                </button>
              ))}
            </div>
            {/* Core PDF p.211, from the imported rulebook */}
            {advice && (
              <p data-testid="rating-advice" className="mt-1 text-[11px] text-[#4A7A9A]">
                Suggested Interface rank {advice.rank}{advice.risky_rank === undefined ? '' : `. At rank ${advice.risky_rank} or lower it can kill you`}
              </p>
            )}
          </div>

          <div className="mb-3">
            <label className="block text-[11px] text-[#4A7A9A] mb-1">Context (optional)</label>
            <textarea
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder="Describe the narrative context..."
              rows={2}
              className="w-full bg-[#030810] border border-[#152233] rounded-sm px-2 py-1.5 text-[#D4EEF8] placeholder:text-[#2A4A5C] focus:border-[#1E3D5C] focus:outline-none transition-colors resize-none"
            />
          </div>

          <button
            onClick={() => void handleGenerate()}
            disabled={loading || !generateName.trim() || !campaignId}
            className="w-full py-1.5 text-xs font-semibold tracking-[0.15em] uppercase rounded-sm transition-colors font-['Rajdhani',sans-serif] disabled:opacity-30 disabled:cursor-not-allowed"
            style={{ color: '#00BFFF', backgroundColor: 'transparent', border: '1px solid #00BFFF' }}
          >
            Generate
          </button>
        </div>

        {/* #585: one of the character's own */}
        <div>
          <button
            type="button" aria-expanded={shopOpen} onClick={() => setShopOpen((o) => !o)}
            className="w-full text-left text-[11px] text-[#4A7A9A] tracking-[0.15em] uppercase mb-2 font-['Rajdhani',sans-serif] font-semibold"
          >
            {shopOpen ? '▾' : '▸'} Buy your own
          </button>
          {shopOpen && (
            <ArchitectureShop
              key={campaignId} campaignId={campaignId} characterId={campaignCharacterId}
              onBought={(name) => {
                setSelectedArchitecture(name)
                if (campaignCharacterId) void useInventoryStore.getState().refreshBalance(campaignCharacterId)
              }}
            />
          )}
        </div>

        {/* Floor Preview */}
        <AnimatePresence>
          {generatedFloors && generatedFloors.length > 0 && (
            <motion.div
              key="floor-preview"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              style={{ overflow: 'hidden' }}
            >
              <div className="text-[11px] text-[#4A7A9A] tracking-[0.15em] uppercase mb-1 font-['Rajdhani',sans-serif] font-semibold">
                Floor Preview
              </div>
              <div className="border border-[#152233] rounded-sm overflow-hidden">
                {generatedFloors.map((floor, i) => (
                  <div
                    key={i}
                    className="px-2 py-1 border-b border-[#0D1E2E] last:border-b-0 flex items-center justify-between"
                  >
                    <span className="text-[#8BBFD4]">
                      [{String(floor.level).padStart(2, '0')}] {String(floor.floor_type ?? 'empty').toUpperCase()}
                    </span>
                    {floor.ice && floor.ice.length > 0 && (
                      <span className="text-[#FF6B00] text-[11px]">{floor.ice.length} ICE</span>
                    )}
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Error: a refusal for missing rulebook data shows the renderer's own fixed text, never the server string */}
        {error && dataMissing && (
          <div role="status" className="border border-l-2 border-warning/50 border-l-warning bg-surface-raised px-3 py-2 font-mono text-xs text-warning">
            {dataMissing}
          </div>
        )}
        {error && !dataMissing && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="text-[11px] text-[#FF2040] bg-[#FF2040]/10 border border-[#FF2040]/30 rounded-sm p-2"
          >
            {error}
          </motion.div>
        )}
      </div>

      {/* Footer */}
      <div className="p-4 border-t border-[#152233] flex flex-col gap-2">
        {cyberdecks.length > 1 && (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] text-[#4A7A9A] tracking-[0.15em] uppercase font-['Rajdhani',sans-serif] font-semibold">
              Cyberdeck
            </span>
            <div className="flex flex-wrap gap-1">
              {cyberdecks.map((deck) => (
                <button
                  key={deck.id}
                  onClick={() => setPickedDeck(deck.id)}
                  className="px-2 py-1 text-[11px] rounded-sm border transition-colors font-['Rajdhani',sans-serif]"
                  style={{
                    borderColor: selectedDeck === deck.id ? '#00BFFF' : '#152233',
                    color: selectedDeck === deck.id ? '#00BFFF' : '#4A7A9A',
                    backgroundColor: selectedDeck === deck.id ? 'rgba(0,191,255,0.08)' : 'transparent',
                  }}
                >
                  {deck.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-[#4A7A9A] tracking-[0.15em] uppercase font-['Rajdhani',sans-serif] font-semibold">
            Interface Rank
          </span>
          <span data-testid="interface-rank" className="text-[#D4EEF8]">
            {'rank' in sheet ? `${sheet.rank} (${netActionsForRank(sheet.rank)} NET Actions)` : '—'}
          </span>
        </div>
        {range !== null && (
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-[#4A7A9A] tracking-[0.15em] uppercase font-['Rajdhani',sans-serif] font-semibold">
              Access Point Range
            </span>
            <span data-testid="access-range" className="text-[#D4EEF8]">{range} m</span>
          </div>
        )}
        {blocked && <p role="note" className="text-[11px] text-[#FF6B00]">{blocked}</p>}
        {!blocked && kit?.seesMeatspace === false && (
          <p role="note" className="text-[11px] text-[#FF6B00]">{BLIND_IN_MEATSPACE}</p>
        )}

        {selectedArchitecture && (
          <div className="text-[11px] text-[#00FF94] truncate">
            ▶ {selectedArchitecture}
          </div>
        )}

        <button
          onClick={() => void handleStartDive()}
          disabled={loading || blocked !== null || !selectedArchitecture || !campaignId || rowsStatus === 'loading'}
          className="w-full py-2 text-xs font-semibold tracking-[0.15em] uppercase rounded-sm transition-colors font-['Rajdhani',sans-serif] disabled:opacity-30 disabled:cursor-not-allowed"
          style={{
            color: '#030810',
            backgroundColor: '#00BFFF',
            border: '1px solid #00BFFF',
          }}
        >
          {loading ? 'Jacking In...' : 'Start Dive'}
        </button>
      </div>
    </div>
  )
}
