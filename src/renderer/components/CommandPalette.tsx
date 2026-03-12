import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Loader2 } from 'lucide-react'
import { apiClient } from '@/lib/api'
import { useWindowManagerStore } from '@/state/windowManagerStore'
import { useSourcebookStore } from '@/state/sourcebookStore'
import { useCharacterLibraryStore } from '@/state/characterLibraryStore'
import { useCombatStore } from '@/state/combatStore'
import { buildWindowIndex, buildEntityIndex, buildSourcebookIndex, searchInstant } from '@/lib/commandPalette'
import type { PaletteResult } from '@/lib/commandPalette'

// S1 (security): RAG content is plain text from sourcebook PDFs.
// ALWAYS render using plain JSX text nodes — NEVER dangerouslySetInnerHTML.
// See milestone .omc/03_milestones/2026-03-11_issue-157-ralplan-review.md §S1.

interface RagChunk {
  content: string
  score: number
  metadata: { filename: string; document_id: string; chunk_index: number }
}

interface Props {
  open: boolean
  onClose: () => void
}

const INSTANT_GROUPS = ['Windows', 'Characters', 'NPCs', 'Sourcebooks'] as const

export function CommandPalette({ open, onClose }: Props) {
  const { openWindow } = useWindowManagerStore()
  const sourcebooks = useSourcebookStore((s) => s.sourcebooks)
  const libraryCharacters = useCharacterLibraryStore((s) => s.libraryCharacters)
  const combatants = useCombatStore((s) => s.combatants)
  const [query, setQuery] = useState('')
  const [ragResults, setRagResults] = useState<PaletteResult[]>([])
  const [ragLoading, setRagLoading] = useState(false)
  const [expandedLabel, setExpandedLabel] = useState<string | null>(null)

  // Reset state when palette closes — prevents stale results on reopen (A2)
  useEffect(() => {
    if (!open) {
      setQuery('')
      setRagResults([])
      setExpandedLabel(null)
    }
  }, [open])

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

  // Filtered instant results — we own filtering since shouldFilter={false} on Command
  const filtered = useMemo(() => searchInstant(query, allInstant), [query, allInstant])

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
        const data = await apiClient.post<{ chunks: RagChunk[] }>('/api/rag/search', {
          query,
          max_results: 5,
        })
        setRagResults(
          data.chunks
            .map((c) => ({
              type: 'rag' as const,
              group: 'Rules & Lore' as const,
              label: c.content.slice(0, 80).trimEnd() + '…',
              content: c.content,
              source: c.metadata.filename,
              score: c.score,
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

  const handleRagSelect = useCallback((label: string) => {
    setExpandedLabel((prev) => (prev === label ? null : label))
  }, [])

  const hasInstantResults = filtered.length > 0
  const hasRagResults = ragResults.length > 0

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="overflow-hidden p-0 max-w-xl gap-0 bg-surface/50 backdrop-blur-md border-border">
        {/* shouldFilter={false}: we own filtering via searchInstant */}
        <Command shouldFilter={false} className="bg-transparent">
          <CommandInput
            placeholder="Search windows, characters, rules…"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList className="max-h-[420px]">
            {!hasInstantResults && !hasRagResults && !ragLoading && (
              <CommandEmpty>No results found.</CommandEmpty>
            )}

            {INSTANT_GROUPS.map((group) => {
              const items = grouped[group]
              if (!items?.length) return null
              return (
                <CommandGroup key={group} heading={group}>
                  {items.map((result) => (
                    <CommandItem
                      key={`${result.type}-${result.group}-${result.label}`}
                      value={result.label}
                      onSelect={() => handleWindowSelect(result)}
                    >
                      {result.label}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )
            })}

            {/* Rules & Lore: async RAG results with inline expansion */}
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
                  const isExpanded = expandedLabel === result.label
                  return (
                    <CommandItem
                      key={`rag-${result.label}`}
                      value={result.label}
                      onSelect={() => handleRagSelect(result.label)}
                      className="flex-col items-start border-t border-border/40 first:border-t-0"
                    >
                      <span className="text-sm">{result.label}</span>
                      {isExpanded && (
                        <div className="mt-2 w-full space-y-1">
                          {/* S1: plain text rendering — no dangerouslySetInnerHTML */}
                          <p className="text-xs text-muted-foreground whitespace-pre-wrap leading-relaxed">
                            {result.content}
                          </p>
                          <p className="text-xs text-muted-foreground/60 italic">
                            {result.source}
                          </p>
                        </div>
                      )}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
