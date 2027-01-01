// #567: slots, install state and the links of older rows. Invented [EXAMPLE] data.
import { describe, it, expect } from 'vitest';
import { deckLabel, deckPlace,
  DECK_ERRORS, clonedProgram, deckData, deckJobs, deckSlots, installOf, installProblem, legacyDeckLinks, loadedRows, ownedDecks, pickDeck, pickDeckForArm, savedIn, slotCostOf, slotsUsed,
  type DeckRow, type LinkRow,
} from './deck';
import type { NetrunnerProgram } from '../types/gamedata';

const CATALOG = new Map<string, Partial<NetrunnerProgram>>([
  ['Small', { type: 'cyberdeck', slots: 5 }], ['Mid', { type: 'cyberdeck', slots: 7 }], ['Big', { type: 'cyberdeck', slots: 9 }],
  ['Bare', { type: 'cyberdeck' }],
  ['Prog', { type: 'booster', slot_cost: 1 }], ['Ice', { type: 'black_ice' }], ['Box', { type: 'hardware', slot_cost: 2 }],
  ['Clip', { type: 'hardware' }],
  ['Imp', { type: 'demon' }], ['Draft', { type: 'booster', source: 'template' }],
]);
const programOf = (r: DeckRow) => CATALOG.get(r.item_name) as NetrunnerProgram | undefined;
let n = 0;
const row = (item_name: string, data: object = {}, over: Partial<DeckRow> = {}): DeckRow => ({
  id: `r${++n}`, item_name, item_key: `programs:${item_name}`, item_category: 'programs', item_data: JSON.stringify(data),
  equipped: 'installed_on' in data ? 1 : 0, slot: null, acquired_at: String(n).padStart(6, '0'), ...over,
});
const on = (name: string, deck: DeckRow, more: object = {}) => row(name, { installed_on: deck.id, ...more });
const decks = (rows: DeckRow[]) => ownedDecks(rows, programOf, () => undefined);

describe('slots (Core PDF p.205, p.209, p.354, p.365)', () => {
  it('a deck holds what the catalog says, one more in a Cyberarm; nothing without a count', () => {
    expect(['Small', 'Mid', 'Big', 'Bare'].map((d) => deckSlots(CATALOG.get(d) as NetrunnerProgram, false))).toEqual([5, 7, 9, null]);
    expect(deckSlots(CATALOG.get('Mid') as NetrunnerProgram, true)).toBe(8);
    expect(deckSlots({ ...CATALOG.get('Bare'), slots: 'x' } as never, true)).toBeNull();
  });

  it('a deck an EMP put out of order cannot be used (#601)', () => {
    expect(decks([row('Mid'), row('Mid', { shorted: {} })]).map((d) => d.usable)).toEqual([true, false]);
  });

  it('Black ICE takes 2, a program or hardware 1 unless printed', () => {
    expect([{ type: 'black_ice' }, { type: 'booster' }, { type: 'hardware' }, { type: 'hardware', slot_cost: 2 }].map(slotCostOf)).toEqual([2, 1, 1, 2]);
  });

  it.each([['Small', 5], ['Mid', 7], ['Big', 9]])('%s takes %i slots of programs and not one more', (name, slots) => {
    const deck = row(name);
    const rows = [deck, ...Array.from({ length: slots - 2 }, () => on('Prog', deck)), on('Ice', deck)];
    const next = row('Prog');
    expect(slotsUsed(rows, deck.id, programOf)).toBe(slots);
    expect(installProblem(next, decks(rows)[0], rows, programOf)).toBe(DECK_ERRORS.NO_ROOM);
    expect(installProblem(next, decks(rows)[0], rows.slice(0, -1), programOf)).toBeNull();
    expect(installProblem(row('Box'), decks(rows)[0], rows.slice(0, -1), programOf)).toBeNull();
    expect(installProblem(row('Box'), decks(rows)[0], [...rows.slice(0, -1), on('Prog', deck)], programOf)).toBe(DECK_ERRORS.NO_ROOM);
  });

  it('refuses a Demon, a deck, an unknown item, one that is on a deck, and a deck without slot data', () => {
    const mid = row('Mid');
    const bare = row('Bare');
    const rows = [mid, bare];
    const [first, second] = decks(rows);
    expect(installProblem(row('Imp'), first, rows, programOf)).toBe(DECK_ERRORS.DEMON);
    expect(installProblem(row('Big'), first, rows, programOf)).toBe(DECK_ERRORS.NOT_IN_CATALOG);
    expect(installProblem(row('Lost'), first, rows, programOf)).toBe(DECK_ERRORS.NOT_IN_CATALOG);
    expect(installProblem(on('Prog', bare), first, rows, programOf)).toBe(DECK_ERRORS.ON_A_DECK);
    expect(installProblem(row('Prog'), second, rows, programOf)).toBe(DECK_ERRORS.NO_SLOT_DATA);
    expect(installProblem(row('Prog'), { ...first, usable: false }, rows, programOf)).toBe(DECK_ERRORS.DECK_UNUSABLE);
  });
});

describe('what a jack-in loads', () => {
  it('only finished installs the catalog knows, on this deck, within its slots', () => {
    const deck = row('Small');
    const other = row('Mid');
    const good = [on('Prog', deck), on('Ice', deck)];
    const rows = [deck, other, ...good, on('Prog', deck, { deck_job: { kind: 'install', order: 1 } }), on('Prog', other), on('Imp', other), on('Draft', other), on('Lost', other), row('Prog')];
    const [d, o] = decks(rows);
    expect(loadedRows(rows, d, programOf)).toEqual(good);
    expect(loadedRows(rows, o, programOf).map((r) => r.item_name)).toEqual(['Prog']);
    const over = Array.from({ length: 7 }, () => on('Prog', deck));
    expect(loadedRows([deck, ...over], d, programOf)).toEqual(over.slice(0, 5));
  });
});

describe('picking a deck', () => {
  it('by row id, by name with the equipped one first; without a wish the single equipped or only one', () => {
    const a = row('Mid');
    const b = row('Mid', {}, { equipped: 1 });
    const c = row('Big');
    const all = decks([a, b, c]);
    expect(pickDeck(all, a.id)?.row).toBe(a);
    expect(pickDeck(all, 'Mid')?.row).toBe(b);
    expect(pickDeck(all)?.row).toBe(b);
    expect(pickDeck(decks([a, c]))).toBeUndefined();
    expect(pickDeck(decks([c]))?.row).toBe(c);
    expect(pickDeck(all, 'Nope')).toBeUndefined();
  });

  it('for an arm: a loose deck only', () => {
    const inArm = row('Mid', { in_cyberarm: 'left' });
    expect(pickDeckForArm(decks([inArm]))).toEqual({ error: DECK_ERRORS.ARM_NEEDS_DECK });
    const loose = row('Big');
    expect(pickDeckForArm(decks([inArm, loose]))).toEqual({ row: loose });
    expect(pickDeckForArm(decks([loose, row('Mid')]))).toEqual({ error: DECK_ERRORS.ARM_WHICH_DECK });
  });

  it('a deck in an arm without its option cannot be used', () => {
    const [deck] = decks([row('Mid', { in_cyberarm: 'left' })]);
    expect(deck).toMatchObject({ usable: false, side: 'left', slots: 8 });
  });

  it('a deck in something worn (#865) is found by the option it is in, and named after what holds it', () => {
    const glove = row('Mitt', {}, { item_category: 'weapons' });
    const option = row('Cyberdeck', { worn_in: glove.id }, { item_category: 'cyberware' });
    const deck = row('Mid', { in_option: option.id });
    const rows = [glove, option, deck];
    const [found] = decks(rows);
    expect(found).toMatchObject({ glove: 'Mitt', side: null, slots: 8, usable: false }); // no arm: the glove is not worn
    expect(deckLabel(found)).toBe('Mid (Mitt)');
    expect(installProblem(row('Prog'), found, rows, programOf)).toBe(DECK_ERRORS.GLOVE_UNUSABLE);
    expect(pickDeckForArm(decks(rows))).toEqual({ error: DECK_ERRORS.ARM_NEEDS_DECK });
    expect(deckPlace(deck, rows)).toEqual({ option, host: glove });
    for (const other of [[option, deck], [glove, deck], [glove, { ...option, item_data: '{}' }, deck], [glove, { ...option, item_name: 'Hook' }, deck], [glove, option, { ...deck, item_data: JSON.stringify({ in_option: option.id, in_cyberarm: 'left' }) }]]) {
      expect(deckPlace(other.at(-1)!, other)).toBeNull();
    }
  });
});

it('a job that is not readable is an open install, and jobs come in order', () => {
  const deck = row('Mid');
  const second = on('Prog', deck, { deck_job: { kind: 'uninstall', order: 2 } });
  const first = on('Prog', deck, { deck_job: { kind: 'install', order: 1 } });
  const bad = on('Prog', deck, { deck_job: { kind: 'burn', order: 0 } });
  expect(installOf(bad)).toEqual({ deck: deck.id, job: { kind: 'install', order: 0 } });
  expect(installOf(on('Prog', deck, { deck_job: { kind: 'uninstall', order: 2 ** 53 } }))?.job).toEqual({ kind: 'uninstall', order: 0 });
  expect(deckJobs([second, bad, first]).map((j) => j.row)).toEqual([bad, first, second]);
});

describe('legacyDeckLinks', () => {
  const link = (id: string, data: object | string, over: Partial<LinkRow> = {}): LinkRow =>
    ({ id, item_category: 'programs', item_data: typeof data === 'string' ? data : JSON.stringify(data), equipped: 0, quantity: 1, acquired_at: id, ...over });
  const apply = (rows: LinkRow[]) => {
    let k = 0;
    const { changed, added } = legacyDeckLinks(rows, () => `new${++k}`);
    return [...rows.map((r) => changed.find((c) => c.id === r.id) ?? r), ...added];
  };
  const DECK = { type: 'cyberdeck' };

  it('equipped programs go on the equipped deck, else the oldest; a stack splits; repeating changes nothing', () => {
    const rows = [link('d1', DECK), link('d2', DECK, { equipped: 1 }), link('p', { a: 1 }, { equipped: 1, quantity: 3 }), link('q', {})];
    const after = apply(rows);
    expect(after.map((r) => [r.id, r.equipped, r.quantity, r.item_data])).toEqual([
      ['d1', 0, 1, JSON.stringify(DECK)], ['d2', 1, 1, JSON.stringify(DECK)],
      ['p', 1, 1, '{"a":1,"installed_on":"d2"}'], ['q', 0, 1, '{}'], ['new1', 0, 2, '{"a":1}'],
    ]);
    expect(legacyDeckLinks(after, () => 'x')).toEqual({ changed: [], added: [] });
    expect(apply([link('d', DECK), link('p', { installed_on: 'd' }, { equipped: 1, quantity: 2 })]).map((r) => [r.quantity, r.item_data])).toEqual([[1, JSON.stringify(DECK)], [1, '{"installed_on":"d"}'], [1, '{}']]);
    expect(apply([link('d1', DECK), link('d2', DECK), link('p', {}, { equipped: 1 })])[2].item_data).toBe('{"installed_on":"d1"}');
  });

  it('without a deck, or with a link to one that is gone, a program is on nothing; unreadable data stays as it is', () => {
    expect(apply([link('p', {}, { equipped: 1 })])[0]).toMatchObject({ equipped: 0, item_data: '{}' });
    const gone = link('p', { installed_on: 'old', deck_job: { kind: 'install', order: 1 } }, { equipped: 1 });
    expect(apply([link('d', DECK), gone])[1]).toMatchObject({ equipped: 0, item_data: '{}' });
    expect(apply([link('d', DECK), link('p', { type: 'demon' }, { equipped: 1 })])[1]).toMatchObject({ equipped: 0, item_data: '{"type":"demon"}' });
    const broken = link('p', 'not json', { equipped: 1 });
    expect(apply([link('d', DECK), broken])[1]).toEqual(broken);
  });
});

describe('a worn Bodyweight Suit has room for one 1-slot piece of hardware (#571, Core PDF p.350)', () => {
  const suit = (over: Partial<DeckRow> = {}) => row('Bodyweight Suit', { is_set: true }, { item_category: 'armor', item_key: 'armor:Bodyweight Suit', equipped: 1, ...over });

  it('takes one such piece off the count: not a program, not a bigger piece, and no second one', () => {
    const deck = row('Small');
    const full = [deck, ...Array.from({ length: 5 }, () => on('Prog', deck))];
    const problem = (name: string, rows: DeckRow[]) => installProblem(row(name), decks(rows)[0], rows, programOf);
    expect(problem('Clip', full)).toBe(DECK_ERRORS.NO_ROOM);
    expect(problem('Clip', [...full, suit()])).toBeNull();
    expect(problem('Clip', [...full, suit({ equipped: 0 })])).toBe(DECK_ERRORS.NO_ROOM);
    expect(problem('Clip', [...full, suit({ item_key: 'unpriced:armor:Bodyweight Suit' })])).toBe(DECK_ERRORS.NO_ROOM);
    expect(problem('Prog', [...full, suit()])).toBe(DECK_ERRORS.NO_ROOM);
    expect(problem('Box', [...full.slice(1), deck, suit()])).toBe(DECK_ERRORS.NO_ROOM);
    const filled = [...full, on('Clip', deck), suit()];
    expect(slotsUsed(filled, deck.id, programOf)).toBe(5);
    expect(problem('Clip', filled)).toBe(DECK_ERRORS.NO_ROOM);
  });

  it('without the suit that piece is what is not loaded, wherever it is in the order', () => {
    const deck = row('Small');
    const rows = [deck, on('Clip', deck), ...Array.from({ length: 5 }, () => on('Prog', deck))];
    const names = (list: DeckRow[]) => loadedRows(list, decks(list)[0], programOf).map((r) => r.item_name);
    expect(names(rows)).toEqual(Array(5).fill('Prog'));
    expect(names([...rows, suit()])).toEqual(['Clip', ...Array(5).fill('Prog')]);
  });
});

describe('what a Backup Drive holds (#571)', () => {
  it('is on no deck, cannot be installed as it is, and is listed oldest first', () => {
    const deck = row('Small');
    const drive = on('Box', deck);
    const saved = [row('Prog', { saved_on: drive.id }), row('Prog', { saved_on: drive.id })];
    const rows = [deck, drive, saved[1], saved[0], row('Prog')];
    expect(savedIn(rows, drive.id)).toEqual(saved);
    expect(installProblem(saved[0], decks(rows)[0], rows, programOf)).toBe(DECK_ERRORS.IN_BACKUP);
    expect(slotsUsed(rows, deck.id, programOf)).toBe(2);
    expect(JSON.parse(deckData(saved[0].item_data, { installed_on: 'd' }))).toEqual({ installed_on: 'd' });
    expect(JSON.parse(deckData('{"locked_to":"me","installed_on":"d"}'))).toEqual({ locked_to: 'me' });
  });

  it('a copy takes it along only with a drive that is on its deck, and owns the locks its original owned', () => {
    const [deck, loose] = [row('Small'), row('Box')];
    const drive = on('Box', deck);
    const leaving = on('Box', deck, { deck_job: { kind: 'uninstall', order: 1 } });
    const rows = [deck, loose, drive, leaving];
    const ids = new Map(rows.map((r) => [r.id, `new-${r.id}`]));
    const cloned = (r: DeckRow) => {
      const place = clonedProgram(r, rows, ids, 'me', 'you');
      return place && [place.equipped, JSON.parse(place.item_data)];
    };
    expect(cloned(row('Prog', { saved_on: drive.id }))).toEqual([0, { saved_on: `new-${drive.id}` }]);
    for (const d of [loose, leaving]) expect(cloned(row('Prog', { saved_on: d.id }))).toBeNull();
    expect(cloned(on('Box', deck, { locked_to: 'me' }))).toEqual([1, { installed_on: `new-${deck.id}`, locked_to: 'you' }]);
    expect(cloned(on('Box', deck, { locked_to: 'other' }))).toEqual([1, { installed_on: `new-${deck.id}`, locked_to: 'other' }]);
    expect(cloned(leaving)).toEqual([0, {}]);
  });
});
