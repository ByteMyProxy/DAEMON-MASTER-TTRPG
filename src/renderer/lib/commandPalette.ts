import type { ComponentKey } from '@/components/layout/componentRegistry'
import { COMPONENT_DEFAULTS } from '@/state/windowManagerStore'
import { getEntityCandidates } from './entityTokenizer'
import commandScore from './commandScore'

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
  'diceTray',
  'journal',
  'architectureGenerator',
]

// Admin-only window keys — rendered in a separate "Admin" group, de-emphasised
const ADMIN_WINDOW_KEYS: ComponentKey[] = ['sourcebookCache', 'sourcebookAudit']

export type PaletteResult =
  | { type: 'window'; label: string; group: string; componentKey: ComponentKey; props?: Record<string, string> }
  | { type: 'rag'; label: string; group: 'Rules & Lore'; content: string; source: string; score: number; pageStart?: number; pageEnd?: number }
  | { type: 'action'; label: string; group: string; shortcut?: string; enabled: boolean; disabledReason?: string; run: () => void }

// Dice expression pattern — bounded digit groups prevent absurd integer parsing.
// B5: \d{1,4} limits count/sides to 4 digits (max 9999), modifier to 5 digits.
export const DICE_RE = /^(\d{1,4})d(\d{1,4})([+-]\d{1,5})?$/i

export function buildWindowIndex(): PaletteResult[] {
  return WINDOW_KEYS.map((key) => ({
    type: 'window' as const,
    group: 'Windows',
    label: COMPONENT_DEFAULTS[key]?.title ?? key,
    componentKey: key,
  }))
}

export function buildAdminWindowIndex(): PaletteResult[] {
  return ADMIN_WINDOW_KEYS.map((key) => ({
    type: 'window' as const,
    group: 'Admin',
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

export function buildActionIndex(
  combatActive: boolean,
  sessionActive: boolean,
  openWindow: (key: ComponentKey) => void,
  startSession: () => void,
  endSession: () => void,
  nextTurn: () => void,
): PaletteResult[] {
  return [
    {
      type: 'action',
      group: 'Actions',
      label: 'Start Session',
      enabled: !sessionActive,
      disabledReason: sessionActive ? 'A session is already active' : undefined,
      run: startSession,
    },
    {
      type: 'action',
      group: 'Actions',
      label: 'End Session',
      enabled: sessionActive,
      disabledReason: !sessionActive ? 'No active session' : undefined,
      run: endSession,
    },
    {
      type: 'action',
      group: 'Combat',
      label: 'Next Turn',
      enabled: combatActive,
      disabledReason: !combatActive ? 'Initiative has not been rolled' : undefined,
      run: nextTurn,
    },
    {
      type: 'action',
      group: 'Actions',
      label: 'Open Dice Tray',
      enabled: true,
      run: () => openWindow('diceTray'),
    },
  ]
}

// B4: Guard against absurd inputs — no palette label exceeds ~30 chars.
// With 200 items, a 50-char query would still trigger ~10,000 commandScore calls
// in the typo recovery loop. Hard cap prevents UI jank from clipboard paste accidents.
function scoreLabel(label: string, query: string): number {
  if (query.length > 50) return 0
  const s = commandScore(label, query)
  if (s > 0) return s
  // Single-char-drop typo recovery (penalised at 0.8x)
  for (let i = 0; i < query.length; i++) {
    const trimmed = query.slice(0, i) + query.slice(i + 1)
    if (trimmed.length < 1) continue
    const ts = commandScore(label, trimmed)
    if (ts > 0) return ts * 0.8
  }
  return 0
}

export function searchInstant(query: string, results: PaletteResult[]): PaletteResult[] {
  if (!query.trim()) return results  // empty query → contextual suggestions handled by caller

  return results
    .map((r) => ({ r, score: scoreLabel(r.label, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ r }) => r)
}
