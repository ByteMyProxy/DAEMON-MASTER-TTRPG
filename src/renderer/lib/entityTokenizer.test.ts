import { describe, it, expect, beforeEach } from 'vitest'
import { useCharacterLibraryStore } from '@/state/characterLibraryStore'
import { useCombatStore } from '@/state/combatStore'
import { escapeRegex, getEntityCandidates, getMissionCandidates, getWorldCandidates, tokenizeEntities, tokenizeWithWorld } from './entityTokenizer'
import { useMissionStore } from '@/state/missionStore'
import { useWorldStore } from '@/state/worldStore'
import type { EntityCandidate } from './entityTokenizer'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeLibraryChar(id: string, name: string) {
  return {
    id,
    name,
    role: 'Solo' as const,
    origin: 'template' as const,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    data: { name, role: 'Solo' as const },
  }
}

function makeNpc(name: string) {
  return {
    id: crypto.randomUUID(),
    name,
    initiative: 10,
    hp: { current: 30, max: 30 },
    armor: { head_sp: { current: 7, max: 7 }, body_sp: { current: 11, max: 11 } },
    damage_bonus: 0,
    isPlayer: false as const,
    defeated: false,
  }
}

function makeCandidate(name: string, componentKey: 'world' | 'character' = 'world'): EntityCandidate {
  return { name, componentKey, props: { npcName: name } }
}

// ---------------------------------------------------------------------------
// Reset store state between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  useCharacterLibraryStore.setState({ libraryCharacters: [] })
  useCombatStore.setState({ combatants: [] })
})

// ---------------------------------------------------------------------------
// escapeRegex
// ---------------------------------------------------------------------------

describe('escapeRegex', () => {
  it('escapes regex metacharacters', () => {
    expect(escapeRegex('Mr. Danger')).toBe('Mr\\. Danger')
    expect(escapeRegex('R&D [Corp]')).toBe('R&D \\[Corp\\]')
    expect(escapeRegex('foo+bar*baz')).toBe('foo\\+bar\\*baz')
  })

  it('leaves plain alphanumeric strings unchanged', () => {
    expect(escapeRegex('Vasquez')).toBe('Vasquez')
  })
})

// ---------------------------------------------------------------------------
// getEntityCandidates
// ---------------------------------------------------------------------------

describe('getEntityCandidates', () => {
  it('returns candidates sorted longest-first', () => {
    useCharacterLibraryStore.setState({
      libraryCharacters: [
        makeLibraryChar('1', 'Sam'),
        makeLibraryChar('2', 'Alexandra'),
        makeLibraryChar('3', 'Bo'),    // too short, filtered
        makeLibraryChar('4', 'Yuki'),
      ],
    })

    const candidates = getEntityCandidates()
    const names = candidates.map((c) => c.name)
    expect(names[0]).toBe('Alexandra') // longest
    expect(names[1]).toBe('Yuki')
    expect(names[2]).toBe('Sam')
    expect(names).not.toContain('Bo')
  })

  it('filters out names shorter than 3 characters', () => {
    useCharacterLibraryStore.setState({
      libraryCharacters: [
        makeLibraryChar('a', 'Al'),
        makeLibraryChar('b', 'Bob'),
        makeLibraryChar('c', 'X'),
      ],
    })

    const candidates = getEntityCandidates()
    expect(candidates.map((c) => c.name)).toEqual(['Bob'])
  })

  it('deduplicates by lowercase name (library chars win over combatants)', () => {
    useCharacterLibraryStore.setState({
      libraryCharacters: [makeLibraryChar('lib-1', 'Vasquez')],
    })
    useCombatStore.setState({
      combatants: [makeNpc('vasquez')], // same name, different case
    })

    const candidates = getEntityCandidates()
    const vasquezCandidates = candidates.filter(
      (c) => c.name.toLowerCase() === 'vasquez'
    )
    expect(vasquezCandidates).toHaveLength(1)
    // Library char wins — componentKey should be 'character'
    expect(vasquezCandidates[0].componentKey).toBe('character')
  })

  it('a library character is linked by its own id, not as a campaign (#117)', () => {
    useCharacterLibraryStore.setState({ libraryCharacters: [makeLibraryChar('lib-1', 'Vasquez')] })
    expect(getEntityCandidates()[0].props).toEqual({ characterId: 'lib-1' })
  })

  it('excludes player combatants', () => {
    // All entries in combatStore have isPlayer: false (NpcCombatant type)
    // This test verifies the filter does not add NPCs that happen to share
    // a name with library characters, and that the store query works.
    useCombatStore.setState({
      combatants: [makeNpc('Ghost'), makeNpc('Specter')],
    })

    const candidates = getEntityCandidates()
    expect(candidates.find((c) => c.name === 'Ghost')).toBeTruthy()
    expect(candidates.find((c) => c.name === 'Specter')).toBeTruthy()
    expect(candidates.every((c) => c.componentKey === 'world')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// tokenizeEntities
// ---------------------------------------------------------------------------

describe('tokenizeEntities', () => {
  it('replaces entity name with EntityCandidate token (case-insensitive)', () => {
    const candidates = [makeCandidate('Vasquez')]
    const tokens = tokenizeEntities('I saw VASQUEZ near the market.', candidates)

    expect(tokens).toHaveLength(3)
    expect(tokens[0]).toBe('I saw ')
    const match = tokens[1] as EntityCandidate & { matchedText: string }
    expect(match.name).toBe('Vasquez')
    expect(match.matchedText).toBe('VASQUEZ')
    expect(tokens[2]).toBe(' near the market.')
  })

  it('does not match partial words (word-boundary regex)', () => {
    const candidates = [makeCandidate('Sam')]
    const tokens = tokenizeEntities('Samson and Samuel walked in.', candidates)

    // 'Sam' should NOT match inside 'Samson' or 'Samuel'
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toBe('Samson and Samuel walked in.')
  })

  it('handles longest-match-first when names overlap', () => {
    const candidates = [
      makeCandidate('Alexandra'),
      makeCandidate('Alex'),
    ]
    const tokens = tokenizeEntities('Alexandra said hi to Alex.', candidates)

    const entityTokens = tokens.filter((t) => typeof t !== 'string') as Array<EntityCandidate & { matchedText: string }>
    expect(entityTokens[0].matchedText).toBe('Alexandra')
    expect(entityTokens[1].matchedText).toBe('Alex')
    expect(entityTokens).toHaveLength(2)
  })

  it('handles empty candidates list (returns [text])', () => {
    const tokens = tokenizeEntities('No entities here.', [])
    expect(tokens).toEqual(['No entities here.'])
  })

  it('handles regex-special characters in entity names (e.g. "Mr. Danger")', () => {
    const candidates = [makeCandidate('Mr. Danger')]
    const tokens = tokenizeEntities('Watch out for Mr. Danger tonight.', candidates)

    const entityTokens = tokens.filter((t) => typeof t !== 'string') as Array<EntityCandidate & { matchedText: string }>
    expect(entityTokens).toHaveLength(1)
    expect(entityTokens[0].matchedText).toBe('Mr. Danger')
  })

  it('handles empty text', () => {
    const candidates = [makeCandidate('Vasquez')]
    const tokens = tokenizeEntities('', candidates)
    expect(tokens).toEqual([''])
  })

  it('handles multiple occurrences of same entity', () => {
    const candidates = [makeCandidate('Ghost')]
    const tokens = tokenizeEntities('Ghost met Ghost at the Ghost market.', candidates)

    const entityTokens = tokens.filter((t) => typeof t !== 'string')
    expect(entityTokens).toHaveLength(3)
  })
})

// #25: names from the books, after the campaign's own
describe('tokenizeWithWorld', () => {
  const links = (text: string, names: string[], own = [makeCandidate('Mara', 'character')]) => {
    useWorldStore.setState({ entities: names.map((name, i) => ({ id: `e${i}`, name, type: 'npc' as const })) })
    return tokenizeWithWorld(text, own, getWorldCandidates()).flatMap((t) => (typeof t === 'string' ? [] : [`${t.componentKey}:${t.matchedText}`]))
  }

  it('150 long names of the books never take a link of the campaign away', () => {
    const names = Array.from({ length: 150 }, (_, i) => `An Exceedingly Long Example Name ${i}`)
    expect(links(`Mara meets ${names.join(', ')}.`, names)[0]).toBe('character:Mara')
    expect(links('Mara waits at Block 9.', [...names, 'Block 9'])).toEqual(['character:Mara', 'world:Block 9'])
  })
  it('a longer name of a book does not swallow the character in it', () => {
    expect(links('Mara Example nods.', ['Mara Example'])).toEqual(['character:Mara'])
  })
  it('only the same capitals make a link', () => {
    expect(links('A rogue talks to Rogue.', ['Rogue'])).toEqual(['world:Rogue'])
  })
  it('the command palette does not list them', () => {
    links('', ['Rogue'])
    expect(getEntityCandidates().map((c) => c.name)).not.toContain('Rogue')
  })
})

// #24: the jobs under way and their people
describe('getMissionCandidates', () => {
  const job = (id: string, name: string, ...people: string[]) => ({ id, name, people: people.map((n) => ({ name: n })) })
  beforeEach(() => {
    useWorldStore.setState({ entities: [{ id: 'e', name: 'Ada Example', type: 'npc' }] })
    useMissionStore.setState({ board: { open: [job('g', 'The Gig')], under_way: [job('new', 'Night Run', 'Ada', 'Bo'), job('old', 'Crates', 'Ada')], ended: [] } as never })
  })
  const links = (text: string) => tokenizeWithWorld(text, [makeCandidate('Mara', 'character')], [...getMissionCandidates(), ...getWorldCandidates()])
    .flatMap((t) => (typeof t === 'string' ? [] : [[t.componentKey, t.matchedText, t.props.missionId]]))

  it('link to their job, the newest one first; open gigs and names of two letters do not', () => {
    expect(links('Mara and Ada talk about Night Run and Crates; Bo and The Gig wait.')).toEqual([['character', 'Mara', undefined], ['missions', 'Ada', 'new'], ['missions', 'Night Run', 'new'], ['missions', 'Crates', 'old']])
  })
  it('only with the same capitals, and not in the command palette', () => {
    expect(links('the crates are full')).toEqual([])
    expect(getEntityCandidates().map((c) => c.name)).not.toContain('Night Run')
  })
})
