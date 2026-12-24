// #571: what cyberdeck hardware does is read from the catalog's text; other wording is no effect. Invented [EXAMPLE] text.
import { describe, it, expect } from 'vitest';
import { ACCESS_RANGE_M, accessRangeM, foreignLocks, hardwareNotes, pieceThat, readHardware, savedOnDeck } from './hardware';
import { SYN_HARDWARE, SYN_PROGRAM_HARDWARE } from '../data/__fixtures__/syntheticCatalog';
import type { DeckRow } from './deck';
import type { NetrunnerProgram } from '../types/gamedata';

const as = (row: object) => row as unknown as NetrunnerProgram;
const box = (effect: string, over: object = {}) => as({ ...SYN_PROGRAM_HARDWARE, effect, ...over });
const CATALOG = new Map(Object.values(SYN_HARDWARE).map((h) => [h.name, as(h)]));
const lookup = (name: string) => CATALOG.get(name);

describe('readHardware', () => {
  it.each([
    ['drive', { saves: true }], ['lock', { lockDv: 14 }], ['hardened', { hardened: true }],
    ['insulated', { insulated: true }], ['barrier', { stays: true }], ['range', { rangeM: 11 }],
  ] as const)('%s', (key, effect) => {
    expect(readHardware(as(SYN_HARDWARE[key]))).toEqual(effect);
    expect(hardwareNotes(as(SYN_HARDWARE[key]))).toHaveLength(1);
  });

  it('other ways to print the same', () => {
    expect(readHardware(box('It "saves" Non-Black ICE Attacker or Booster Programs that are destroyed'))).toEqual({ saves: true });
    expect(readHardware(box('It cannot be rendered temporarily disabled or destroyed by EMP effects'))).toEqual({ hardened: true });
    expect(readHardware(box('Is immune to any Program Effect that force the Netrunner to Jack Out, safely or not'))).toEqual({ stays: true });
    expect(readHardware(box('A lock. Whoever is locked out can try a DV9 Electronics/Security Tech Check'))).toEqual({ lockDv: 9 });
    expect(readHardware(box('Bigger antenna', { notes: 'works with an access point from up to 12 metres away' }))).toEqual({ rangeM: 12 });
  });

  it('nothing for other wording, another type, an example row or no row', () => {
    expect(readHardware(as(SYN_PROGRAM_HARDWARE))).toEqual({});
    expect(readHardware(box('Reaches an access point 3m away'))).toEqual({}); // less than without it
    expect(readHardware(box('It is on fire'))).toEqual({});
    expect(readHardware(as({ ...SYN_HARDWARE.drive, type: 'defender' }))).toEqual({});
    expect(readHardware(as({ ...SYN_HARDWARE.drive, source: 'template' }))).toEqual({});
    expect(readHardware(undefined)).toEqual({});
  });

  it('hostile text stays fast', () => {
    const start = performance.now();
    for (const t of ['locked DV ', 'saves non-black ice ', 'access point ', 'cannot be ', 'immune to ']) readHardware(box(t.repeat(20000)));
    expect(performance.now() - start).toBeLessThan(500);
  });
});

it('the pieces of a deck: which one does something, and the longest range', () => {
  const pieces = [SYN_HARDWARE.insulated, SYN_HARDWARE.range];
  expect(pieceThat(pieces, 'insulated', lookup)).toBe(SYN_HARDWARE.insulated);
  expect(pieceThat(pieces, 'saves', lookup)).toBeUndefined();
  expect(accessRangeM(pieces, lookup)).toBe(11);
  expect(accessRangeM([], lookup)).toBe(ACCESS_RANGE_M);
  expect(accessRangeM(undefined, lookup)).toBe(ACCESS_RANGE_M);
});

describe('installed pieces', () => {
  const row = (id: string, name: string, data: object): DeckRow =>
    ({ id, item_name: name, item_key: `programs:${name}`, item_category: 'programs', item_data: JSON.stringify(data), equipped: 'installed_on' in data ? 1 : 0, slot: null, acquired_at: id });
  const programOf = (r: DeckRow) => lookup(r.item_name);
  const at = (over: object = {}) => ({ installed_on: 'd', ...over });

  it('a lock keeps out everybody but its owner; without an owner, or before its hour is over, nobody', () => {
    const lock = (over: object) => foreignLocks([row('l', SYN_HARDWARE.lock.name, at(over))], 'd', 'me', programOf).length;
    expect([{ locked_to: 'other' }, { locked_to: 'me' }, {}, { locked_to: 'other', deck_job: { kind: 'install', order: 1 } }].map(lock)).toEqual([1, 0, 0, 0]);
    expect(foreignLocks([row('l', SYN_HARDWARE.lock.name, at({ locked_to: 'other' }))], 'elsewhere', 'me', programOf)).toEqual([]);
  });

  it('what a drive holds is reachable while the drive is on the deck', () => {
    const held = row('p', 'Anything', { saved_on: 'v' });
    expect(savedOnDeck([row('v', SYN_HARDWARE.drive.name, at()), held], 'd', programOf)).toEqual([held]);
    expect(savedOnDeck([row('v', SYN_HARDWARE.drive.name, {}), held], 'd', programOf)).toEqual([]);
    expect(savedOnDeck([row('v', SYN_HARDWARE.lock.name, at()), held], 'd', programOf)).toEqual([]);
  });
});
