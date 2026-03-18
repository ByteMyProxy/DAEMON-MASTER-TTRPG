import type { ComponentKey } from '@/components/layout/componentRegistry'
import { COMPONENT_DEFAULTS } from '@/state/windowManagerStore'
import { getEntityCandidates } from './entityTokenizer'

// Navigable window keys — excludes modal dialogs (createCampaign, assignCharacter, adjustEB)
// NOTE: buildWindowIndex() must only be called inside mounted React components (via useMemo).
// COMPONENT_DEFAULTS is populated lazily by registerComponents() in DesktopShell mount.
// Calling this at module-load time will return empty labels.
const WINDOW_KEYS: ComponentKey[] = [
  'chat',
  'combat',
  'character',
  'netrunning',
  'agent',
  'dashboard',
  'settings',
  'sourcebooks',
  'sourcebookCatalog',
  'missions',
  'world',
  'reputation',
  'keyboardShortcuts',
  'npc',
]

export type PaletteResult =
  | { type: 'window'; label: string; group: string; componentKey: ComponentKey; props?: Record<string, string> }
  | { type: 'rag'; label: string; group: 'Rules & Lore'; content: string; source: string; score: number }

export function buildWindowIndex(): PaletteResult[] {
  return WINDOW_KEYS.map((key) => ({
    type: 'window' as const,
    group: 'Windows',
    label: COMPONENT_DEFAULTS[key]?.title ?? key,
    componentKey: key,
  }))
}

export function buildEntityIndex(): PaletteResult[] {
  const entities = getEntityCandidates()

  return entities.map((e) => ({
    type: 'window' as const,
    group: e.componentKey === 'character' ? 'Characters' : 'NPCs',
    label: e.name,
    componentKey: e.componentKey as ComponentKey,
    props: e.props,
  }))
}

// Separate helper: builds sourcebook results from a snapshot of the store.
// Called with a reactive value from useSourcebookStore() so results update
// whenever the store changes (avoids the A3 stale-index issue for sourcebooks).
export function buildSourcebookIndex(
  sourcebooks: { source_name: string | null }[]
): PaletteResult[] {
  return sourcebooks.map((s) => ({
    type: 'window' as const,
    group: 'Sourcebooks',
    label: s.source_name ?? '',
    componentKey: 'sourcebooks' as ComponentKey,
  }))
}

export function searchInstant(query: string, results: PaletteResult[]): PaletteResult[] {
  if (!query.trim()) return results
  const q = query.toLowerCase()
  return results.filter((r) => r.label.toLowerCase().includes(q))
}
