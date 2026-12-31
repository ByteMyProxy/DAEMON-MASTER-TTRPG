import type { ComponentKey } from '@/components/layout/componentRegistry'
import { COMPONENT_DEFAULTS } from '@/state/windowManagerStore'
import { getEntityCandidates } from './entityTokenizer'
import commandScore from './commandScore'
import { rollPercentileBlock, rollRawDice } from './diceClient'
import { defaultRng, rollDice } from '@shared/dice/index'
import type { RngFn } from '@shared/dice/index'
import type { PlayerRollBlock } from '@shared/types/chat'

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
  'sessionPlanner',
  'maps',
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
// #471: percentile (Core PDF p.23-24): `d100`, `1d100` or `d%`
export const PERCENTILE_RE = /^(?:1?d100|d%)$/i

// B5: palette dice bounds, tighter than rollDice's internal caps (prevents DoS from large counts)
export const MAX_DICE_COUNT = 100
export const MAX_DICE_SIDES = 1000
/** Raw Nd6/Nd10 rolls the palette can send to chat (the chat roll grammar allows up to 20; the palette keeps 10). */
const MAX_CHAT_DICE_COUNT = 10

/** The synthetic palette action label, built from the parsed numbers only (never the raw query), or null. */
export function paletteDiceLabel(query: string): string | null {
  const q = query.trim()
  if (PERCENTILE_RE.test(q)) return 'Roll d100'
  const m = q.match(DICE_RE)
  if (!m) return null
  const count = Math.min(parseInt(m[1], 10), MAX_DICE_COUNT)
  const sides = Math.min(parseInt(m[2], 10), MAX_DICE_SIDES)
  // B5: clamp modifier to prevent confusing overflow results
  const modifier = m[3] ? Math.max(-10000, Math.min(10000, parseInt(m[3], 10))) : 0
  if (count < 1 || sides < 1) return null
  return `Roll ${count}d${sides}${modifier !== 0 ? (modifier > 0 ? `+${modifier}` : `${modifier}`) : ''}`
}

/**
 * #471: roll a palette dice expression (call it only when the action runs). Percentile and plain Nd6/Nd10 (N 1-10, no
 * modifier) also give a chat roll block (raw: no criticals); other expressions are display-only (`block: null`).
 */
export function paletteDiceRoll(query: string, rng: RngFn = defaultRng): { text: string; block: PlayerRollBlock | null } | null {
  const label = paletteDiceLabel(query)
  if (label === null) return null
  const q = query.trim()
  if (PERCENTILE_RE.test(q)) {
    const block = rollPercentileBlock(label, rng)
    return { text: `${label} = ${block.total}`, block }
  }
  const m = q.match(DICE_RE)
  if (!m) return null
  const count = Math.min(parseInt(m[1], 10), MAX_DICE_COUNT)
  const sides = Math.min(parseInt(m[2], 10), MAX_DICE_SIDES)
  const modifier = m[3] ? Math.max(-10000, Math.min(10000, parseInt(m[3], 10))) : 0
  const rolls: number[] = []
  const recording: RngFn = (min, max) => { const v = rng(min, max); rolls.push(v); return v }
  let total: number
  let block: PlayerRollBlock | null = null
  if ((sides === 6 || sides === 10) && count <= MAX_CHAT_DICE_COUNT && modifier === 0) {
    block = rollRawDice(label, count, sides, recording)
    total = block.total
  } else {
    total = rollDice(count, sides, recording).total + modifier
  }
  const rollsStr = rolls.length > 1 ? ` [${rolls.join(', ')}]` : ''
  const modStr = modifier !== 0 ? (modifier > 0 ? ` +${modifier}` : ` ${modifier}`) : ''
  return { text: `${label}${rollsStr}${modStr} = ${total}`, block }
}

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
