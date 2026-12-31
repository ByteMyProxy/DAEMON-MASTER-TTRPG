import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  buildWindowIndex, buildEntityIndex, buildSourcebookIndex,
  buildActionIndex, buildAdminWindowIndex, searchInstant, DICE_RE,
  PERCENTILE_RE, paletteDiceLabel, paletteDiceRoll,
  type PaletteResult,
} from './commandPalette'
import { COMPONENT_DEFAULTS } from '@/state/windowManagerStore'
import type { RngFn } from '@shared/dice/index'
import { ROLL_EXPRESSION_RE } from '@shared/dice/expression'

type ActionResult = Extract<PaletteResult, { type: 'action' }>
type WindowResult = Extract<PaletteResult, { type: 'window' }>

// Seed COMPONENT_DEFAULTS as registerComponents() would in the real app
beforeEach(() => {
  COMPONENT_DEFAULTS['chat'] = { title: 'Chat', defaultWidth: 480, defaultHeight: 700, minWidth: 320, minHeight: 400 }
  COMPONENT_DEFAULTS['combat'] = { title: 'Combat', defaultWidth: 800, defaultHeight: 600, minWidth: 500, minHeight: 400 }
  COMPONENT_DEFAULTS['character'] = { title: 'Dossier', defaultWidth: 900, defaultHeight: 700, minWidth: 500, minHeight: 400 }
  COMPONENT_DEFAULTS['keyboardShortcuts'] = { title: 'Keyboard Shortcuts', defaultWidth: 680, defaultHeight: 560, minWidth: 480, minHeight: 400 }
  COMPONENT_DEFAULTS['dashboard'] = { title: 'Session Hub', defaultWidth: 800, defaultHeight: 600, minWidth: 500, minHeight: 400 }
  COMPONENT_DEFAULTS['world'] = { title: 'World', defaultWidth: 700, defaultHeight: 550, minWidth: 400, minHeight: 300 }
  COMPONENT_DEFAULTS['settings'] = { title: 'Settings', defaultWidth: 700, defaultHeight: 550, minWidth: 400, minHeight: 300 }
  COMPONENT_DEFAULTS['diceTray'] = { title: 'Dice Tray', defaultWidth: 450, defaultHeight: 560, minWidth: 300, minHeight: 400 }
  COMPONENT_DEFAULTS['journal'] = { title: 'Journal', defaultWidth: 820, defaultHeight: 620, minWidth: 400, minHeight: 400 }
  COMPONENT_DEFAULTS['architectureGenerator'] = { title: 'Architecture Generator', defaultWidth: 480, defaultHeight: 580, minWidth: 300, minHeight: 400 }
  COMPONENT_DEFAULTS['sourcebookCache'] = { title: 'Sourcebook Cache', defaultWidth: 800, defaultHeight: 600, minWidth: 400, minHeight: 400 }
  COMPONENT_DEFAULTS['sourcebookAudit'] = { title: 'Sourcebook Audit', defaultWidth: 900, defaultHeight: 650, minWidth: 400, minHeight: 400 }
})

vi.mock('./entityTokenizer', () => ({
  getEntityCandidates: () => [
    { name: 'V', componentKey: 'character', props: { characterId: 'c1' } },
    { name: 'Maelstrom Boss', componentKey: 'world', props: { npcName: 'Maelstrom Boss' } },
  ],
}))

vi.mock('@/state/sourcebookStore', () => ({
  useSourcebookStore: {
    getState: () => ({
      sourcebooks: [
        { source_name: 'cyberpunk-red', status: 'complete', id: 's1' },
      ],
    }),
  },
}))

describe('buildWindowIndex', () => {
  it('returns a PaletteResult for each navigable window key', () => {
    const results = buildWindowIndex()
    expect(results.length).toBeGreaterThanOrEqual(17)
    expect(results.every((r) => r.type === 'window')).toBe(true)
    expect(results.every((r) => r.group === 'Windows')).toBe(true)
  })

  it('uses COMPONENT_DEFAULTS titles', () => {
    const results = buildWindowIndex()
    const chat = results.find((r) => r.type === 'window' && r.componentKey === 'chat')
    expect(chat?.label).toBe('Chat')
    const shortcuts = results.find((r) => r.type === 'window' && r.componentKey === 'keyboardShortcuts')
    expect(shortcuts?.label).toBe('Keyboard Shortcuts')
  })

  it('includes keyboardShortcuts', () => {
    const results = buildWindowIndex()
    expect(results.some((r) => r.type === 'window' && r.componentKey === 'keyboardShortcuts')).toBe(true)
  })

  it('includes the Session Planner and the maps (#117)', () => {
    const keys = buildWindowIndex().map((r) => r.type === 'window' && r.componentKey)
    expect(keys).toEqual(expect.arrayContaining(['sessionPlanner', 'maps']))
  })

  it('includes new keys: diceTray, journal, architectureGenerator', () => {
    const results = buildWindowIndex()
    expect(results.some((r) => r.type === 'window' && r.componentKey === 'diceTray')).toBe(true)
    expect(results.some((r) => r.type === 'window' && r.componentKey === 'journal')).toBe(true)
    expect(results.some((r) => r.type === 'window' && r.componentKey === 'architectureGenerator')).toBe(true)
  })
})

describe('buildAdminWindowIndex', () => {
  it('returns 2 items in the Admin group', () => {
    const results = buildAdminWindowIndex()
    expect(results).toHaveLength(2)
    expect(results.every((r) => r.group === 'Admin')).toBe(true)
    expect(results.every((r) => r.type === 'window')).toBe(true)
  })

  it('includes sourcebookCache and sourcebookAudit', () => {
    const results = buildAdminWindowIndex()
    expect(results.some((r) => r.type === 'window' && r.componentKey === 'sourcebookCache')).toBe(true)
    expect(results.some((r) => r.type === 'window' && r.componentKey === 'sourcebookAudit')).toBe(true)
  })
})

describe('buildEntityIndex', () => {
  it('returns character results with group Characters', () => {
    const results = buildEntityIndex()
    const chars = results.filter((r) => r.group === 'Characters')
    expect(chars.length).toBeGreaterThan(0)
    expect(chars[0].label).toBe('V')
  })

  it('returns NPC results with group NPCs', () => {
    const results = buildEntityIndex()
    const npcs = results.filter((r) => r.group === 'NPCs')
    expect(npcs.length).toBeGreaterThan(0)
    expect(npcs[0].label).toBe('Maelstrom Boss')
  })

  it('returns sourcebook results with group Sourcebooks via buildSourcebookIndex', () => {
    const books = buildSourcebookIndex([{ source_name: 'cyberpunk-red' }])
    expect(books.length).toBe(1)
    expect(books[0].label).toBe('cyberpunk-red')
    expect(books[0].group).toBe('Sourcebooks')
  })
})

describe('buildActionIndex', () => {
  const noop = () => {}

  it('disables Start Session when sessionActive=true', () => {
    const results = buildActionIndex(false, true, noop, noop, noop, noop)
    const start = results.find((r) => r.type === 'action' && r.label === 'Start Session') as ActionResult | undefined
    expect(start?.enabled).toBe(false)
    expect(start?.disabledReason).toBeTruthy()
  })

  it('enables Start Session when sessionActive=false', () => {
    const results = buildActionIndex(false, false, noop, noop, noop, noop)
    const start = results.find((r) => r.type === 'action' && r.label === 'Start Session') as ActionResult | undefined
    expect(start?.enabled).toBe(true)
  })

  it('disables End Session when sessionActive=false', () => {
    const results = buildActionIndex(false, false, noop, noop, noop, noop)
    const end = results.find((r) => r.type === 'action' && r.label === 'End Session') as ActionResult | undefined
    expect(end?.enabled).toBe(false)
  })

  it('enables End Session when sessionActive=true', () => {
    const results = buildActionIndex(false, true, noop, noop, noop, noop)
    const end = results.find((r) => r.type === 'action' && r.label === 'End Session') as ActionResult | undefined
    expect(end?.enabled).toBe(true)
  })

  it('disables Next Turn when combatActive=false', () => {
    const results = buildActionIndex(false, false, noop, noop, noop, noop)
    const turn = results.find((r) => r.type === 'action' && r.label === 'Next Turn') as ActionResult | undefined
    expect(turn?.enabled).toBe(false)
    expect(turn?.disabledReason).toBe('Initiative has not been rolled')
  })

  it('enables Next Turn when combatActive=true', () => {
    const results = buildActionIndex(true, false, noop, noop, noop, noop)
    const turn = results.find((r) => r.type === 'action' && r.label === 'Next Turn') as ActionResult | undefined
    expect(turn?.enabled).toBe(true)
  })

  it('calls the correct handler when action runs', () => {
    const startFn = vi.fn()
    const results = buildActionIndex(false, false, noop, startFn, noop, noop)
    const start = results.find((r) => r.type === 'action' && r.label === 'Start Session') as ActionResult | undefined
    start?.run()
    expect(startFn).toHaveBeenCalledOnce()
  })
})

describe('DICE_RE', () => {
  it('matches valid dice expressions', () => {
    expect(DICE_RE.test('2d6')).toBe(true)
    expect(DICE_RE.test('1d10')).toBe(true)
    expect(DICE_RE.test('3d8-1')).toBe(true)
    expect(DICE_RE.test('1d10+3')).toBe(true)
    expect(DICE_RE.test('2D6')).toBe(true)  // case-insensitive
  })

  it('rejects invalid dice expressions', () => {
    expect(DICE_RE.test('d6')).toBe(false)      // missing count
    expect(DICE_RE.test('2d')).toBe(false)      // missing sides
    expect(DICE_RE.test('abc')).toBe(false)
    expect(DICE_RE.test('2d6abc')).toBe(false)
  })

  it('enforces digit bounds (max 4 digits per group)', () => {
    expect(DICE_RE.test('9999d9999')).toBe(true)   // exactly at limit
    expect(DICE_RE.test('10000d6')).toBe(false)    // 5 digits — exceeds limit
    expect(DICE_RE.test('2d10000')).toBe(false)    // 5 digits sides — exceeds limit
  })
})

describe('searchInstant', () => {
  const index: PaletteResult[] = [
    { type: 'window', group: 'Windows', label: 'Combat', componentKey: 'combat' },
    { type: 'window', group: 'Windows', label: 'Chat', componentKey: 'chat' },
    { type: 'window', group: 'Characters', label: 'V', componentKey: 'character' },
    { type: 'window', group: 'Windows', label: 'Keyboard Shortcuts', componentKey: 'keyboardShortcuts' },
    { type: 'window', group: 'Windows', label: 'Settings', componentKey: 'settings' },
  ]

  it('returns all results for empty query', () => {
    expect(searchInstant('', index)).toHaveLength(5)
    expect(searchInstant('  ', index)).toHaveLength(5)
  })

  it('matches exact prefix (case-insensitive)', () => {
    expect(searchInstant('combat', index)).toHaveLength(1)
    expect(searchInstant('COMBAT', index)).toHaveLength(1)
    expect(searchInstant('cOmBaT', index)).toHaveLength(1)
  })

  it('returns empty array when no match', () => {
    expect(searchInstant('zzznomatch', index)).toHaveLength(0)
  })

  it('matches partial label via subsequence', () => {
    const results = searchInstant('key', index)
    expect(results).toHaveLength(1)
    expect((results[0] as WindowResult).componentKey).toBe('keyboardShortcuts')
  })

  it('matches via subsequence scoring (cbt → Combat)', () => {
    const results = searchInstant('cbt', index)
    expect(results.some((r) => r.label === 'Combat')).toBe(true)
  })

  it('matches via typo recovery (stngs → Settings)', () => {
    const results = searchInstant('stngs', index)
    expect(results.some((r) => r.label === 'Settings')).toBe(true)
  })

  it('returns sorted results (higher score first)', () => {
    // 'set' is a prefix of 'Settings' — should score higher than typo matches
    const results = searchInstant('set', index)
    expect(results.length).toBeGreaterThan(0)
    expect(results[0].label).toBe('Settings')
  })
})

// ---------------------------------------------------------------------------
// S1 security: RAG content must never use dangerouslySetInnerHTML
// ---------------------------------------------------------------------------
describe('CommandPalette S1 security (XSS)', () => {
  it('CommandPalette.tsx does not use dangerouslySetInnerHTML as a prop', () => {
    const src = readFileSync(
      resolve(__dirname, '../components/CommandPalette.tsx'),
      'utf8'
    )
    // Checks for actual attribute usage (prop assignment), not comment references
    expect(src).not.toMatch(/dangerouslySetInnerHTML\s*=/)
  })

  it('PaletteResult rag type carries raw content string (not escaped)', () => {
    // When React renders {result.content} as a JSX text node it auto-escapes.
    // This test asserts the content field stores the raw string — the
    // escaping happens at render time by React, not by pre-processing.
    const raw = '<script>alert("xss")</script>'
    const result: PaletteResult = {
      type: 'rag',
      group: 'Rules & Lore',
      label: raw.slice(0, 80).trimEnd() + '…',
      content: raw,
      source: 'test.pdf',
      score: 0.9,
    }
    expect(result.content).toBe(raw)
    // The label truncation should apply but not strip HTML
    expect(result.label).toContain('<script>')
  })
})

// ---------------------------------------------------------------------------
// #471: percentile and Send to chat (invented [EXAMPLE]-free dice only)
// ---------------------------------------------------------------------------
describe('paletteDiceRoll (#471)', () => {
  function seq(values: number[]): RngFn {
    let i = 0
    return () => {
      if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`)
      return values[i++]
    }
  }
  // the chat roll-context label rule (src/main/routes/chat.ts LABEL_RE)
  const CHAT_LABEL_RE = /^[a-zA-Z0-9 :+\-(),.!?'\u2014\u2013\[\]]{1,80}$/

  it('d%, D100 and 1d100 roll a percentile block', () => {
    for (const q of ['d%', 'D100', '1d100']) {
      expect(PERCENTILE_RE.test(q)).toBe(true)
      const out = paletteDiceRoll(q, seq([3, 7]))
      expect(out?.text).toBe('Roll d100 = 37')
      expect(out?.block).toMatchObject({ label: 'Roll d100', total: 37, percentile: { tens: 3, ones: 7 }, crit: false, fumble: false })
      expect(ROLL_EXPRESSION_RE.test(out!.block!.expression)).toBe(true)
    }
    expect(paletteDiceRoll('d%', seq([0, 0]))?.block?.total).toBe(100)
  })

  it('2d6 gives a crit-free raw block; 1d10 rolling 10 does not explode', () => {
    const out = paletteDiceRoll('2d6', seq([3, 4]))
    expect(out?.text).toBe('Roll 2d6 [3, 4] = 7')
    expect(out?.block).toMatchObject({ label: 'Roll 2d6', total: 7, crit: false, fumble: false })
    expect(ROLL_EXPRESSION_RE.test(out!.block!.expression)).toBe(true)
    const ten = paletteDiceRoll('1d10', seq([10]))
    expect(ten?.block).toMatchObject({ total: 10, crit: false })
    expect(ten?.block?.explodingD10).toBeUndefined()
  })

  it('other expressions are display-only; non-dice is null', () => {
    expect(paletteDiceRoll('1d20', seq([15]))).toEqual({ text: 'Roll 1d20 = 15', block: null })
    expect(paletteDiceRoll('2d6+3', seq([3, 4]))).toEqual({ text: 'Roll 2d6+3 [3, 4] +3 = 10', block: null })
    expect(paletteDiceRoll('11d6', seq(Array(11).fill(1)))?.block).toBeNull()
    expect(paletteDiceRoll('abc')).toBeNull()
  })

  it('labels come from the parsed numbers and pass the chat label rule', () => {
    expect(paletteDiceLabel('d%')).toBe('Roll d100')
    expect(paletteDiceLabel('2D6')).toBe('Roll 2d6')
    expect(paletteDiceLabel('abc')).toBeNull()
    for (const q of ['d%', '2D6', '1d100']) expect(CHAT_LABEL_RE.test(paletteDiceLabel(q)!)).toBe(true)
  })

  it('CommandPalette rolls only inside run(), never while filtering', () => {
    const src = readFileSync(resolve(__dirname, '../components/CommandPalette.tsx'), 'utf8')
    const memo = src.slice(src.indexOf('const filtered = useMemo'), src.indexOf('const grouped = useMemo'))
    const run = memo.slice(memo.indexOf('run: () =>'))
    expect(memo.indexOf('paletteDiceRoll(')).toBeGreaterThan(memo.indexOf('run: () =>'))
    expect(run).toContain('paletteDiceRoll(')
  })
})
