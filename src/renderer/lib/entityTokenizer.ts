import { useCharacterLibraryStore } from '@/state/characterLibraryStore'
import { useCombatStore } from '@/state/combatStore'
import type { ComponentKey } from '@/components/layout/componentRegistry'

export interface EntityCandidate {
  name: string
  componentKey: ComponentKey
  props: Record<string, string>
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
        props: { campaignId: c.id },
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

  // Sort longest-first so alternation regex prioritises longer matches
  return candidates.sort((a, b) => b.name.length - a.name.length)
}

/**
 * Tokenize plain text into an array of strings and EntityCandidate matches.
 *
 * - Case-insensitive, word-boundary matching (\b) prevents partial-word matches
 * - Longest-match-first (candidates sorted before building regex)
 * - Empty/short candidates already filtered by getEntityCandidates
 * - Returns [text] unchanged when there are no candidates or no matches
 */
export function tokenizeEntities(text: string, candidates: EntityCandidate[]): Token[] {
  if (!text || candidates.length === 0) return [text]

  // Build a combined alternation regex — order determines priority (longest-first)
  const pattern = candidates.map((c) => `\\b${escapeRegex(c.name)}\\b`).join('|')
  const regex = new RegExp(pattern, 'gi')

  const tokens: Token[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index))
    }

    const matchedText = match[0]
    const candidate = candidates.find((c) => c.name.toLowerCase() === matchedText.toLowerCase())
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
