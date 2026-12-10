import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Loader2, LayoutGrid, User, Users, BookOpen, Zap, BookMarked } from 'lucide-react'
import { apiClient } from '@/lib/api'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { useSourcebookStore } from '@/state/sourcebookStore'
import { useCharacterLibraryStore } from '@/state/characterLibraryStore'
import { useCombatStore } from '@/state/combatStore'
import { useSessionStore } from '@/state/sessionStore'
import { useCampaignStore } from '@/state/campaignStore'
import {
  buildWindowIndex, buildEntityIndex, buildSourcebookIndex,
  buildActionIndex, buildAdminWindowIndex, searchInstant, DICE_RE,
} from '@/lib/commandPalette'
import type { PaletteResult } from '@/lib/commandPalette'
import { rollDice } from '@shared/dice/index'

// S1 (security): RAG content is plain text from sourcebook PDFs.
// ALWAYS render using plain JSX text nodes — NEVER dangerouslySetInnerHTML.
// See milestone .omc/03_milestones/2026-03-11_issue-157-ralplan-review.md §S1.

interface RagChunk {
  content: string
  score: number
  metadata: {
    filename: string
    document_id: string
    chunk_index: number
    page_start?: number
    page_end?: number
  }
}

interface Props {
  open: boolean
  onClose: () => void
}

// INSTANT_GROUPS drives the generic render loop — does NOT include 'Actions' or 'Admin'
// because those groups need type-specific onSelect handlers (handleActionSelect vs
// handleWindowSelect). They are rendered by dedicated blocks below the generic loop.
// B1: Adding Actions/Admin here would cause double-render via handleWindowSelect misfiring.
const INSTANT_GROUPS = ['Windows', 'Characters', 'NPCs', 'Sourcebooks'] as const

const GROUP_ICONS: Record<string, React.ElementType> = {
  Windows: LayoutGrid,
  Characters: User,
  NPCs: Users,
  Sourcebooks: BookOpen,
  'Rules & Lore': BookMarked,
  Actions: Zap,
  Combat: Zap,
  Admin: LayoutGrid,
}

// Keyed by result.type discriminant (not group name)
const TYPE_BADGE: Record<string, string> = {
  window: 'Window',
  rag: 'Rule',
  action: 'Action',
}

// B5: Call-site dice bounds — tighter than rollDice's internal caps.
// Prevents DoS from large counts at the palette level.
const MAX_DICE_COUNT = 100
const MAX_DICE_SIDES = 1000

function extractLabel(content: string): string {
  const match = content.match(/^([^.!?\n]{10,120})[.!?\n]/)
  return match ? match[1].trim() : content.slice(0, 100).trimEnd() + '…'
}

export function CommandPalette({ open, onClose }: Props) {
  const { openWindow } = useWindowManagerStore()
  const sourcebooks = useSourcebookStore((s) => s.sourcebooks)
  const libraryCharacters = useCharacterLibraryStore((s) => s.libraryCharacters)
  const combatants = useCombatStore((s) => s.combatants)
  const nextTurn = useCombatStore((s) => s.nextTurn)
  // #469: a scalar selector (Zustand v5); Next Turn needs a rolled Initiative
  const round = useCombatStore((s) => s.encounter?.round ?? null)
  const currentSession = useSessionStore((s) => s.currentSession)
  const startSession = useSessionStore((s) => s.startSession)
  const endSession = useSessionStore((s) => s.endSession)
  const activeCampaignId = useCampaignStore((s) => s.activeCampaign?.id)

  const [query, setQuery] = useState('')
  const [ragResults, setRagResults] = useState<PaletteResult[]>([])
  const [ragLoading, setRagLoading] = useState(false)
  const [hoveredRagLabel, setHoveredRagLabel] = useState<string | null>(null)
  const [diceRollResult, setDiceRollResult] = useState<string | null>(null)

  // Reset state when palette closes — prevents stale results on reopen (A2)
  useEffect(() => {
    if (!open) {
      setQuery('')
      setRagResults([])
      setHoveredRagLabel(null)
      setDiceRollResult(null)
    }
  }, [open])

  // Reset dice result when query changes (new expression = fresh roll)
  useEffect(() => { setDiceRollResult(null) }, [query])

  const combatActive = round !== null

  // Built inside component: COMPONENT_DEFAULTS populated after DesktopShell mount.
  // windowIndex is stable for the lifetime of the mount — COMPONENT_DEFAULTS doesn't change.
  const windowIndex = useMemo(() => buildWindowIndex(), []) // eslint-disable-line react-hooks/exhaustive-deps
  // entityIndex is reactive: rebuilds when characters or combatants change so that
  // characters added after app boot (async fetchLibraryCharacters) appear correctly.
  const entityIndex = useMemo(() => buildEntityIndex(), [libraryCharacters, combatants])
  // Sourcebooks are reactive — derived from the live store subscription so
  // they appear as soon as fetchSourcebooks() resolves after app boot.
  const sourcebookIndex = useMemo(() => buildSourcebookIndex(sourcebooks), [sourcebooks])
  const allInstant = useMemo(
    () => [...windowIndex, ...entityIndex, ...sourcebookIndex],
    [windowIndex, entityIndex, sourcebookIndex]
  )

  const actionIndex = useMemo(() => buildActionIndex(
    combatActive,
    !!currentSession,
    openWindow,
    () => { if (activeCampaignId) void startSession(activeCampaignId) },
    () => { if (currentSession) void endSession(currentSession.id) },
    () => { if (activeCampaignId) void nextTurn(activeCampaignId) },
  ), [combatActive, currentSession, openWindow, startSession, endSession, nextTurn, activeCampaignId])

  const adminIndex = useMemo(() => buildAdminWindowIndex(), [])

  // Contextual suggestions shown for empty query — derived from store state
  const contextualSuggestions = useMemo((): PaletteResult[] => {
    if (combatActive) {
      return actionIndex.filter((a) => a.type === 'action' && a.group === 'Combat')
    }
    if (currentSession) {
      return actionIndex.filter((a) => a.type === 'action')
    }
    // Default: most-used windows
    return windowIndex.filter((r) => r.type === 'window' && ['chat', 'dashboard', 'combat'].includes(r.componentKey as string))
  }, [combatActive, currentSession, actionIndex, windowIndex])

  // Filtered results — scored via command-score + typo recovery
  const filtered = useMemo(() => {
    if (!query.trim()) return contextualSuggestions
    const base = searchInstant(query, [...allInstant, ...actionIndex, ...adminIndex])
    // Dice expression: inject a synthetic roll action at the top
    const diceMatch = query.trim().match(DICE_RE)
    if (diceMatch) {
      const count = Math.min(parseInt(diceMatch[1], 10), MAX_DICE_COUNT)
      const sides = Math.min(parseInt(diceMatch[2], 10), MAX_DICE_SIDES)
      // B5: clamp modifier to prevent confusing overflow results
      const modifier = diceMatch[3] ? Math.max(-10000, Math.min(10000, parseInt(diceMatch[3], 10))) : 0
      if (count >= 1 && sides >= 1) {
        const rollLabel = `Roll ${count}d${sides}${modifier !== 0 ? (modifier > 0 ? `+${modifier}` : `${modifier}`) : ''}`
        const diceAction: PaletteResult = {
          type: 'action',
          group: 'Actions',
          enabled: true,
          label: rollLabel,
          run: () => {
            const result = rollDice(count, sides)
            const total = result.total + modifier
            const rollsStr = result.rolls.length > 1 ? ` [${result.rolls.join(', ')}]` : ''
            const modStr = modifier !== 0 ? (modifier > 0 ? ` +${modifier}` : ` ${modifier}`) : ''
            setDiceRollResult(`${rollLabel}${rollsStr}${modStr} = ${total}`)
          },
        }
        return [diceAction, ...base]
      }
    }
    return base
  }, [query, allInstant, actionIndex, adminIndex, contextualSuggestions])

  const grouped = useMemo(() => {
    const map: Record<string, PaletteResult[]> = {}
    for (const r of filtered) {
      if (!map[r.group]) map[r.group] = []
      map[r.group].push(r)
    }
    return map
  }, [filtered])

  // RAG debounce — fires 300ms after query stabilises (A4: AbortController prevents stale responses)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    if (query.length < 2) {
      setRagResults([])
      setRagLoading(false)
      return
    }
    const timer = setTimeout(async () => {
      abortRef.current?.abort()
      abortRef.current = new AbortController()
      setRagLoading(true)
      try {
        const data = await apiClient.post<{ chunks: RagChunk[] }>(
          '/api/rag/search',
          { query, max_results: 5 },
          abortRef.current.signal
        )
        setRagResults(
          data.chunks.map((c) => ({
            type: 'rag' as const,
            group: 'Rules & Lore' as const,
            label: extractLabel(c.content),
            content: c.content,
            source: c.metadata.filename,
            score: c.score,
            pageStart: c.metadata.page_start,
            pageEnd: c.metadata.page_end,
          }))
        )
      } catch {
        // Silently ignore — RAG is best-effort; instant results still work
        setRagResults([])
      } finally {
        setRagLoading(false)
      }
    }, 300)
    return () => {
      clearTimeout(timer)
      abortRef.current?.abort()
    }
  }, [query])

  const handleWindowSelect = useCallback(
    (result: PaletteResult) => {
      if (result.type === 'window') {
        openWindow(result.componentKey, result.props)
      }
      onClose()
    },
    [openWindow, onClose]
  )

  const handleActionSelect = useCallback((result: PaletteResult) => {
    if (result.type !== 'action' || !result.enabled) return
    result.run()
    // Dice rolls stay open so the user can see the result; other actions close
    if (!DICE_RE.test(query.trim())) {
      onClose()
    }
  }, [onClose, query])

  const hasInstantResults = filtered.length > 0
  const hasRagResults = ragResults.length > 0
  // Derive hovered RAG chunk from label match
  const hoveredRag = hoveredRagLabel
    ? ragResults.find((r) => r.type === 'rag' && r.label === hoveredRagLabel) ?? null
    : null

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className={`overflow-hidden p-0 gap-0 bg-surface/50 backdrop-blur-md border-border transition-all !max-w-none min-w-80 ${hasRagResults ? 'w-2/3' : 'w-1/3'}`}>
        {/* shouldFilter={false}: we own filtering via searchInstant */}
        <Command shouldFilter={false} className={`bg-transparent ${hasRagResults ? 'flex flex-row' : ''}`}>
          {/* Left column: search input + results list */}
          <div className={hasRagResults ? 'flex flex-col w-72 border-r border-border/40' : 'w-full'}>
            <CommandInput
              placeholder="Search windows, characters, rules…"
              value={query}
              onValueChange={setQuery}
              maxLength={50}
            />
            {diceRollResult && (
              <div className="px-4 py-2 border-b border-border/40 bg-amber/5 text-sm font-mono text-amber">
                🎲 {diceRollResult}
              </div>
            )}
            <CommandList className="max-h-[420px]">
              {!hasInstantResults && !hasRagResults && !ragLoading && (
                <CommandEmpty>
                  <p className="text-sm text-muted-foreground">No results — try a different query</p>
                  <p className="text-xs text-muted-foreground/50 mt-1">Tip: type a dice expression like <kbd>2d6</kbd> to roll</p>
                </CommandEmpty>
              )}

              {/* Generic instant groups: Windows, Characters, NPCs, Sourcebooks */}
              {INSTANT_GROUPS.map((group) => {
                const items = grouped[group]
                if (!items?.length) return null
                const Icon = GROUP_ICONS[group]
                return (
                  <CommandGroup key={group} heading={group}>
                    {items.map((result) => (
                      <CommandItem
                        key={`${result.type}-${result.group}-${result.label}`}
                        value={result.label}
                        onSelect={() => handleWindowSelect(result)}
                        className="flex items-center gap-2"
                      >
                        {Icon && <Icon className="w-3.5 h-3.5 text-muted-foreground shrink-0" />}
                        <span className="flex-1 text-sm">{result.label}</span>
                        <span className="text-[10px] text-muted-foreground/50 border border-border/40 px-1 rounded shrink-0">
                          {TYPE_BADGE[result.type] ?? result.group}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )
              })}

              {/* Action results — dice rolls, session/combat control */}
              {filtered.filter((r) => r.type === 'action' && r.group !== 'Admin').length > 0 && (
                <CommandGroup heading="Actions">
                  {filtered.filter((r) => r.type === 'action' && r.group !== 'Admin').map((result) => {
                    if (result.type !== 'action') return null
                    const Icon = GROUP_ICONS[result.group] ?? Zap
                    return (
                      <CommandItem
                        key={`action-${result.label}`}
                        value={result.label}
                        disabled={!result.enabled}
                        onSelect={() => handleActionSelect(result)}
                        className={`flex items-center gap-2 ${result.enabled ? '' : 'opacity-40 cursor-not-allowed'}`}
                        title={result.enabled ? undefined : result.disabledReason}
                      >
                        <Icon className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                        <span className="flex-1 text-sm">{result.label}</span>
                        <span className="text-[10px] text-muted-foreground/50 border border-border/40 px-1 rounded shrink-0">
                          {TYPE_BADGE[result.type]}
                        </span>
                        {result.shortcut && <CommandShortcut>{result.shortcut}</CommandShortcut>}
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )}

              {/* Admin results — sourcebookCache, sourcebookAudit */}
              {filtered.filter((r) => r.group === 'Admin').length > 0 && (
                <CommandGroup heading="Admin">
                  {filtered.filter((r) => r.group === 'Admin').map((result) => (
                    <CommandItem
                      key={`admin-${result.label}`}
                      value={result.label}
                      onSelect={() => result.type === 'window' ? handleWindowSelect(result) : handleActionSelect(result)}
                      className="flex items-center gap-2"
                    >
                      <LayoutGrid className="w-3.5 h-3.5 text-muted-foreground/50 shrink-0" />
                      <span className="flex-1 text-sm text-muted-foreground">{result.label}</span>
                      <span className="text-[10px] text-muted-foreground/40 border border-border/30 px-1 rounded shrink-0">
                        Admin
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}

              {/* Rules & Lore: async RAG results with hover preview */}
              {(ragLoading || hasRagResults) && hasInstantResults && (
                <CommandSeparator />
              )}
              {(ragLoading || hasRagResults) && (
                <CommandGroup
                  heading={
                    ragLoading ? (
                      <span className="flex items-center gap-1.5">
                        <Loader2 className="size-3 animate-spin" />
                        Rules &amp; Lore
                      </span>
                    ) : (
                      'Rules & Lore'
                    )
                  }
                >
                  {ragResults.map((result) => {
                    if (result.type !== 'rag') return null
                    return (
                      <CommandItem
                        key={`rag-${result.label}`}
                        value={result.label}
                        onMouseEnter={() => setHoveredRagLabel(result.label)}
                        onSelect={() => setHoveredRagLabel(result.label)}
                        className="flex items-center gap-2 border-t border-border/40 first:border-t-0"
                      >
                        <BookMarked className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                        <span className="flex-1 text-sm">{result.label}</span>
                        <span className="text-[10px] text-muted-foreground/50 border border-border/40 px-1 rounded shrink-0">
                          {TYPE_BADGE.rag}
                        </span>
                        {result.pageStart != null && (
                          <span className="text-xs text-muted-foreground/60 shrink-0">
                            p.{result.pageStart}{result.pageEnd != null && result.pageEnd !== result.pageStart ? `–${result.pageEnd}` : ''}
                          </span>
                        )}
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )}
            </CommandList>
          </div>

          {/* Right column: RAG preview pane — desktop only, shown when RAG results present */}
          {hasRagResults && (
            <div
              className="hidden md:flex flex-1 flex-col p-4 overflow-y-auto min-w-0"
              role="region"
              aria-label="Rule preview"
              aria-live="polite"
              aria-atomic="false"
            >
              {hoveredRag && hoveredRag.type === 'rag' ? (
                <>
                  {/* S1: plain text rendering — no dangerouslySetInnerHTML */}
                  <p className="text-xs text-muted-foreground whitespace-pre-wrap leading-relaxed">
                    {hoveredRag.content}
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground/50 italic">{hoveredRag.source}</p>
                </>
              ) : (
                <p className="text-sm text-muted-foreground/50 italic">Hover a result to preview</p>
              )}
            </div>
          )}
        </Command>
      </DialogContent>
    </Dialog>
  )
}
