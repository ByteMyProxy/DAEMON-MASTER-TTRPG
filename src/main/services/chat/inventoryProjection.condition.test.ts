// Issue #293 (plan: .omc/02_plans/issue-293.md, Phase 3). projectInventoryForGM adds enum-only `inactive_reason`
// (InactiveReason) next to `inactive: true`, and `condition: 'destroyed' | 'medical_grade'` on flagged cyberware rows.
// Lookup: makeCyberwareLookup([Cybereye {foundational, slots_provided 3, max_per_character 2},
//   Virtuality {requires 'Cybereye', paired}, MicroOptics {requires 'Cybereye'}]).
import { describe, it, expect } from 'vitest';
import { projectInventoryForGM } from './inventoryProjection.js';
import { makeCyberwareLookup } from '../../../shared/data/cyberwareInstall.js';

const lookup = makeCyberwareLookup([
  { name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 },
  { name: 'Virtuality', requires: 'Cybereye', paired: true },
  { name: 'MicroOptics', requires: 'Cybereye' },
  { name: 'Cyberarm', foundational: true, slots_provided: 4, max_per_character: 2 },
  { name: '[EXAMPLE] Weave', requires: 'Cyberarm', description: '[EXAMPLE] Cyberlimb and installed options cannot be made inoperable by EMP bursts.' },
]);

const cw = (id: string, item_name: string, slot: string | null, item_data = '{}', equipped = 1) => ({
  id, item_name, item_category: 'cyberware', quantity: 1, equipped, slot, acquired_at: '2026-01-01T00:00:00.000Z', item_data,
});

const BASE = { item_category: 'cyberware', quantity: 1 };

function eyeRows(over: { eyeL?: string; microL?: string } = {}) {
  return [
    cw('eye-l', 'Cybereye', 'left', over.eyeL ?? '{}'),
    cw('eye-r', 'Cybereye', 'right'),
    cw('virt-l', 'Virtuality', 'left'),
    cw('virt-r', 'Virtuality', 'right'),
    cw('micro-l', 'MicroOptics', 'left', over.microL ?? '{}'),
  ];
}

describe('projectInventoryForGM destroyed / medical-grade (#293)', () => {
  it('a destroyed installed eye and its dependants carry their reasons', () => {
    const [eyeL, eyeR, virtL, virtR, microL] = projectInventoryForGM(eyeRows({ eyeL: '{"destroyed":true}' }), lookup);
    expect(eyeL).toEqual({ ...BASE, item_name: 'Cybereye', equipped: false, inactive: true, inactive_reason: 'destroyed', condition: 'destroyed' });
    expect(microL).toEqual({ ...BASE, item_name: 'MicroOptics', equipped: false, inactive: true, inactive_reason: 'parent_not_working' });
    expect(virtL).toEqual({ ...BASE, item_name: 'Virtuality', equipped: false, inactive: true, inactive_reason: 'parent_not_working' });
    expect(virtR).toEqual({ ...BASE, item_name: 'Virtuality', equipped: false, inactive: true, inactive_reason: 'needs_pair' });
    expect(eyeR).toEqual({ ...BASE, item_name: 'Cybereye', equipped: true });
  });

  it('an uninstalled destroyed row has a condition but is not inactive', () => {
    const [p] = projectInventoryForGM([cw('eye-x', 'Cybereye', null, '{"destroyed":true}', 0)], lookup);
    expect(p).toEqual({ ...BASE, item_name: 'Cybereye', equipped: false, condition: 'destroyed' });
  });

  it('a shorted eye and its options (#555), installed or not', () => {
    const [eyeL, , , , microL] = projectInventoryForGM(eyeRows({ eyeL: '{"shorted":{}}' }), lookup);
    expect(eyeL).toEqual({ ...BASE, item_name: 'Cybereye', equipped: false, inactive: true, inactive_reason: 'shorted', condition: 'shorted out' });
    expect(microL.inactive_reason).toBe('parent_not_working');
    const [loose] = projectInventoryForGM([cw('eye-x', 'Cybereye', null, '{"shorted":{}}', 0)], lookup);
    expect(loose).toEqual({ ...BASE, item_name: 'Cybereye', equipped: false, condition: 'shorted out' });
  });

  it('a craft built from rooms says how many (#587)', () => {
    const ship = (id: string, item_data: string) => ({ ...cw(id, '[EXAMPLE] Raft House', null, item_data, 0), item_category: 'vehicles' });
    expect(projectInventoryForGM([ship('a', '{"per_room":true,"rooms":3}'), ship('b', '{"rooms":3}')], lookup).map((r) => r.rooms)).toEqual([3, undefined]);
  });

  it('a shielded limb and what is in it are marked (#559)', () => {
    const rows = projectInventoryForGM([cw('a', 'Cyberarm', 'left'), cw('b', '[EXAMPLE] Weave', 'left'), cw('c', 'Cyberarm', 'right')], lookup);
    expect(rows.map((r) => r.emp_shielded)).toEqual([true, true, undefined]);
  });

  it('a medical-grade installed eye is working and labelled', () => {
    const [p] = projectInventoryForGM([cw('eye-l', 'Cybereye', 'left', '{"medical_grade":true}')], lookup);
    expect(p).toEqual({ ...BASE, item_name: 'Cybereye', equipped: true, condition: 'medical_grade' });
  });

  it('a forged medical_grade on a non-eligible row gets no condition (isMedicalGradeRow, security S1)', () => {
    const projected = projectInventoryForGM(eyeRows({ microL: '{"medical_grade":true}' }), lookup);
    expect(projected[4]).toEqual({ ...BASE, item_name: 'MicroOptics', equipped: true });
  });

  it('projects only fixed keys and never item_data', () => {
    const allowed = new Set(['item_name', 'item_category', 'quantity', 'equipped', 'shield_hp', 'inactive', 'inactive_reason', 'condition']);
    const projected = projectInventoryForGM([
      ...eyeRows({ eyeL: '{"destroyed":true,"note":"{x}"}' }),
      cw('eye-x', 'Cybereye', null, '{"medical_grade":true,"destroyed":true}', 0),
    ], lookup);
    for (const p of projected) {
      for (const [k, v] of Object.entries(p)) {
        expect(allowed.has(k)).toBe(true);
        expect(JSON.stringify(v).includes('{')).toBe(false);
      }
    }
  });
});
