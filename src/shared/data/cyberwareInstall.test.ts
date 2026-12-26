// Issue #288 (plan: .omc/02_plans/issue-288.md, Phase 1).
// Fixture rules are literal objects copied from base cyberware.json; the catalog, GameDataLoader and
// FOUNDATION_SLOTS are never imported, so expected values do not come from the code under test.
import {
  foundationInstances,
  foundationSlotSummary,
  installCandidates,
  isSeededCyberwareShape,
  makeCyberwareLookup,
  readCyberware,
  seededInstallColumns,
  uninstallCascade,
  validateInstall,
  type CyberwareRowInput,
} from './cyberwareInstall.js';

const T0 = '2026-01-01T00:00:00.000Z';

const CATALOG = [
  { name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 },
  { name: 'Virtuality', requires: 'Cybereye', paired: true },
  { name: 'Low Light/IR/UV', requires: 'Cybereye', paired: true, slot_cost: 2 },
  { name: 'TeleOptics', requires: 'Cybereye' },
  { name: 'Low Light', requires: 'Cybereye' },
  { name: 'Neural Link', foundational: true, slots_provided: 5 },
  { name: 'Cyberarm', foundational: true, slots_provided: 4, max_per_character: 2 },
  { name: 'Subdermal Grip', type: 'cyberlimbs', requires: 'Neural Link', meat_limb: true, limb_type: 'arm' },
  { name: 'Chipware Socket', chipware_socket: true, slot_cost: 0 },
  { name: 'Pain Editor', requires: 'Chipware Socket' },
];
const lookup = makeCyberwareLookup(CATALOG);

function row(
  id: string,
  item_name: string,
  equipped: 0 | 1,
  slot: string | null,
  extra: { acquired_at?: string; item_data?: string | null } = {},
): CyberwareRowInput {
  return { id, item_name, item_data: extra.item_data ?? null, equipped, slot, acquired_at: extra.acquired_at ?? T0 };
}

function byId(states: ReturnType<typeof readCyberware>, id: string) {
  const s = states.find(x => x.id === id);
  if (!s) throw new Error(`no state ${id}`);
  return s;
}

describe('cyberwareInstall: reported symptoms (regressions)', () => {
  it('an owned, uninstalled Virtuality is an install candidate for an installed left Cybereye', () => {
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left'), row('virt', 'Virtuality', 0, null)], lookup);
    expect(installCandidates(states, { parentName: 'Cybereye', side: 'left' }).map(s => s.name)).toEqual(['Virtuality']);
  });

  it('a market Cybereye on the left nests a Virtuality installed on the left', () => {
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left'), row('virt', 'Virtuality', 1, 'left')], lookup);
    const inst = foundationInstances(states).find(f => f.key === 'Cybereye:left');
    expect(inst).toBeDefined();
    expect(inst!.children.map(c => c.name)).toEqual(['Virtuality']);
    expect(inst!.used).toBe(1);
    expect(inst!.free).toBe(2);
  });
});

describe('cyberwareInstall: sides and slots', () => {
  it('left-only Cybereye: an option on the right is rejected', () => {
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left'), row('virt', 'Virtuality', 0, null)], lookup);
    expect(validateInstall(states, 'virt', 'right')).toEqual({ ok: false, reason: 'parent_missing' });
  });

  it('right-only Cybereye: instance key is Cybereye:right', () => {
    const states = readCyberware([row('eye-r', 'Cybereye', 1, 'right')], lookup);
    expect(foundationInstances(states).map(f => f.key)).toEqual(['Cybereye:right']);
  });

  it('sided foundation needs a free side', () => {
    const states = readCyberware([row('eye-a', 'Cybereye', 1, 'left'), row('eye-b', 'Cybereye', 0, null)], lookup);
    expect(validateInstall(states, 'eye-b', 'left')).toEqual({ ok: false, reason: 'side_taken' });
    expect(validateInstall(states, 'eye-b', undefined)).toEqual({ ok: false, reason: 'side_required' });
  });

  it('slot overflow: two Low Light/IR/UV (2 each) do not fit one Cybereye (3)', () => {
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('ll-a', 'Low Light/IR/UV', 1, 'left'),
      row('ll-b', 'Low Light/IR/UV', 0, null),
    ], lookup);
    expect(validateInstall(states, 'll-b', 'left')).toEqual({ ok: false, reason: 'no_free_slots' });
  });

  it('max_per_character: a third Cybereye is rejected', () => {
    const states = readCyberware([
      row('eye-a', 'Cybereye', 1, 'left'),
      row('eye-b', 'Cybereye', 1, 'right'),
      row('eye-c', 'Cybereye', 0, null),
    ], lookup);
    expect(validateInstall(states, 'eye-c', 'left')).toEqual({ ok: false, reason: 'max_per_character' });
  });

  it('cross_slots: Subdermal Grip needs an installed Neural Link with a free slot', () => {
    const noLink = readCyberware([row('arm-l', 'Cyberarm', 1, 'left'), row('grip', 'Subdermal Grip', 0, null)], lookup);
    expect(validateInstall(noLink, 'grip', 'left')).toEqual({ ok: false, reason: 'cross_slot_missing' });

    const withLink = readCyberware([
      row('arm-l', 'Cyberarm', 1, 'left'),
      row('link', 'Neural Link', 1, null),
      row('grip', 'Subdermal Grip', 0, null),
    ], lookup);
    expect(foundationInstances(withLink).find(f => f.key === 'Neural Link')!.used).toBe(0);
    // #477: a cyberlimb placement reports its host (the server writes it to item_data.installed_in).
    expect(validateInstall(withLink, 'grip', 'left')).toEqual({ ok: true, side: 'left', host: 'Cyberarm' });

    const after = readCyberware([
      row('arm-l', 'Cyberarm', 1, 'left'),
      row('link', 'Neural Link', 1, null),
      row('grip', 'Subdermal Grip', 1, 'left'),
    ], lookup);
    expect(foundationInstances(after).find(f => f.key === 'Neural Link')!.used).toBe(1);
  });

  it('meat_limb option installs into a natural limb when no Cyberarm is on that side', () => {
    const states = readCyberware([row('link', 'Neural Link', 1, null), row('grip', 'Subdermal Grip', 0, null)], lookup);
    expect(validateInstall(states, 'grip', 'left')).toEqual({ ok: true, side: 'left' });
    const after = readCyberware([row('link', 'Neural Link', 1, null), row('grip', 'Subdermal Grip', 1, 'left')], lookup);
    expect(byId(after, 'grip')).toMatchObject({ installed: true, side: 'left', parentKey: null, working: true });
  });

  it('Chipware Socket holds one chip each, pooled', () => {
    const oneSocket = readCyberware([
      row('sock-a', 'Chipware Socket', 1, null),
      row('pain-a', 'Pain Editor', 1, null),
      row('pain-b', 'Pain Editor', 0, null),
    ], lookup);
    expect(validateInstall(oneSocket, 'pain-b')).toEqual({ ok: false, reason: 'no_free_slots' });

    const twoSockets = readCyberware([
      row('sock-a', 'Chipware Socket', 1, null),
      row('sock-b', 'Chipware Socket', 1, null),
      row('pain-a', 'Pain Editor', 1, null),
      row('pain-b', 'Pain Editor', 0, null),
    ], lookup);
    expect(validateInstall(twoSockets, 'pain-b')).toEqual({ ok: true, side: null });
  });

  it('pooled parent is exempt from duplicate_in_parent: two Skill Chips in two sockets install; a third is no_free_slots', () => {
    const chipLookup = makeCyberwareLookup([
      { name: 'Chipware Socket', chipware_socket: true, slot_cost: 0 },
      { name: 'Skill Chip', requires: 'Chipware Socket', chipware: true },
    ]);
    const base = [row('sock-a', 'Chipware Socket', 1, null), row('sock-b', 'Chipware Socket', 1, null), row('chip-1', 'Skill Chip', 1, null)];
    const before = readCyberware([...base, row('chip-2', 'Skill Chip', 0, null), row('chip-3', 'Skill Chip', 0, null)], chipLookup);
    expect(validateInstall(before, 'chip-2')).toEqual({ ok: true, side: null });

    const after = readCyberware([...base, row('chip-2', 'Skill Chip', 1, null), row('chip-3', 'Skill Chip', 0, null)], chipLookup);
    expect(validateInstall(after, 'chip-3')).toEqual({ ok: false, reason: 'no_free_slots' });
  });

  it('paired option already on that side is rejected: already_on_side', () => {
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('virt-a', 'Virtuality', 1, 'left'),
      row('virt-b', 'Virtuality', 0, null),
    ], lookup);
    expect(validateInstall(states, 'virt-b', 'left')).toEqual({ ok: false, reason: 'already_on_side' });
    expect(validateInstall(states, 'virt-b', 'right')).toEqual({ ok: true, side: 'right' });
  });

  it('non-paired option with the same name in the same parent is rejected: duplicate_in_parent', () => {
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('tele-a', 'Low Light', 1, 'left'),
      row('tele-b', 'Low Light', 0, null),
    ], lookup);
    expect(foundationInstances(states).find(f => f.key === 'Cybereye:left')!.free).toBe(2);
    expect(validateInstall(states, 'tele-b', 'left')).toEqual({ ok: false, reason: 'duplicate_in_parent' });
    expect(validateInstall(states, 'tele-b', 'right')).toEqual({ ok: true, side: 'right' });
  });

  // #477 (replaces the pre-#477 two-options-on-one-meat-arm case): a natural limb holds one piece, and the
  // natural pieces of a side move into a Cyberarm installed there, so they must fit its slots.
  it('a Cyberarm cannot be installed over a natural-limb option that exceeds its capacity', () => {
    const limbLookup = makeCyberwareLookup([
      { name: 'Cyberarm', foundational: true, slots_provided: 4, max_per_character: 2 },
      { name: 'Limb Option A', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 5 },
      { name: 'Limb Option B', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 1 },
    ]);
    const states = readCyberware([row('opt-a', 'Limb Option A', 1, 'left'), row('arm', 'Cyberarm', 0, null)], limbLookup);
    expect(validateInstall(states, 'arm', 'left')).toEqual({ ok: false, reason: 'limb_options_overflow' });
    expect(validateInstall(states, 'arm', 'right')).toEqual({ ok: true, side: 'right' });

    const two = readCyberware([
      row('opt-a', 'Limb Option A', 1, 'left', { acquired_at: '2026-01-01T00:00:00.000Z' }),
      row('opt-b', 'Limb Option B', 1, 'left', { acquired_at: '2026-01-02T00:00:00.000Z' }),
    ], limbLookup);
    expect(byId(two, 'opt-a')).toMatchObject({ working: true, parentKey: null });
    expect(byId(two, 'opt-b')).toMatchObject({ installed: true, working: false, inactiveReason: 'invalid_placement' });
  });
});

describe('cyberwareInstall: persisted state that breaks the rules', () => {
  it('two installed Cybereyes with slot NULL are both invalid_placement; their option reads parent_missing', () => {
    const states = readCyberware([
      row('eye-a', 'Cybereye', 1, null),
      row('eye-b', 'Cybereye', 1, null),
      row('virt', 'Virtuality', 1, 'left'),
      row('tele', 'TeleOptics', 1, null),
      row('link', 'Neural Link', 1, null),
      row('grip', 'Subdermal Grip', 1, null),
    ], lookup);
    const invalid = { installed: true, working: false, inactiveReason: 'invalid_placement' };
    expect(byId(states, 'eye-a')).toMatchObject(invalid);
    expect(byId(states, 'eye-b')).toMatchObject(invalid);
    expect(foundationInstances(states).filter(f => f.name === 'Cybereye')).toEqual([]);
    expect(byId(states, 'virt')).toMatchObject({ working: false, inactiveReason: 'parent_missing' });
    expect(byId(states, 'tele')).toMatchObject({ installed: true, side: null, working: false, inactiveReason: 'invalid_placement' });
    expect(byId(states, 'grip')).toMatchObject({ installed: true, side: null, working: false, inactiveReason: 'invalid_placement' });
  });

  it('two installed Cybereyes with slot NULL leave no instances at all', () => {
    const states = readCyberware([row('eye-a', 'Cybereye', 1, null), row('eye-b', 'Cybereye', 1, null)], lookup);
    expect(foundationInstances(states)).toEqual([]);
  });

  it('acquired_at ties break by id, independent of input order', () => {
    const a = row('id-a', 'Cybereye', 1, 'left');
    const b = row('id-b', 'Cybereye', 1, 'left');
    for (const input of [[a, b], [b, a]]) {
      const states = readCyberware(input, lookup);
      expect(byId(states, 'id-a')).toMatchObject({ working: true });
      expect(byId(states, 'id-b')).toMatchObject({ working: false, inactiveReason: 'invalid_placement' });
    }
    expect(JSON.stringify(readCyberware([a, b], lookup))).toBe(JSON.stringify(readCyberware([b, a], lookup)));
  });

  it('catalog miss with a side reads as invalid_placement', () => {
    const missLookup = makeCyberwareLookup([{ name: 'Skinweave' }]);
    const states = readCyberware([
      row('unk', 'Unknown Ware', 1, 'left', { item_data: '{}' }),
      row('skin', 'Skinweave', 1, 'right'),
    ], missLookup);
    expect(byId(states, 'unk')).toMatchObject({ installed: true, side: 'left', working: false, inactiveReason: 'invalid_placement' });
    expect(byId(states, 'skin')).toMatchObject({ installed: true, side: 'right', working: false, inactiveReason: 'invalid_placement' });
  });

  it('rows named constructor and __proto__ read as standalone and do not throw', () => {
    const protoLookup = makeCyberwareLookup([{ name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 }]);
    const rows = [
      row('c', 'constructor', 1, null, { item_data: '{"foundational":true}' }),
      row('p', '__proto__', 0, null),
    ];
    let states: ReturnType<typeof readCyberware> = [];
    expect(() => { states = readCyberware(rows, protoLookup); }).not.toThrow();
    expect(byId(states, 'c')).toMatchObject({ installed: true, parentKey: null, working: true });
    expect(byId(states, 'p')).toMatchObject({ installed: false, parentKey: null });
    expect(protoLookup('constructor')).toBeUndefined();
    expect(protoLookup('__proto__')).toBeUndefined();
    const instances = foundationInstances(states);
    const ctor = instances.find(f => f.key === 'constructor');
    expect(ctor).toMatchObject({ capacity: 0, used: 0, free: 0 });
    for (const f of instances) {
      expect(Number.isFinite(f.capacity) && Number.isFinite(f.used) && Number.isFinite(f.free)).toBe(true);
    }
  });

  it('item_data fallback fields are validated; an invalid field counts as absent', () => {
    const eyeOnly = makeCyberwareLookup([{ name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 }]);
    const eye = row('eye-l', 'Cybereye', 1, 'left');

    const lenses = readCyberware([
      eye,
      row('neg', 'Neg Lens', 1, 'left', { item_data: JSON.stringify({ requires: 'Cybereye', slot_cost: -3 }) }),
      row('str', 'Str Lens', 1, 'left', { item_data: JSON.stringify({ requires: 'Cybereye', slot_cost: '2' }) }),
    ], eyeOnly);
    const lensEye = foundationInstances(lenses).find(f => f.key === 'Cybereye:left')!;
    expect(lensEye.used).toBe(2);
    expect(lensEye.free).toBe(1);
    expect(byId(lenses, 'neg').working).toBe(true);
    expect(byId(lenses, 'str').working).toBe(true);

    const big = readCyberware([row('big', 'Big Ware', 1, null, { item_data: JSON.stringify({ foundational: true, slots_provided: 11 }) })], eyeOnly);
    expect(foundationInstances(big).find(f => f.key === 'Big Ware')!.capacity).toBe(0);

    const longReq = readCyberware([eye, row('lr', 'Long Req', 1, 'left', { item_data: JSON.stringify({ requires: 'x'.repeat(201) }) })], eyeOnly);
    expect(byId(longReq, 'lr').rules.requires).toBeUndefined();
    expect(byId(longReq, 'lr').inactiveReason).toBe('invalid_placement');

    const badMax = readCyberware([row('bm', 'Bad Max', 1, null, { item_data: JSON.stringify({ foundational: true, max_per_character: 0 }) })], eyeOnly);
    expect(byId(badMax, 'bm').rules.max_per_character).toBe(1); // the default of a foundation (#545)
    expect(byId(badMax, 'bm').working).toBe(true);

    const badCross = readCyberware([eye, row('bc', 'Bad Cross', 1, 'left', { item_data: JSON.stringify({ requires: 'Cybereye', cross_slots: 'Neural Link' }) })], eyeOnly);
    expect(byId(badCross, 'bc').rules.cross_slots).toBeUndefined();
    expect(byId(badCross, 'bc').working).toBe(true);

    const longCross = readCyberware([eye, row('lc', 'Long Cross', 1, 'left', {
      item_data: JSON.stringify({ requires: 'Cybereye', cross_slots: ['a', 'b', 'c', 'd', 'e', 'Neural Link'] }),
    })], eyeOnly);
    expect(byId(longCross, 'lc').rules.cross_slots).toBeUndefined();
    expect(byId(longCross, 'lc').working).toBe(true);
    expect(foundationInstances(longCross).find(f => f.key === 'Cybereye:left')!.used).toBe(1);

    const hugeEntry = readCyberware([eye, row('he', 'Huge Entry', 1, 'left', {
      item_data: JSON.stringify({ requires: 'Cybereye', cross_slots: ['x'.repeat(201)] }),
    })], eyeOnly);
    expect(byId(hugeEntry, 'he').rules.cross_slots).toBeUndefined();
    expect(byId(hugeEntry, 'he').working).toBe(true);
    expect(byId(hugeEntry, 'he').inactiveReason).toBeUndefined();
  });

  it('FOUNDATION_SLOTS fallback is case-insensitive on a catalog miss', () => {
    const empty = makeCyberwareLookup([]);
    const states = readCyberware([
      row('arm', 'CYBERARM', 1, 'left', { item_data: JSON.stringify({ foundational: true, max_per_character: 2 }) }),
      row('link', 'neural link', 1, null, { item_data: JSON.stringify({ foundational: true }) }),
      row('eye', 'cyberEYE', 1, 'right', { item_data: JSON.stringify({ foundational: true, max_per_character: 2 }) }),
    ], empty);
    const instances = foundationInstances(states);
    expect(instances.find(f => f.key === 'CYBERARM:left')).toMatchObject({ capacity: 4, free: 4 });
    expect(instances.find(f => f.key === 'neural link')).toMatchObject({ capacity: 5 });
    expect(instances.find(f => f.key === 'cyberEYE:right')).toMatchObject({ capacity: 3 });
  });
});

describe('cyberwareInstall: pairing and working state', () => {
  it('paired option is blocked unless two Cybereyes are installed', () => {
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left'), row('virt', 'Virtuality', 0, null)], lookup);
    expect(validateInstall(states, 'virt', 'left')).toEqual({ ok: false, reason: 'pair_needs_two' });
  });

  it('one installed paired copy is inactive: needs pair', () => {
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('virt-l', 'Virtuality', 1, 'left'),
    ], lookup);
    expect(byId(states, 'virt-l')).toMatchObject({ working: false, inactiveReason: 'needs_pair' });
  });

  it('both paired copies installed are working', () => {
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('virt-l', 'Virtuality', 1, 'left'),
      row('virt-r', 'Virtuality', 1, 'right'),
    ], lookup);
    for (const id of ['virt-l', 'virt-r']) {
      expect(byId(states, id).working).toBe(true);
      expect(byId(states, id).inactiveReason).toBeUndefined();
    }
  });

  it('the printed text "two Cybereyes" is a host on each side, as the live catalog stores it (#561)', () => {
    const printed = makeCyberwareLookup([
      { name: 'Cybereye', foundational: true, slots_provided: 3 },
      { name: 'Virtuality', requires: 'two Cybereyes', paired: true },
    ]);
    const eyes = [row('eye-l', 'Cybereye', 1, 'left'), row('eye-r', 'Cybereye', 1, 'right')];
    expect(validateInstall(readCyberware([eyes[0], row('v', 'Virtuality', 0, null)], printed), 'v', 'left')).toEqual({ ok: false, reason: 'pair_needs_two' });
    expect(validateInstall(readCyberware([...eyes, row('v', 'Virtuality', 0, null)], printed), 'v', 'left')).toMatchObject({ ok: true });
    const states = readCyberware([...eyes, row('vl', 'Virtuality', 1, 'left'), row('vr', 'Virtuality', 1, 'right')], printed);
    expect([byId(states, 'vl').working, byId(states, 'vr').working]).toEqual([true, true]);
  });

  it('option whose parent is uninstalled is not working', () => {
    const states = readCyberware([row('eye-l', 'Cybereye', 0, null), row('virt', 'Virtuality', 1, 'left')], lookup);
    expect(byId(states, 'virt')).toMatchObject({ working: false, inactiveReason: 'parent_missing' });
  });

  it('destroyed seam: isDestroyed(parent) makes children not working (#293)', () => {
    const rows = [
      row('eye-l', 'Cybereye', 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('virt-l', 'Virtuality', 1, 'left'),
      row('virt-r', 'Virtuality', 1, 'right'),
    ];
    const destroyed = readCyberware(rows, lookup, { isDestroyed: id => id === 'eye-l' });
    expect(byId(destroyed, 'eye-l')).toMatchObject({ working: false, inactiveReason: 'destroyed' });
    expect(byId(destroyed, 'virt-l')).toMatchObject({ working: false, inactiveReason: 'parent_not_working' });
    const normal = readCyberware(rows, lookup);
    expect(normal.every(s => s.working)).toBe(true);
  });
});

describe('cyberwareInstall: uninstall cascade', () => {
  const rows = [
    row('eye-l', 'Cybereye', 1, 'left', { acquired_at: '2026-01-01T00:00:00.000Z' }),
    row('eye-r', 'Cybereye', 1, 'right', { acquired_at: '2026-01-01T00:00:00.000Z' }),
    row('virt-l', 'Virtuality', 1, 'left', { acquired_at: '2026-01-02T00:00:00.000Z' }),
    row('virt-r', 'Virtuality', 1, 'right', { acquired_at: '2026-01-02T00:00:00.000Z' }),
    row('tele-l', 'TeleOptics', 1, 'left', { acquired_at: '2026-01-03T00:00:00.000Z' }),
  ];

  it('uninstalling a foundation cascades its options, not the paired partner', () => {
    const states = readCyberware(rows, lookup);
    expect(uninstallCascade(states, 'eye-l')).toEqual(['eye-l', 'virt-l', 'tele-l']);
  });

  it('uninstalling an option cascades nothing else', () => {
    const states = readCyberware(rows, lookup);
    expect(uninstallCascade(states, 'tele-l')).toEqual(['tele-l']);
  });

  it('cascade matches on the resolved parent, so overflow children are not orphaned', () => {
    const overflowLookup = makeCyberwareLookup([...CATALOG, { name: 'Extra Lens', requires: 'Cybereye' }]);
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left', { acquired_at: '2026-01-01T00:00:00.000Z' }),
      row('ll', 'Low Light/IR/UV', 1, 'left', { acquired_at: '2026-01-01T00:00:00.000Z' }),
      row('tele', 'TeleOptics', 1, 'left', { acquired_at: '2026-01-02T00:00:00.000Z' }),
      row('extra', 'Extra Lens', 1, 'left', { acquired_at: '2026-01-03T00:00:00.000Z' }),
    ], overflowLookup);
    expect(foundationInstances(states).find(f => f.key === 'Cybereye:left')!.used).toBe(3);
    expect(byId(states, 'extra').inactiveReason).toBe('invalid_placement');
    expect(uninstallCascade(states, 'eye-l')).toEqual(['eye-l', 'll', 'tele', 'extra']);
  });
});

describe('cyberwareInstall: shapes and shared helpers', () => {
  it('seeded and market rows read identically once columns are set', () => {
    const seeded = readCyberware([row('s', 'Cybereye', 1, 'left', {
      item_data: JSON.stringify({ name: 'Cybereye', type: 'cyberoptics', humanity_cost: 7, active: true, location: 'left' }),
    })], lookup)[0];
    const market = readCyberware([row('m', 'Cybereye', 1, 'left', {
      item_data: JSON.stringify({ name: 'Cybereye', type: 'cyberoptics', humanity_loss: '2d6', cost: 1000, foundational: true, slots_provided: 3, max_per_character: 2 }),
    })], lookup)[0];
    for (const s of [seeded, market]) {
      expect(s).toMatchObject({ installed: true, side: 'left', parentKey: null });
      expect(s.rules.slots_provided).toBe(3);
    }
  });

  it('isSeededCyberwareShape / seededInstallColumns derive the install columns', () => {
    expect(isSeededCyberwareShape({ humanity_cost: 7 })).toBe(true);
    expect(isSeededCyberwareShape({ humanity_cost: 7, humanity_loss: '2d6' })).toBe(false);
    expect(isSeededCyberwareShape({ humanity_loss: '2d6' })).toBe(false);
    expect(isSeededCyberwareShape(null)).toBe(false);
    expect(isSeededCyberwareShape('x')).toBe(false);
    expect(seededInstallColumns({ humanity_cost: 7, active: true, location: 'left' })).toEqual({ equipped: 1, slot: 'left' });
    expect(seededInstallColumns({ humanity_cost: 3, installed_in: 'Cybereye:right' })).toEqual({ equipped: 1, slot: 'right' });
    expect(seededInstallColumns({ humanity_cost: 3, active: false, location: 'left' })).toEqual({ equipped: 0, slot: null });
    expect(seededInstallColumns({ humanity_cost: 3, location: 'up', installed_in: 'Cybereye:LEFT' })).toEqual({ equipped: 1, slot: null });
    expect(seededInstallColumns({ humanity_cost: 3, installed_in: 'Neural Link' })).toEqual({ equipped: 1, slot: null });
  });

  it('makeCyberwareLookup matches names case-insensitively and first entry wins', () => {
    const l = makeCyberwareLookup([{ name: 'Cybereye', slots_provided: 3 }, { name: 'CYBEREYE', slots_provided: 9 }, 42, { name: 7 }]);
    expect(l('cybereye')!.slots_provided).toBe(3);
    expect(l('CyberEye')!.slots_provided).toBe(3);
    expect(l('cybereye')!.name).toBe('Cybereye');
    expect(l('Nope')).toBeUndefined();
  });

  it('foundationSlotSummary agrees with foundationInstances (Market counter == Cyberware tab)', () => {
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('ll', 'Low Light/IR/UV', 1, 'left'),
      row('tele', 'TeleOptics', 0, null),
    ], lookup);
    const summary = foundationSlotSummary(states, 'Cybereye', lookup);
    expect(summary).toEqual([
      { key: 'Cybereye:left', side: 'left', used: 2, capacity: 3, installed: true },
      { key: 'Cybereye:right', side: 'right', used: 0, capacity: 3, installed: true },
    ]);
    expect(summary).toEqual(
      foundationInstances(states).map(({ key, side, used, capacity }) => ({ key, side, used, capacity, installed: true })),
    );
  });

  it('foundationSlotSummary lists a side with no installed instance', () => {
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left'), row('eye-2', 'Cybereye', 0, null)], lookup);
    expect(foundationSlotSummary(states, 'Cybereye', lookup)).toEqual([
      { key: 'Cybereye:left', side: 'left', used: 0, capacity: 3, installed: true },
      { key: 'Cybereye:right', side: 'right', used: 0, capacity: 3, installed: false },
    ]);
    expect(foundationSlotSummary(states, 'Neural Link', lookup)).toEqual([
      { key: 'Neural Link', side: null, used: 0, capacity: 5, installed: false },
    ]);
  });
});

describe('cyberwareInstall: extracted catalog without max_per_character (reported: "One copy per side")', () => {
  // Shape of the live extracted catalog: the sided foundations carry no max_per_character, and a
  // second, rule-less entry per name follows (first entry per name wins).
  const liveLookup = makeCyberwareLookup([
    { name: 'Cybereye', foundational: true, slots_provided: 3 },
    { name: 'Virtuality', requires: 'Cybereye', paired: true },
    { name: 'Cyberarm', foundational: true, slots_provided: 4 },
    { name: 'Cyberleg', foundational: true, slots_provided: 3 },
    { name: 'Virtuality' },
    { name: 'Neural Link', foundational: true, slots_provided: 5 },
  ]);

  it('treats Cybereye, Cyberarm and Cyberleg as two-sided and Neural Link as a single foundation', () => {
    const states = readCyberware([
      row('eye', 'Cybereye', 0, null), row('arm', 'Cyberarm', 0, null),
      row('leg', 'Cyberleg', 0, null), row('nl', 'Neural Link', 0, null),
    ], liveLookup);
    expect(byId(states, 'eye').needsSide).toBe(true);
    expect(byId(states, 'arm').needsSide).toBe(true);
    expect(byId(states, 'leg').needsSide).toBe(true);
    expect(byId(states, 'nl').needsSide).toBe(false);
  });

  it('installs a paired Virtuality on each eye, one per side, and both become active', () => {
    const base = [row('eye-l', 'Cybereye', 1, 'left'), row('eye-r', 'Cybereye', 1, 'right'),
      row('v1', 'Virtuality', 1, 'left'), row('v2', 'Virtuality', 0, null)];
    const states = readCyberware(base, liveLookup);
    expect(validateInstall(states, 'v2')).toEqual({ ok: false, reason: 'side_required' });
    expect(validateInstall(states, 'v2', 'left')).toEqual({ ok: false, reason: 'already_on_side' });
    expect(validateInstall(states, 'v2', 'right')).toEqual({ ok: true, side: 'right' });
    const after = readCyberware(base.map(r => (r.id === 'v2' ? { ...r, equipped: 1 as const, slot: 'right' } : r)), liveLookup);
    expect(byId(after, 'v1').working).toBe(true);
    expect(byId(after, 'v2').working).toBe(true);
  });

  it('an explicit max_per_character in the catalog still wins over the default', () => {
    const one = makeCyberwareLookup([{ name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 1 }]);
    const states = readCyberware([row('eye', 'Cybereye', 0, null)], one);
    expect(byId(states, 'eye').needsSide).toBe(false);
  });

  it('a Cybereye row stored without a side is invalid_placement and can still be uninstalled', () => {
    const states = readCyberware([row('eye', 'Cybereye', 1, null)], liveLookup);
    expect(byId(states, 'eye').inactiveReason).toBe('invalid_placement');
    expect(uninstallCascade(states, 'eye')).toEqual(['eye']);
  });
});

// Review round 2, finding 5: the install rules key names the way the Humanity Loss lookup does
// (NFKC + trim + lowercase), so a 'Cybereye ' or fullwidth 'Ｃｙｂｅｒｅｙｅ' row is a sided foundation.
describe('cyberwareInstall: canonical name matching', () => {
  const VARIANTS = ['Cybereye ', ' cybereye', 'Ｃｙｂｅｒｅｙｅ'];

  it.each(VARIANTS)('a %j row resolves to the catalog Cybereye rules', name => {
    const states = readCyberware([row('eye', name, 1, 'left')], lookup);
    const eye = byId(states, 'eye');
    expect(eye.name).toBe('Cybereye');
    expect(eye.needsSide).toBe(true);
    expect(eye.instanceKey).toBe('Cybereye:left');
    expect(eye.working).toBe(true);
  });

  it.each(VARIANTS)('a %j row installed with no side is an invalid placement', name => {
    const states = readCyberware([row('eye', name, 1, null)], lookup);
    expect(byId(states, 'eye').inactiveReason).toBe('invalid_placement');
  });

  it.each(VARIANTS)('an uninstalled %j row needs a side, and a taken side is refused', name => {
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left'), row('eye', name, 0, null)], lookup);
    expect(validateInstall(states, 'eye')).toEqual({ ok: false, reason: 'side_required' });
    expect(validateInstall(states, 'eye', 'left')).toEqual({ ok: false, reason: 'side_taken' });
    expect(validateInstall(states, 'eye', 'right')).toEqual({ ok: true, side: 'right' });
  });

  it.each(VARIANTS)('a %j row hosts a paired Virtuality like a Cybereye row', name => {
    const states = readCyberware([
      row('eye-l', name, 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('virt-l', 'Virtuality', 1, 'left'),
      row('virt-r', 'Virtuality', 1, 'right'),
    ], lookup);
    expect(byId(states, 'virt-l').parentKey).toBe('Cybereye:left');
    expect(byId(states, 'virt-l').working).toBe(true);
    expect(byId(states, 'virt-r').working).toBe(true);
  });

  it.each(VARIANTS)('a third %j row is over max_per_character 2', name => {
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left'),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('eye', name, 0, null),
    ], lookup);
    expect(validateInstall(states, 'eye', 'left')).toEqual({ ok: false, reason: 'max_per_character' });
  });

  it.each(VARIANTS)('without a catalog entry, a foundational %j row gets the sided default', name => {
    const data = JSON.stringify({ foundational: true });
    const states = readCyberware([row('eye', name, 1, null, { item_data: data })], makeCyberwareLookup([]));
    expect(byId(states, 'eye').needsSide).toBe(true);
    expect(byId(states, 'eye').inactiveReason).toBe('invalid_placement');
  });

  it('requires and cross_slots names match on the canonical form', () => {
    const odd = makeCyberwareLookup([
      ...CATALOG,
      { name: 'Odd Optic', requires: 'Ｃｙｂｅｒｅｙｅ ' },
      { name: 'Odd Grip', requires: ' cyberarm', meat_limb: true, cross_slots: ['Neural Link '] },
    ]);
    const states = readCyberware([
      row('eye-l', 'Cybereye', 1, 'left'),
      row('nl', 'Neural Link', 1, null),
      row('optic', 'Odd Optic', 1, 'left'),
      row('grip', 'Odd Grip', 0, null),
    ], odd);
    expect(byId(states, 'optic').parentKey).toBe('Cybereye:left');
    expect(byId(states, 'optic').working).toBe(true);
    expect(installCandidates(states, { parentName: 'Cyberarm', side: 'left' }).map(s => s.id)).toEqual(['grip']);
    expect(validateInstall(states, 'grip', 'left')).toEqual({ ok: true, side: 'left' });
  });
});

// Security review (#473): an unpriced creation row never takes catalog install rules by name.
describe('cyberwareInstall: unpriced rows', () => {
  it('an unpriced:cyberware: row gets its own item_data rules, not the catalog row of its name', () => {
    const states = readCyberware([
      { ...row('priced', 'Virtuality', 0, null), item_key: 'cyberware:Virtuality' },
      { ...row('unpriced', 'Virtuality', 0, null, { item_data: '{"slot_cost":1}' }), item_key: 'unpriced:cyberware:Virtuality' },
    ], lookup);
    expect(byId(states, 'priced').rules).toMatchObject({ requires: 'Cybereye', paired: true });
    const own = byId(states, 'unpriced').rules;
    expect(own).toEqual({ name: 'Virtuality', slot_cost: 1 });
    expect(own).not.toHaveProperty('requires');
  });
});

describe('cyberwareInstall: only one Speedware (#548)', () => {
  const speed = makeCyberwareLookup([
    { name: 'Neural Link', foundational: true, slots_provided: 5 },
    { name: '[EXAMPLE] Nerve', requires: 'Neural Link', slot_cost: 1, description: 'Always-on Speedware. [EXAMPLE]' },
    { name: '[EXAMPLE] Coil', requires: 'Neural Link', slot_cost: 1, description: 'Speedware. [EXAMPLE]' },
  ]);
  const at = (n: number) => ({ acquired_at: `2026-01-0${n}T00:00:00.000Z` });
  const link = row('link', 'Neural Link', 1, null, at(1));
  const nerve = (equipped: 0 | 1) => row('nerve', '[EXAMPLE] Nerve', equipped, null, at(2));
  const coil = (equipped: 0 | 1) => row('coil', '[EXAMPLE] Coil', equipped, null, at(3));
  const read = (...rows: CyberwareRowInput[]) => readCyberware(rows, speed);
  const install = (id: string, ...rows: CyberwareRowInput[]) => validateInstall(read(...rows), id);

  it('a stored second one reads invalid_placement and the earlier one works', () => {
    const states = read(link, nerve(1), coil(1));
    expect(byId(states, 'nerve').working).toBe(true);
    expect(byId(states, 'coil').inactiveReason).toBe('invalid_placement');
  });

  it('an earlier one without its host takes nobody\'s place', () => {
    const lost = { ...nerve(1), item_name: '[EXAMPLE] Lost', item_data: '{"requires":"[EXAMPLE] Gone","description":"Speedware. [EXAMPLE]"}' };
    expect(byId(read(link, lost, coil(1)), 'coil').working).toBe(true);
  });
  it('a loose one does not count', () => {
    expect(byId(read(link, nerve(0), coil(1)), 'coil').working).toBe(true);
  });
  it('the reason comes before a full host', () => {
    expect(install('coil', link, nerve(1), coil(0))).toMatchObject({ ok: false, reason: 'speedware_limit' });
    expect(install('coil', link, nerve(0), coil(0)).ok).toBe(true);
  });
});
