// #554 (Core PDF p.117, p.368): extra arms and eyes on a mount, and a Sensor Array's extra slots. Invented [EXAMPLE]
// texts that carry only the pattern the reader looks for; Cyberarm, Cybereye and Cyberaudio Suite are structural names.
import {
  foundationInstances, foundationSlotSummary, makeCyberwareLookup, readCyberware, sidesFor, uninstallBlock, uninstallCascade,
  validateInstall, type CyberwareRowInput,
} from './cyberwareInstall.js';
import { MOUNT_ERRORS, SIDES, isSide, readExtraSlots, readMount, sideShort, sideText } from './cyberwareMounts.js';
import { comesOffWhole } from './quickChange.js';

const ARMS = '[EXAMPLE] The wearer can mount 2 Cyberarms below the others.';
const EYES = '[EXAMPLE] The wearer can mount up to 5 additional Cybereyes on it.';
const EARS = '[EXAMPLE] Whoever wears it can install 5 additional Cyberaudio Options, and it does not take up a Cyberaudio Option Slot.';
const EXTRA = { arms: '[EXAMPLE] Arm Mount', eyes: '[EXAMPLE] Eye Mount', ears: '[EXAMPLE] Array' };
const audio = Array.from({ length: 9 }, (_, i) => ({ name: `[EXAMPLE] Audio ${i}`, type: 'cyberaudio', requires: 'Cyberaudio Suite' }));
const lookup = makeCyberwareLookup([
  { name: 'Cyberarm', type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm' },
  { name: 'Cybereye', type: 'cyberoptics', foundational: true, slots_provided: 3 },
  { name: 'Cyberaudio Suite', type: 'cyberaudio', foundational: true, slots_provided: 3 },
  { name: EXTRA.arms, type: 'borgware', description: ARMS },
  { name: EXTRA.eyes, type: 'borgware', description: EYES },
  { name: EXTRA.ears, type: 'borgware', description: EARS, requires: 'Cyberaudio Suite' },
  { name: '[EXAMPLE] Paired Lens', type: 'cyberoptics', requires: 'Cybereye', paired: true },
  { name: '[EXAMPLE] Lens', type: 'cyberoptics', requires: 'Cybereye' },
  { name: '[EXAMPLE] Claw', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm' },
  { name: '[EXAMPLE] Tool', type: 'cyberlimbs', requires: 'Cyberarm', limb_type: 'arm' },
  { name: 'Quick Change Mount', type: 'cyberlimbs', requires: 'Cyberarm' },
  { name: '[EXAMPLE] Other Array', type: 'borgware', description: EARS, requires: 'Cyberaudio Suite' },
  { name: '[EXAMPLE] Cross', type: 'cyberoptics', requires: 'Cybereye', cross_slots: ['Cyberaudio Suite'] },
  ...audio,
]);

let n = 0;
const row = (id: string, item_name: string, slot: string | null | 'off' = 'off', data: object = {}): CyberwareRowInput => ({
  id, item_name, item_data: JSON.stringify(data), equipped: slot === 'off' ? 0 : 1, slot: slot === 'off' ? null : slot,
  acquired_at: `2026-01-01T00:00:${String(n++ % 60).padStart(2, '0')}.000Z`,
});
const broken = { destroyed: true };
const read = (...rows: CyberwareRowInput[]) => readCyberware(rows, lookup);
const get = (states: ReturnType<typeof read>, id: string) => states.find((s) => s.id === id)!;
const arms = () => [row('l', 'Cyberarm', 'left'), row('r', 'Cyberarm', 'right')];
const eyes = () => [row('el', 'Cybereye', 'left'), row('er', 'Cybereye', 'right')];
beforeEach(() => { n = 0; });

describe('the readers', () => {
  it('reads what a piece adds from its text, and nothing from other wording', () => {
    expect(readMount(ARMS)).toEqual({ foundation: 'Cyberarm', sides: ['lower-left', 'lower-right'] });
    expect(readMount(EYES)?.sides).toHaveLength(5);
    expect(readMount('You can mount 9 Cyberarms.')?.sides).toHaveLength(2); // no more places than there are
    for (const text of [undefined, 5, 'You can mount 0 Cyberarms.', 'You can mount 2 Cyberlegs.', 'Two Cyberarms fit.']) {
      expect(readMount(text)).toBeUndefined();
    }
    expect(readExtraSlots(EARS)).toEqual({ count: 5, kind: 'cyberaudio', free: true });
    expect(readExtraSlots('You can install 2 additional Cyberaudio Options.')).toEqual({ count: 2, kind: 'cyberaudio', free: false });
    expect(readExtraSlots('You can install 40 additional Cyberaudio Options.')).toBeUndefined();
    expect(readExtraSlots('It has more slots.')).toBeUndefined();
  });

  it('a slot is one of the known places; labels are plain words', () => {
    expect(SIDES.every(isSide)).toBe(true);
    expect(isSide('mount-6')).toBe(false);
    expect(isSide('__proto__')).toBe(false);
    expect([sideText('lower-left'), sideShort('left'), sideShort('mount-3')]).toEqual(['lower left', 'L', 'mount 3']);
  });
});

describe('a mount', () => {
  it('without one there are two arms, and a third is refused anywhere', () => {
    const s = read(...arms(), row('x', 'Cyberarm'));
    expect(sidesFor(s, 'Cyberarm')).toEqual(['left', 'right']);
    expect(validateInstall(s, 'x', 'lower-left')).toEqual({ ok: false, reason: 'mount_missing' });
    expect(validateInstall(s, 'x', 'left').ok).toBe(false);
  });

  it('with one there are four places, and a fifth arm has none', () => {
    const s = read(row('m', EXTRA.arms, null), ...arms(), row('ll', 'Cyberarm', 'lower-left'), row('x', 'Cyberarm'));
    expect(sidesFor(s, 'Cyberarm')).toEqual(['left', 'right', 'lower-left', 'lower-right']);
    expect(sidesFor(s, 'Cybereye')).toEqual(['left', 'right']);
    expect(get(s, 'll')).toMatchObject({ working: true, carrierId: 'm' });
    expect(validateInstall(s, 'x', 'lower-left')).toEqual({ ok: false, reason: 'side_taken' });
    expect(validateInstall(s, 'x', 'lower-right')).toMatchObject({ ok: true, side: 'lower-right' });
    expect(foundationSlotSummary(s, 'Cyberarm', lookup).map((e) => e.side)).toEqual(['left', 'right', 'lower-left', 'lower-right']);
    const full = read(row('m', EXTRA.arms, null), ...arms(), row('ll', 'Cyberarm', 'lower-left'), row('lr', 'Cyberarm', 'lower-right'), row('x', 'Cyberarm'));
    expect(full.filter((f) => f.working)).toHaveLength(5);
    expect(SIDES.some((side) => validateInstall(full, 'x', side).ok)).toBe(false);
  });

  it('carries the third Cybereye, up to five beside the natural two', () => {
    expect(validateInstall(read(...eyes(), row('x', 'Cybereye')), 'x', 'mount-1')).toEqual({ ok: false, reason: 'mount_missing' });
    const five = [1, 2, 3, 4, 5].map((i) => row(`e${i}`, 'Cybereye', `mount-${i}`));
    const s = read(row('m', EXTRA.eyes, null), ...eyes(), ...five.slice(0, 4), row('x', 'Cybereye'));
    expect(validateInstall(s, 'x', 'mount-5').ok).toBe(true);
    const full = read(row('m', EXTRA.eyes, null), ...eyes(), ...five, row('x', 'Cybereye'));
    expect(full.filter((f) => f.working)).toHaveLength(8);
    expect(SIDES.some((side) => validateInstall(full, 'x', side).ok)).toBe(false);
  });

  it('is there once, and a natural eye is not needed for one on the mount', () => {
    const s = read(row('m', EXTRA.eyes, null), row('m2', EXTRA.eyes), row('x', 'Cybereye'));
    expect(validateInstall(s, 'm2').ok).toBe(false);
    expect(validateInstall(s, 'x', 'mount-2').ok).toBe(true);
  });

  it('is found also when the arm was bought first', () => {
    const s = read(row('ll', 'Cyberarm', 'lower-left'), row('m', EXTRA.arms, null));
    expect(get(s, 'll').working).toBe(true);
  });

  it('stays in while something is on it', () => {
    const s = read(row('m', EXTRA.arms, null), row('l', 'Cyberarm', 'left'), row('ll', 'Cyberarm', 'lower-left'));
    expect(uninstallBlock(s, 'm')).toBe(MOUNT_ERRORS.IN_USE);
    expect(uninstallBlock(s, 'll')).toBeNull();
    expect(uninstallBlock(read(row('m', EXTRA.arms, null), ...arms()), 'm')).toBeNull();
  });

  it('destroyed: what is on it does not work, and takes nothing new', () => {
    const s = read(row('m', EXTRA.arms, null, broken), row('l', 'Cyberarm', 'left'), row('ll', 'Cyberarm', 'lower-left'),
      row('t', '[EXAMPLE] Tool', 'lower-left'), row('x', 'Cyberarm'), row('t2', '[EXAMPLE] Tool'));
    expect([get(s, 'l').working, get(s, 'll').working, get(s, 't').working]).toEqual([true, false, false]);
    expect(get(s, 'll').inactiveReason).toBe('parent_not_working');
    expect(validateInstall(s, 'x', 'lower-right')).toEqual({ ok: false, reason: 'parent_destroyed' });
    expect(validateInstall(s, 't2', 'lower-left')).toEqual({ ok: false, reason: 'parent_destroyed' });
    expect(uninstallBlock(s, 'm')).toBe(MOUNT_ERRORS.IN_USE);
  });

  it('gives no natural limb: a piece for one needs the arm on the mount', () => {
    const bare = read(row('m', EXTRA.arms, null), row('c', '[EXAMPLE] Claw'));
    expect(validateInstall(bare, 'c', 'lower-left')).toEqual({ ok: false, reason: 'parent_missing' });
    expect(validateInstall(bare, 'c', 'left').ok).toBe(true);
    expect(validateInstall(read(row('m', EXTRA.arms, null), row('ll', 'Cyberarm', 'lower-left'), row('c', '[EXAMPLE] Claw')), 'c', 'lower-left').ok).toBe(true);
    expect(get(read(row('m', EXTRA.arms, null), row('c', '[EXAMPLE] Claw', 'lower-left')), 'c').working).toBe(false);
  });
});

describe('a paired option', () => {
  const PAIR = '[EXAMPLE] Paired Lens';
  it('works in any two eyes, but not twice in one', () => {
    const s = read(row('m', EXTRA.eyes, null), row('e1', 'Cybereye', 'mount-1'), row('e2', 'Cybereye', 'mount-2'), row('p1', PAIR, 'mount-1'), row('p2', PAIR));
    expect(get(s, 'p1').inactiveReason).toBe('needs_pair');
    expect(validateInstall(s, 'p2', 'mount-1').ok).toBe(false);
    expect(validateInstall(s, 'p2', 'mount-2').ok).toBe(true);
    const both = read(row('m', EXTRA.eyes, null), row('e1', 'Cybereye', 'mount-1'), row('e2', 'Cybereye', 'mount-2'), row('p1', PAIR, 'mount-1'), row('p2', PAIR, 'mount-2'));
    expect([get(both, 'p1').working, get(both, 'p2').working]).toEqual([true, true]);
  });

  it('needs two eyes to start with, and a partner whose mount works', () => {
    expect(validateInstall(read(row('e', 'Cybereye', 'left'), row('p', PAIR)), 'p', 'left')).toEqual({ ok: false, reason: 'pair_needs_two' });
    const s = read(row('m', EXTRA.eyes, null, broken), row('e', 'Cybereye', 'left'), row('e1', 'Cybereye', 'mount-1'), row('p1', PAIR, 'left'), row('p2', PAIR, 'mount-1'));
    expect([get(s, 'p1').working, get(s, 'p2').working]).toEqual([false, false]);
  });
});

describe('an array', () => {
  const suite = () => row('s', 'Cyberaudio Suite', null);
  const opts = (count: number) => audio.slice(0, count).map((o, i) => row(`o${i}`, o.name, null));
  const inst = (s: ReturnType<typeof read>) => foundationInstances(s).find((i) => i.name === 'Cyberaudio Suite')!;

  it('goes into a full suite without a slot and adds its own', () => {
    const s = read(suite(), ...opts(3), row('a', EXTRA.ears), row('x', audio[3].name));
    expect(validateInstall(s, 'x').ok).toBe(false);
    expect(validateInstall(s, 'a').ok).toBe(true);
    const more = read(suite(), ...opts(8), row('a', EXTRA.ears, null), row('x', audio[8].name));
    expect(inst(more)).toMatchObject({ capacity: 8, used: 8, free: 0 });
    expect(more.filter((m) => m.working)).toHaveLength(10);
    expect(validateInstall(more, 'x')).toEqual({ ok: false, reason: 'no_free_slots' });
  });

  it('needs the suite, once', () => {
    expect(validateInstall(read(row('a', EXTRA.ears)), 'a')).toEqual({ ok: false, reason: 'parent_missing' });
    expect(validateInstall(read(suite(), row('a', EXTRA.ears, null), row('b', EXTRA.ears)), 'b').ok).toBe(false);
  });

  it('is the only piece of its kind in the suite, whatever it is called', () => {
    expect(validateInstall(read(suite(), row('a', EXTRA.ears, null), row('b', '[EXAMPLE] Other Array')), 'b')).toEqual({ ok: false, reason: 'duplicate_in_parent' });
    const s = read(suite(), row('a', EXTRA.ears, null), row('b', '[EXAMPLE] Other Array', null), ...opts(9));
    expect(get(s, 'b').inactiveReason).toBe('invalid_placement');
    expect(inst(s)).toMatchObject({ capacity: 8, used: 8 });
  });

  it('a cross slot in the extra slots goes down with it', () => {
    const rows = (data: object) => read(suite(), row('e', 'Cybereye', 'left'), ...opts(3), row('a', EXTRA.ears, null, data), row('c', '[EXAMPLE] Cross', 'left'));
    expect(get(rows({}), 'c')).toMatchObject({ working: true, carrierId: 'a' });
    expect(get(rows(broken), 'c').working).toBe(false);
  });

  it('stays in while its slots are used', () => {
    expect(uninstallBlock(read(suite(), ...opts(3), row('a', EXTRA.ears, null)), 'a')).toBeNull();
    const s = read(suite(), ...opts(4), row('a', EXTRA.ears, null));
    expect(uninstallBlock(s, 'a')).toBe(MOUNT_ERRORS.SLOTS_IN_USE);
    expect(uninstallBlock(s, 's')).toBeNull(); // the suite itself comes out with everything in it
    expect(uninstallCascade(s, 's')).toHaveLength(6);
  });

  it('destroyed: only what is beyond the suite\'s own slots stops, and there is no room for more', () => {
    const s = read(suite(), ...opts(4), row('a', EXTRA.ears, null, broken), row('x', audio[5].name));
    expect(['o0', 'o1', 'o2', 'o3'].map((id) => get(s, id).working)).toEqual([true, true, true, false]);
    expect(get(s, 'o3').carrierId).toBe('a');
    expect(validateInstall(s, 'x').ok).toBe(false);
    expect(uninstallBlock(s, 'a')).toBe(MOUNT_ERRORS.SLOTS_IN_USE);
  });
});

it('an arm on a Quick Change Mount comes off an extra place whole too', () => {
  const s = read(row('m', EXTRA.arms, null), row('ll', 'Cyberarm', 'lower-left'), row('q', 'Quick Change Mount', 'lower-left'), row('t', '[EXAMPLE] Tool', 'lower-left'));
  expect(comesOffWhole(s, 'll')).toBe(true);
});
