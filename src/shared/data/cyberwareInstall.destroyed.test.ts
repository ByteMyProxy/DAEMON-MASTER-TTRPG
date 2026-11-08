// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 1). Destroyed and medical-grade state in the pure #288 module
// (src/shared/data/cyberwareInstall.ts), read by readCyberware itself from item_data via readCyberwareCondition.
// Literal catalog (makeCyberwareLookup):
//   Cybereye    { foundational: true, slots_provided: 3, max_per_character: 2 }  (sided foundation)
//   Cyberarm    { foundational: true, slots_provided: 4, max_per_character: 2 }
//   Neural Link { foundational: true, slots_provided: 5 }                         (non-sided)
//   Virtuality  { requires: 'Cybereye', paired: true }                            (slot_cost default 1)
//   MicroOptics { requires: 'Cybereye' }                                          (slot_cost default 1)
//   Grip        { requires: 'Cyberarm', meat_limb: true }                         (slot_cost default 1)
//   Chipware Socket { chipware_socket: true, slot_cost: 0 }; Pain Editor { requires: 'Chipware Socket' }  (pooled)
// Rows (acquired_at ascending): eye-l (Cybereye, left), eye-r (Cybereye, right), virt-l (Virtuality, left),
// virt-r (Virtuality, right), micro-l (MicroOptics, left); all equipped 1. Flags set by item_data
// '{"destroyed":true}' / '{"medical_grade":true}'.
import { describe, it, expect } from 'vitest';
import {
  foundationInstances,
  foundationSlotSummary,
  installCandidates,
  makeCyberwareLookup,
  readCyberware,
  uninstallCascade,
  validateInstall,
  type CyberwareRowInput,
  type CyberwareState,
} from './cyberwareInstall.js';

const CATALOG = [
  { name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 },
  { name: 'Cyberarm', foundational: true, slots_provided: 4, max_per_character: 2 },
  { name: 'Neural Link', foundational: true, slots_provided: 5 },
  { name: 'Virtuality', requires: 'Cybereye', paired: true },
  { name: 'MicroOptics', requires: 'Cybereye' },
  { name: 'Grip', requires: 'Cyberarm', meat_limb: true },
  { name: 'Chipware Socket', chipware_socket: true, slot_cost: 0 },
  { name: 'Pain Editor', requires: 'Chipware Socket' },
];
const lookup = makeCyberwareLookup(CATALOG);

const DESTROYED = '{"destroyed":true}';
const MEDICAL = '{"medical_grade":true}';

let tick = 0;
function row(id: string, item_name: string, equipped: 0 | 1, slot: string | null, item_data: string | null = null): CyberwareRowInput {
  tick += 1;
  return { id, item_name, item_data, equipped, slot, acquired_at: `2026-01-01T00:00:${String(tick).padStart(2, '0')}.000Z` };
}

/** Default rows; `data` overrides item_data per id. */
function baseRows(data: Record<string, string> = {}, omit: string[] = []): CyberwareRowInput[] {
  tick = 0;
  const d = new Map(Object.entries(data));
  return [
    row('eye-l', 'Cybereye', 1, 'left', d.get('eye-l') ?? null),
    row('eye-r', 'Cybereye', 1, 'right', d.get('eye-r') ?? null),
    row('virt-l', 'Virtuality', 1, 'left', d.get('virt-l') ?? null),
    row('virt-r', 'Virtuality', 1, 'right', d.get('virt-r') ?? null),
    row('micro-l', 'MicroOptics', 1, 'left', d.get('micro-l') ?? null),
  ].filter(r => !omit.includes(r.id));
}

function byId(states: readonly CyberwareState[], id: string): CyberwareState {
  const s = states.find(x => x.id === id);
  if (!s) throw new Error(`no state ${id}`);
  return s;
}

function uninstalled(rows: CyberwareRowInput[], ...ids: string[]): CyberwareRowInput[] {
  return rows.map(r => (ids.includes(r.id) ? { ...r, equipped: 0, slot: null } : r));
}

describe('readCyberware with destroyed rows (#293)', () => {
  it('a destroyed Cybereye makes its options inactive (parent) and the other eye\'s paired option inactive (needs_pair)', () => {
    const states = readCyberware(baseRows({ 'eye-l': DESTROYED }), lookup);
    const eyeL = byId(states, 'eye-l');
    expect(eyeL.working).toBe(false);
    expect(eyeL.inactiveReason).toBe('destroyed');
    expect(eyeL.destroyed).toBe(true);
    expect(byId(states, 'virt-l').inactiveReason).toBe('parent_not_working');
    expect(byId(states, 'micro-l').inactiveReason).toBe('parent_not_working');
    expect(byId(states, 'virt-r').inactiveReason).toBe('needs_pair');
    expect(byId(states, 'eye-r').working).toBe(true);
  });

  it('repairing (flag removed) restores all of them', () => {
    const states = readCyberware(baseRows({ 'eye-l': '{}' }), lookup);
    for (const id of ['eye-l', 'eye-r', 'virt-l', 'virt-r', 'micro-l']) {
      expect(byId(states, id).working).toBe(true);
      expect(byId(states, id).inactiveReason).toBeUndefined();
    }
  });

  it('a destroyed PARTNER option breaks the pair', () => {
    const states = readCyberware(baseRows({ 'virt-r': DESTROYED }), lookup);
    expect(byId(states, 'virt-r').inactiveReason).toBe('destroyed');
    expect(byId(states, 'virt-l').inactiveReason).toBe('needs_pair');
    expect(byId(states, 'micro-l').working).toBe(true);
  });

  it('a destroyed non-paired option is inactive alone and still uses its slot', () => {
    const states = readCyberware(baseRows({ 'micro-l': DESTROYED }), lookup);
    expect(byId(states, 'micro-l').inactiveReason).toBe('destroyed');
    expect(byId(states, 'eye-l').working).toBe(true);
    const left = foundationSlotSummary(states, 'Cybereye', lookup).find(s => s.side === 'left');
    expect(left?.used).toBe(2);
    expect(left?.capacity).toBe(3);
  });

  it('a destroyed foundation keeps its side', () => {
    // Fixture without eye-r: with both eyes installed max_per_character (checked first) would win.
    const rows = [...baseRows({ 'eye-l': DESTROYED }, ['eye-r', 'virt-r']), row('eye-x', 'Cybereye', 0, null)];
    const states = readCyberware(rows, lookup);
    expect(validateInstall(states, 'eye-x', 'left')).toEqual({ ok: false, reason: 'side_taken' });
    expect(foundationSlotSummary(states, 'Cybereye', lookup).find(s => s.side === 'left')?.installed).toBe(true);
  });

  it('the isDestroyed option still works (OR with the flag)', () => {
    const states = readCyberware(baseRows(), lookup, { isDestroyed: id => id === 'eye-l' });
    expect(byId(states, 'virt-l').inactiveReason).toBe('parent_not_working');
    expect(byId(states, 'virt-r').inactiveReason).toBe('needs_pair');
  });

  it('unparseable item_data is not destroyed; a destroyed row named constructor is just a row', () => {
    const states = readCyberware([...baseRows({ 'eye-l': '{bad' }), row('ctor', 'constructor', 1, null, DESTROYED)], lookup);
    expect(byId(states, 'eye-l').working).toBe(true);
    expect(byId(states, 'ctor').inactiveReason).toBe('destroyed');
  });

  it('uninstallCascade of a destroyed foundation is unchanged (options only, never the partner)', () => {
    const states = readCyberware(baseRows({ 'eye-l': DESTROYED }), lookup);
    expect(uninstallCascade(states, 'eye-l')).toEqual(['eye-l', 'virt-l', 'micro-l']);
  });
});

describe('validateInstall with destroyed rows (#293)', () => {
  it('a destroyed uninstalled row cannot be installed', () => {
    const states = readCyberware([...baseRows(), row('arm-x', 'Cyberarm', 0, null, DESTROYED)], lookup);
    expect(validateInstall(states, 'arm-x', 'left')).toEqual({ ok: false, reason: 'destroyed' });
  });

  it('an option cannot be installed into a destroyed foundation', () => {
    const states = readCyberware([...baseRows({ 'eye-l': DESTROYED }), row('micro-x', 'MicroOptics', 0, null)], lookup);
    expect(validateInstall(states, 'micro-x', 'left')).toEqual({ ok: false, reason: 'parent_destroyed' });
  });

  it('a paired option needs both eyes usable', () => {
    const states = readCyberware(uninstalled(baseRows({ 'eye-r': DESTROYED }), 'virt-l', 'virt-r'), lookup);
    expect(validateInstall(states, 'virt-l', 'left')).toEqual({ ok: false, reason: 'pair_needs_two' });
  });

  it('already_installed still wins over destroyed', () => {
    const states = readCyberware(baseRows({ 'eye-l': DESTROYED }), lookup);
    expect(validateInstall(states, 'eye-l', 'left')).toEqual({ ok: false, reason: 'already_installed' });
  });
});

describe('medical-grade foundations (#293)', () => {
  it('a medical-grade Cybereye has 0 option slots and keeps its side', () => {
    // Fixture without eye-r (see "a destroyed foundation keeps its side").
    tick = 0;
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left', MEDICAL), row('eye-x', 'Cybereye', 0, null)], lookup);
    const eyeL = byId(states, 'eye-l');
    expect(eyeL.medicalGrade).toBe(true);
    expect(eyeL.working).toBe(true);
    const left = foundationSlotSummary(states, 'Cybereye', lookup).find(s => s.side === 'left');
    expect(left).toMatchObject({ used: 0, capacity: 0, installed: true });
    expect(validateInstall(states, 'eye-x', 'left')).toEqual({ ok: false, reason: 'side_taken' });
  });

  it('an option cannot be installed into a medical-grade foundation', () => {
    tick = 0;
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left', MEDICAL), row('micro-x', 'MicroOptics', 0, null)], lookup);
    expect(validateInstall(states, 'micro-x', 'left')).toEqual({ ok: false, reason: 'parent_medical_grade' });
  });

  it('an option already placed on a medical-grade side is inactive (parent_missing)', () => {
    tick = 0;
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left', MEDICAL), row('micro-l', 'MicroOptics', 1, 'left')], lookup);
    expect(byId(states, 'micro-l').inactiveReason).toBe('parent_missing');
    expect(byId(states, 'micro-l').parentKey).toBeNull();
  });

  it('a medical-grade eye does not count for "requires two"', () => {
    const states = readCyberware(uninstalled(baseRows({ 'eye-l': MEDICAL }, ['micro-l']), 'virt-l', 'virt-r'), lookup);
    expect(validateInstall(states, 'virt-r', 'right')).toEqual({ ok: false, reason: 'pair_needs_two' });
  });

  it('medical_grade on a non-eligible row is ignored (isMedicalGradeRow, security S1)', () => {
    const states = readCyberware([...baseRows({ 'micro-l': MEDICAL }), row('link', 'Neural Link', 1, null, MEDICAL)], lookup);
    expect(byId(states, 'micro-l').medicalGrade).toBe(false);
    expect(byId(states, 'micro-l').working).toBe(true);
    expect(byId(states, 'link').medicalGrade).toBe(false);
    expect(foundationInstances(states).find(i => i.key === 'Neural Link')?.capacity).toBe(5);
  });

  it('a medical-grade Cyberarm can be reinstalled over a natural-limb meat_limb option (no limb_options_overflow)', () => {
    tick = 0;
    const states = readCyberware([row('arm-m', 'Cyberarm', 0, null, MEDICAL), row('grip-l', 'Grip', 1, 'left')], lookup);
    expect(byId(states, 'grip-l').parentKey).toBeNull();
    expect(validateInstall(states, 'arm-m', 'left')).toEqual({ ok: true, side: 'left' });
  });

  it('a pooled Chipware Socket degrades only when ALL owners are destroyed (decision A3)', () => {
    const rows = (a: string | null, b: string | null) => {
      tick = 0;
      return [
        row('sock-a', 'Chipware Socket', 1, null, a),
        row('sock-b', 'Chipware Socket', 1, null, b),
        row('pain', 'Pain Editor', 1, null),
      ];
    };
    const one = readCyberware(rows(DESTROYED, null), lookup);
    expect(foundationInstances(one).find(i => i.key === 'Chipware Socket')?.destroyed).toBe(false);
    expect(byId(one, 'pain').working).toBe(true);
    const both = readCyberware(rows(DESTROYED, DESTROYED), lookup);
    expect(foundationInstances(both).find(i => i.key === 'Chipware Socket')?.destroyed).toBe(true);
    expect(byId(both, 'pain').inactiveReason).toBe('parent_not_working');
  });

  it('an option-parent whose own parent is destroyed makes its chip inactive (parent_not_working), independent of pooling (A2)', () => {
    const chainLookup = makeCyberwareLookup([
      ...CATALOG,
      { name: 'Link Socket', chipware_socket: true, requires: 'Neural Link', slot_cost: 1 },
      { name: 'Link Chip', requires: 'Link Socket' },
    ]);
    const rows = (linkData: string | null) => {
      tick = 0;
      return [row('link', 'Neural Link', 1, null, linkData), row('ls-a', 'Link Socket', 1, null), row('chip', 'Link Chip', 1, null)];
    };
    const broken = readCyberware(rows(DESTROYED), chainLookup);
    expect(byId(broken, 'link').inactiveReason).toBe('destroyed');
    expect(byId(broken, 'ls-a').inactiveReason).toBe('parent_not_working');
    expect(byId(broken, 'ls-a').working).toBe(false);
    expect(foundationInstances(broken).find(i => i.key === 'Link Socket')?.destroyed).toBe(false);
    expect(byId(broken, 'chip').inactiveReason).toBe('parent_not_working');
    const repaired = readCyberware(rows(null), chainLookup);
    for (const id of ['link', 'ls-a', 'chip']) expect(byId(repaired, id).working).toBe(true);
  });

  it('installCandidates never offers a destroyed row (A3)', () => {
    const states = readCyberware(
      [...baseRows(), row('micro-u', 'MicroOptics', 0, null, DESTROYED), row('micro-v', 'MicroOptics', 0, null, '{}')],
      lookup,
    );
    expect(installCandidates(states, { parentName: 'Cybereye', side: 'left' }).map(s => s.id)).toEqual(['micro-v']);
  });

  it('foundationInstances exposes medicalGrade and destroyed', () => {
    tick = 0;
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left', MEDICAL), row('eye-r', 'Cybereye', 1, 'right', DESTROYED)], lookup);
    const insts = foundationInstances(states);
    expect(insts.find(i => i.key === 'Cybereye:left')).toMatchObject({ medicalGrade: true, destroyed: false, capacity: 0 });
    expect(insts.find(i => i.key === 'Cybereye:right')).toMatchObject({ medicalGrade: false, destroyed: true, capacity: 3 });
  });
});
