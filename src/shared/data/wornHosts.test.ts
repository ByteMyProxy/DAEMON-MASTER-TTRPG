// #609 (Core PDF p.348, p.355): options in a glove and in glasses. Invented [EXAMPLE] names, texts and numbers; the foundations are structural names.
import { describe, it, expect } from 'vitest';
import { makeCyberwareLookup, readCyberware, wornInstallError, validateInstall, foundationInstances, installCandidates, type CyberwareRowInput } from './cyberwareInstall.js';
import { WORN_ERRORS, hostOf, hostProblem, usedIn } from './wornHosts.js';

const arm = (name: string, more: object = {}) => ({ name: `[EXAMPLE] ${name}`, type: 'cyberlimbs', requires: 'Cyberarm', limb_type: 'arm', ...more });
const eye = (name: string, more: object = {}) => ({ name: `[EXAMPLE] ${name}`, type: 'cyberoptics', requires: 'Cybereye', ...more });
const lookup = makeCyberwareLookup([
  { name: 'Cyberarm', type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm' },
  { name: 'Cyberleg', type: 'cyberlimbs', foundational: true, slots_provided: 3, limb_type: 'leg' },
  { name: 'Cybereye', type: 'cyberoptics', foundational: true, slots_provided: 3 },
  { name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 1 },
  { name: 'Standard Hand', type: 'cyberlimbs', limb_type: 'arm', meat_limb: true }, { name: 'Quick Change Mount', type: 'cyberlimbs', requires: 'Cyberarm', limb_type: 'arm' },
  { name: 'Cyberdeck', type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 3, limb_type: 'arm' },
  arm('Tool', { slot_cost: 2 }), arm('Claw', { requires: undefined, meat_limb: true }), arm('Grip', { requires: 'Neural Link' }),
  arm('Toe', { requires: 'Cyberleg', limb_type: 'leg' }), arm('Shield Plate', { requires: 'Cyberarm or Cyberleg', limb_type: 'both', description: 'The cyberlimb and its installed options cannot be rendered inoperable by EMP.' }),
  arm('Strong', { requires: 'Cyberarm and BODY 8' }), arm('Partner', { requires: 'Cyberarm and [EXAMPLE] Tool' }), arm('Riddle', { requires: 'Cyberarm and [EXAMPLE] Nobody knows' }),
  eye('Lens'), eye('Pair', { paired: true, requires: 'two Cybereyes', slot_cost: 2 }),
]);
let n = 0;
type Put = { on?: string; data?: object; category?: string };
/** `on`: the value of the slot column of an equipped row. */
const row = (id: string, name: string, { on, data = {}, category }: Put = {}): CyberwareRowInput => ({
  id, item_name: name.startsWith('!') ? name.slice(1) : `[EXAMPLE] ${name}`, item_data: JSON.stringify(data), equipped: on === undefined ? 0 : 1, slot: on || null,
  acquired_at: `2026-01-01T00:00:${String(n++ % 60).padStart(2, '0')}.000Z`, ...(category ? { item_category: category } : {}),
});
const glove = (on?: string, data?: object, id = 'g') => row(id, 'Glove', { on, data, category: 'weapons' });
const glasses = (worn: boolean, id = 's', data?: object) => row(id, 'Glasses', { on: worn ? '' : undefined, data, category: 'gear' });
const inside = (id: string, name: string, host = 'g', data: object = {}) => row(id, name, { data: { ...data, worn_in: host } });
const read = (...rows: CyberwareRowInput[]) => { const states = readCyberware(rows, lookup); return (id: string) => states.find((s) => s.id === id)!; };
const why = (s: { working: boolean; inactiveReason?: string }) => (s.working ? 'works' : s.inactiveReason);

describe('hostOf', () => {
  it('reads what an item holds from its catalog row', () => {
    expect(hostOf('weapons', { type: 'exotic', exotic_rules: { option_slots: 5 } })).toEqual({ kind: 'arm', slots: 5 });
    expect(hostOf('gear', { description: 'Contains seven option slots for Cybereye options.' })).toEqual({ kind: 'eye', slots: 7 });
    expect(hostOf('gear', { description: 'Has 7 slots for Cyberoptic Options.' })).toEqual({ kind: 'eye', slots: 7 });
  });
  it.each([['gear', undefined], ['gear', { description: 'Glasses.' }], ['gear', { description: 'Contains 99 option slots for Cybereye options.' }], ['gear', { description: 'Contains many option slots for Cybereye options.' }],
    ['weapons', { type: 'exotic' }], ['weapons', { type: 'ranged', exotic_rules: { option_slots: 5 } }], ['armor', { description: 'Contains two option slots for Cybereye options.' }]])('%s %j holds nothing', (category, item) => {
    expect(hostOf(category, item)).toBeNull();
  });
});

describe('what works', () => {
  it('only while the item is worn, and never counts as installed', () => {
    const on = read(glove('left'), inside('t', 'Tool'));
    expect(on('t')).toMatchObject({ working: true, installed: false, wornIn: 'g', side: 'left', parentKey: 'worn:g' });
    expect(why(read(glove(), inside('t', 'Tool'))('t'))).toBe('not_worn');
    expect(why(read(glove(''), inside('t', 'Tool'))('t'))).toBe('not_worn'); // no arm given
    expect(why(read(glove('left', { shorted: {} }), inside('t', 'Tool'))('t'))).toBe('not_worn');
    for (const [flag, reason] of [['destroyed', 'destroyed'], ['shorted', 'shorted']]) expect(why(read(glove('left'), inside('t', 'Tool', 'g', { [flag]: flag === 'shorted' ? {} : true }))('t'))).toBe(reason);
  });

  it('a link to an item that is gone counts as none, and a piece in the body is in the body', () => {
    expect(read(inside('t', 'Tool'))('t')).toMatchObject({ working: false, installed: false });
    expect(read(inside('t', 'Tool'))('t').wornIn).toBeUndefined();
    const t = read(glove('right'), row('a', '!Cyberarm', { on: 'left' }), row('t', 'Tool', { on: 'left', data: { worn_in: 'g' } }))('t');
    expect(t).toMatchObject({ working: true, installed: true, side: 'left' });
    expect(t.wornIn).toBeUndefined();
  });

  it('options in the arm under a glove are out, the arm itself and the other one are not', () => {
    const s = read(row('a', '!Cyberarm', { on: 'left' }), row('t', 'Tool', { on: 'left' }), row('c', 'Claw', { on: 'right' }), row('b', '!Cyberarm', { on: 'right' }), glove('left'));
    expect([why(s('a')), why(s('t')), why(s('b')), why(s('c'))]).toEqual(['works', 'covered', 'works', 'works']);
    expect(why(read(row('c', 'Claw', { on: 'right' }), glove('right', { shorted: {} }))('c'))).toBe('covered'); // in the arm of flesh, glove out of order
  });

  it('a glove works over an arm that does not', () => {
    expect(why(read(row('a', '!Cyberarm', { on: 'left', data: { destroyed: true } }), glove('left'), inside('t', 'Tool'))('t'))).toBe('works');
  });

  it('a shielding in the glove keeps an EMP from everything in it, and only that', () => {
    const s = read(glove('left'), inside('p', 'Shield Plate'), inside('t', 'Tool', 'g', { shorted: {} }), row('a', '!Cyberarm', { on: 'left' }), glove('right', {}, 'g2'), inside('u', 'Claw', 'g2', { shorted: {} }));
    expect([s('t').shielded, why(s('t')), s('a').shielded, why(s('u'))]).toEqual([true, 'works', false, 'shorted']);
    expect(why(read(glove('left'), inside('p', 'Shield Plate', 'g', { destroyed: true }), inside('t', 'Tool', 'g', { shorted: {} }))('t'))).toBe('shorted');
  });

  it('one glove per arm and one pair of glasses count, the older ones', () => {
    const s = read(glove('left'), glove('left', {}, 'g2'), inside('t', 'Tool'), inside('u', 'Tool', 'g2'), glasses(true), glasses(true, 's2'), inside('l', 'Lens', 's'), inside('m', 'Lens', 's2'));
    expect(['t', 'u', 'l', 'm'].map((id) => why(s(id)))).toEqual(['works', 'not_worn', 'works', 'not_worn']);
    expect(why(read(glasses(true, 's0'), glasses(true), inside('l', 'Lens', 's'))('l'))).toBe('works'); // empty ones do not count
  });

  it('a pair in glasses is one piece and needs no eyes', () => {
    expect(why(read(glasses(true), inside('p', 'Pair', 's'))('p'))).toBe('works');
  });

  it('a Neural Link is still asked for, and the body has its slots first', () => {
    const link = row('k', '!Neural Link', { on: '' });
    expect(why(read(glove('left'), inside('t', 'Grip'))('t'))).toBe('cross_slot_missing');
    expect(why(read(link, glove('left'), inside('t', 'Grip'))('t'))).toBe('works');
    const s = read(glove('left'), inside('t', 'Grip'), link, row('a', '!Cyberarm', { on: 'right' }), row('u', 'Grip', { on: 'right' }));
    expect([why(s('u')), why(s('t'))]).toEqual(['works', 'cross_slot_missing']);
  });

  it('takes no slots of the body, and is not put in there as well', () => {
    const states = readCyberware([row('a', '!Cyberarm', { on: 'left' }), glove('right'), inside('t', 'Tool')], lookup);
    expect(foundationInstances(states).map((i) => i.used)).toEqual([0]);
    expect(validateInstall(states, 't', 'left')).toEqual({ ok: false, reason: 'in_worn_item' });
    expect(installCandidates(states, { parentName: 'Cyberarm', side: 'left' })).toEqual([]);
  });
});

describe('hostProblem', () => {
  const problem = (kind: 'arm' | 'eye', slots: number, piece: CyberwareRowInput, ...hosted: CyberwareRowInput[]) => {
    const states = readCyberware([piece, ...hosted, glove('left'), glasses(true)], lookup);
    return hostProblem({ kind, slots }, states.find((s) => s.id === piece.id)!, states.filter((s) => s.id !== piece.id && s.wornIn !== undefined), lookup);
  };
  it('takes options of an arm or an eye while there is room', () => {
    expect(problem('arm', 2, row('x', 'Tool'))).toBeNull();
    expect(problem('arm', 1, row('x', 'Claw'))).toBeNull();
    expect(problem('arm', 1, row('x', 'Shield Plate'))).toBeNull();
    expect(problem('eye', 2, row('x', 'Pair'))).toBeNull();
    expect(problem('arm', 3, row('x', 'Claw'), inside('t', 'Tool'))).toBeNull();
    expect(problem('arm', 2, row('x', 'Claw'), inside('t', 'Tool', 'g', { destroyed: true }))).toBe(WORN_ERRORS.NO_ROOM);
  });
  it.each([
    ['arm', row('x', 'Lens'), 'NO_OPTION'], ['eye', row('x', 'Tool'), 'NO_OPTION'], ['arm', row('x', 'Toe'), 'NO_OPTION'], ['arm', row('x', '!Cyberarm'), 'NO_OPTION'], ['arm', row('x', '!Standard Hand'), 'NO_OPTION'],
    ['arm', row('x', '!Quick Change Mount'), 'NO_OPTION'], ['arm', row('x', '!Cyberdeck'), 'DECK'], ['arm', row('x', 'Tool', { data: { destroyed: true } }), 'DESTROYED'],
    ['arm', row('x', 'Claw', { on: 'left' }), 'IN_BODY'], ['arm', inside('x', 'Tool', 'g'), 'IN_ANOTHER'],
  ] as const)('%s refuses %j', (kind, piece, error) => expect(problem(kind, 9, piece)).toBe(WORN_ERRORS[error]));
  it('never a chip, whatever its row says it goes into: its Humanity Loss would count as paid', () => {
    const look = makeCyberwareLookup([
      { name: 'Cyberarm', type: 'cyberlimbs', foundational: true, slots_provided: 4 }, { name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 5 },
      { name: 'Chipware Socket', type: 'neuralware', requires: 'Neural Link', chipware_socket: true },
      arm('Palm Chip', { type: 'neuralware', limb_type: undefined, chipware: true }), arm('Wrist Jack', { requires: 'Chipware Socket', meat_limb: true }), arm('Claw', { requires: undefined, meat_limb: true }),
    ]);
    const into = (name: string) => hostProblem({ kind: 'arm', slots: 3 }, readCyberware([row('x', name)], look)[0], [], look);
    expect([into('Palm Chip'), into('Wrist Jack'), into('Claw')]).toEqual([WORN_ERRORS.NO_OPTION, WORN_ERRORS.NO_OPTION, null]);
  });
  it('never the same piece twice', () => expect(problem('arm', 9, row('x', 'Tool'), inside('t', 'Tool'))).toBe(WORN_ERRORS.TWICE));
  it('usedIn counts printed slots', () => expect(usedIn(readCyberware([glove(), inside('t', 'Tool'), inside('u', 'Claw')], lookup).filter((s) => s.wornIn))).toBe(3));
});

describe('wornInstallError', () => {
  const error = (name: string, stats: object, ...rows: CyberwareRowInput[]) => {
    const states = readCyberware([row('x', name), ...rows, glove('left')], lookup);
    return wornInstallError(states, states.find((s) => s.id === 'x')!, stats);
  };
  it('asks for everything but the limb', () => {
    expect(error('Tool', {})).toBeUndefined();
    expect([error('Strong', {}), error('Strong', { BODY: 7 }), error('Strong', { BODY: 8 })]).toEqual(['stat_unknown', 'stat_too_low', undefined]);
    expect(error('Riddle', {})).toBe('requirement_unreadable');
    expect(error('Partner', {})).toBe('requirement_missing');
    expect(error('Partner', {}, row('a', '!Cyberarm', { on: 'right' }), row('t', 'Tool', { on: 'right' }))).toBeUndefined();
    const link = row('k', '!Neural Link', { on: '' });
    expect([error('Grip', {}), error('Grip', {}, link), error('Grip', {}, link, inside('u', 'Grip'))]).toEqual(['cross_slot_missing', undefined, 'cross_slot_missing']);
  });
});
