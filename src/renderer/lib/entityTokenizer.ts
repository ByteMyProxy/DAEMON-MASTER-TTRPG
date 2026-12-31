import { useCharacterLibraryStore } from '@/state/characterLibraryStore'
import { useCombatStore } from '@/state/combatStore'
import { useReputationStore } from '@/state/reputationStore'
import { useNpcStore } from '@/state/npcStore'
import { useMissionStore } from '@/state/missionStore'
import { useWorldStore } from '@/state/worldStore'
import type { ComponentKey } from '@/components/layout/componentRegistry'

export interface EntityCandidate {
  name: string
  componentKey: ComponentKey
  props: Record<string, string>
  /** Only a match with the same capitals counts: a book name can be an ordinary word (#25). */
  exactCase?: true
}

export type Token = string | (EntityCandidate & { matchedText: string })

/** Escape special regex metacharacters in entity names to prevent regex injection */
export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Aggregate entity name candidates from all available stores.
 * - Minimum 3-character names (prevents false-positives on short tokens)
 * - Deduplicated by lowercase name (library characters take priority over combatants)
 * - Sorted longest-first for correct match priority in tokenizeEntities
 */
export function getEntityCandidates(): EntityCandidate[] {
  const chars = useCharacterLibraryStore.getState().libraryCharacters
  const npcs = useCombatStore.getState().combatants.filter((c) => !c.isPlayer)

  const seen = new Set<string>()
  const candidates: EntityCandidate[] = []

  for (const c of chars) {
    if (c.name.length >= 3 && !seen.has(c.name.toLowerCase())) {
      seen.add(c.name.toLowerCase())
      candidates.push({
        name: c.name,
        componentKey: 'character' as ComponentKey,
        props: { characterId: c.id },
      })
    }
  }

  for (const n of npcs) {
    if (n.name.length >= 3 && !seen.has(n.name.toLowerCase())) {
      seen.add(n.name.toLowerCase())
      candidates.push({
        name: n.name,
        componentKey: 'world' as ComponentKey,
        props: { npcName: n.name },
      })
    }
  }

  // Add faction names from reputation store (open Reputation dashboard on click)
  // componentKey: 'reputation' per Advisory A2 — WorldPage does not handle factionName prop
  const factions = useReputationStore.getState().status?.faction_modifiers ?? {}
  for (const faction of Object.keys(factions)) {
    if (faction.length >= 3 && !seen.has(faction.toLowerCase())) {
      seen.add(faction.toLowerCase())
      candidates.push({
        name: faction,
        componentKey: 'reputation' as ComponentKey,
        props: { factionName: faction },
      })
    }
  }

  // 4th source: managed NPCs from npcStore
  const npcEntries = useNpcStore.getState().npcs;
  for (const npc of npcEntries) {
    if (npc.name.length < 3 || seen.has(npc.name.toLowerCase())) continue;
    seen.add(npc.name.toLowerCase());
    candidates.push({
      name: npc.name,
      componentKey: 'npc' as ComponentKey,
      props: { npcId: npc.id },
    });
  }

  // Sort longest-first so alternation regex prioritises longer matches
  return candidates.sort((a, b) => b.name.length - a.name.length)
}

/**
 * #25: the people, places and corporations of the player's books. Apart from `getEntityCandidates`, whose names the
 * command palette lists as well; for `tokenizeWithWorld`.
 */
export function getWorldCandidates(): EntityCandidate[] {
  return useWorldStore.getState().entities.map((e) => ({
    name: e.name,
    componentKey: 'world' as ComponentKey,
    props: { entityId: e.id },
    exactCase: true,
  }))
}

/**
 * #24: the jobs under way and their people, the newest first, for `tokenizeWithWorld`: they are no records of the NPC list,
 * so none of those loses its link.
 */
export function getMissionCandidates(): EntityCandidate[] {
  return (useMissionStore.getState().board?.under_way ?? []).flatMap((job) => [job.name, ...job.people.map((p) => p.name)].map((name) => ({
    name,
    componentKey: 'missions' as ComponentKey,
    props: { missionId: job.id },
    exactCase: true as const,
  })))
}

/**
 * The campaign's own names first, then the books' names in the text that is left, so neither thousands of book names
 * nor a longer one of them ever takes a character's link away. Only book names that stand in the text are tried.
 */
export function tokenizeWithWorld(text: string, candidates: EntityCandidate[], world: EntityCandidate[]): Token[] {
  const there = world.filter((c) => c.name.length >= 3 && text.includes(c.name)).sort((a, b) => b.name.length - a.name.length)
  const tokens = tokenizeEntities(text, candidates)
  if (there.length === 0) return tokens
  return tokens.flatMap((t) => (typeof t === 'string' ? tokenizeEntities(t, there) : [t]))
}

/**
 * Tokenize plain text into an array of strings and EntityCandidate matches.
 *
 * - Case-insensitive, word-boundary matching (\b) prevents partial-word matches
 * - Longest-match-first (candidates sorted before building regex)
 * - Empty/short candidates already filtered by getEntityCandidates
 * - Returns [text] unchanged when there are no candidates or no matches
 */
// Prototype pollution sentinel — keys that must never appear as entity names
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function tokenizeEntities(text: string, candidates: EntityCandidate[]): Token[] {
  if (!text || candidates.length === 0) return [text]

  // Defence-in-depth caps: bound the regex complexity.
  // Faction names are already server-validated to [a-zA-Z0-9 \-'] ≤100 chars, but re-enforce
  // here so the tokenizer is safe even if called with untrusted candidate lists.
  const MAX_CANDIDATES = 100
  const MAX_NAME_LENGTH = 100
  const safe = candidates
    .filter((c) => !BLOCKED_KEYS.has(c.name) && c.name.length <= MAX_NAME_LENGTH)
    .slice(0, MAX_CANDIDATES)

  if (safe.length === 0) return [text]

  // Build a combined alternation regex — order determines priority (longest-first).
  // escapeRegex() neutralises all special chars so no catastrophic backtracking is possible.
  // \b only works on word characters (\w). For names that start/end with non-word chars
  // (e.g. "Strand, N." ends with "."), use lookahead/lookbehind instead so the boundary
  // check doesn't silently fail.
  const pattern = safe.map((c) => {
    const escaped = escapeRegex(c.name)
    const start = /\w/.test(c.name[0]) ? '\\b' : '(?<!\\w)'
    const end = /\w/.test(c.name[c.name.length - 1]) ? '\\b' : '(?!\\w)'
    return `${start}${escaped}${end}`
  }).join('|')
  const regex = new RegExp(pattern, safe.every((c) => c.exactCase) ? 'g' : 'gi') // nosemgrep: detect-non-literal-regexp -- pattern built solely from escapeRegex-escaped names (≤100 chars, ≤100 entries), an alternation of literals

  const tokens: Token[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index))
    }

    const matchedText = match[0]
    const candidate = safe.find((c) => c.name.toLowerCase() === matchedText.toLowerCase())
    if (candidate) {
      tokens.push({ ...candidate, matchedText })
    } else {
      tokens.push(matchedText)
    }

    lastIndex = regex.lastIndex
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex))
  }

  return tokens.length === 0 ? [text] : tokens
}
