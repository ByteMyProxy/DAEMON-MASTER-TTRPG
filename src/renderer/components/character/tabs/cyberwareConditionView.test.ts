// Issues #293, #495: Cyberware tab view model for destroyed / repair / medical-grade (medical-grade 50eb PDF p.925; p.895 sell 0).
import { describe, it, expect } from 'vitest';
import { SYN_ITEM_REPAIR } from '@shared/data/__fixtures__/syntheticCatalog';
import { REPAIR_ERRORS } from '@shared/data/itemRepair';
import type { ItemRepairRow } from '@shared/types/gamedata';
import { makeCyberwareLookup, readCyberware, validateInstall, type CyberwareRowInput } from '@shared/data/cyberwareInstall';
import {
  canReplaceWithMedicalGrade,
  destroyConfirmText,
  hostedOptionText,
  inactiveLabel,
  injuryHints,
  medicalGradeConfirmText,
  pooledDestroyedLabel,
  repairHintLine,
  requirementInstallTitle,
  sellLabel,
} from './cyberwareConditionView';

const lookup = makeCyberwareLookup([
  { name: 'Cybereye', foundational: true, slots_provided: 3, max_per_character: 2 },
  { name: 'Cyberarm', foundational: true, slots_provided: 4, max_per_character: 2 },
  { name: 'Neural Link', foundational: true, slots_provided: 5 },
  { name: 'MicroOptics', requires: 'Cybereye' },
]);

let tick = 0;
function row(id: string, item_name: string, equipped: 0 | 1, slot: string | null, item_data: string | null = null): CyberwareRowInput {
  tick += 1;
  return { id, item_name, item_data, equipped, slot, acquired_at: `2026-01-01T00:00:${String(tick).padStart(2, '0')}.000Z` };
}
const D = '{"destroyed":true}';

function stateOf(rows: CyberwareRowInput[], id: string) {
  const s = readCyberware(rows, lookup).find((x) => x.id === id);
  if (!s) throw new Error(`no state ${id}`);
  return s;
}

describe('repairHintLine (#495)', () => {
  const TABLE = SYN_ITEM_REPAIR as unknown as ItemRepairRow[];
  const line = (data: object, price: number | null, item?: object, table = TABLE) => (
    repairHintLine({ item_name: 'Cybereye', item_data: JSON.stringify(data), purchase_price: price }, item, table));
  const dv = (category: string) => TABLE.find((r) => r.category === category)!.dv;

  it('names the skill, and DV and time of the price category; the catalog price wins over the stored one', () => {
    expect(line({ cost: 500 }, 500)).toContain(`Cybertech check, DV${dv('expensive')}, `);
    expect(line({ cost: 500 }, 500, { cost: 100 })).toContain(`DV${dv('premium')}, `);
    expect(line({ cost: 100, medical_grade: true }, 50, { cost: 100 })).toContain(`DV${dv('costly')}, `);
  });
  it('says why there is none, and how far an open one is', () => {
    expect(line({}, null)).toBe(REPAIR_ERRORS.NO_PRICE);
    expect(line({ cost: 100 }, 100, undefined, [])).toBe(REPAIR_ERRORS.NO_TABLE);
    expect(line({ cost: 100, repair_job: { hours: 26, by: 'self' } }, 100)).toContain('Being repaired: 1 day 2 hours left. ');
    expect(line({ cost: 100, repair_job: { hours: 1, by: 'other', failed: true } }, 100)).toContain('1 hour left (the check failed)');
  });
});

describe('labels', () => {
  it('pooled "k of N destroyed" only when 0 < k < N', () => {
    expect(pooledDestroyedLabel(0, 2)).toBeNull();
    expect(pooledDestroyedLabel(1, 2)).toBe('1 of 2 destroyed');
    expect(pooledDestroyedLabel(2, 2)).toBeNull();
  });

  it('a destroyed row is thrown away, not sold', () => {
    expect(sellLabel(true)).toBe('Throw away');
    expect(sellLabel(false)).toBe('Sell');
  });

  it('confirm texts', () => {
    expect(destroyConfirmText('Cybereye', 'left'))
      .toBe('Mark Cybereye (left) destroyed? It stops working until repaired; its options stay installed but inactive.');
    expect(medicalGradeConfirmText('Cyberarm', 'right', 2))
      .toBe('Replace Cyberarm (right) with medical-grade for 50eb? 2 options go back to the inventory; no option slots; no Humanity Loss.');
    expect(medicalGradeConfirmText('Cybereye', 'left', 1))
      .toBe('Replace Cybereye (left) with medical-grade for 50eb? 1 option goes back to the inventory; no option slots; no Humanity Loss.');
    expect(medicalGradeConfirmText('Cybereye', 'left', 0))
      .toBe('Replace Cybereye (left) with medical-grade for 50eb? No options to return; no option slots; no Humanity Loss.');
  });
});

describe('inactiveLabel', () => {
  it('option of a destroyed Cybereye reads "foundation destroyed"; the eye reads "destroyed"', () => {
    tick = 0;
    const rows = [row('eye-l', 'Cybereye', 1, 'left', D), row('micro-l', 'MicroOptics', 1, 'left')];
    expect(inactiveLabel(stateOf(rows, 'eye-l'))).toBe('inactive: destroyed');
    expect(inactiveLabel(stateOf(rows, 'micro-l'), true)).toBe('inactive: foundation destroyed');
    expect(inactiveLabel(stateOf(rows, 'micro-l'), false)).toBe('inactive: its foundation does not work');
  });

  it('working and uninstalled rows have no label', () => {
    tick = 0;
    const rows = [row('eye-l', 'Cybereye', 1, 'left'), row('eye-x', 'Cybereye', 0, null, D)];
    expect(inactiveLabel(stateOf(rows, 'eye-l'))).toBeNull();
    expect(inactiveLabel(stateOf(rows, 'eye-x'))).toBeNull();
  });
});

describe('canReplaceWithMedicalGrade', () => {
  it('installed destroyed Cybereye / Cyberarm yes; intact, uninstalled or Neural Link no', () => {
    tick = 0;
    const rows = [
      row('eye-l', 'Cybereye', 1, 'left', D),
      row('eye-r', 'Cybereye', 1, 'right'),
      row('arm-x', 'Cyberarm', 0, null, D),
      row('arm-l', 'Cyberarm', 1, 'left', D),
      row('nl', 'Neural Link', 1, null, D),
    ];
    expect(canReplaceWithMedicalGrade(stateOf(rows, 'eye-l'))).toBe(true);
    expect(canReplaceWithMedicalGrade(stateOf(rows, 'arm-l'))).toBe(true);
    expect(canReplaceWithMedicalGrade(stateOf(rows, 'eye-r'))).toBe(false);
    expect(canReplaceWithMedicalGrade(stateOf(rows, 'arm-x'))).toBe(false);
    expect(canReplaceWithMedicalGrade(stateOf(rows, 'nl'))).toBe(false);
  });
});

describe('injuryHints', () => {
  const TREAT = (n: string, f: string) => `${n}: treat it before installing a ${f} or its options; a Quick Fix is not enough (Core PDF p.111, p.227).`;
  const LOST_EYE = `${TREAT('Lost Eye', 'Cybereye')} The Injury Effect still applies to cyberware; Cybertech can Quick Fix or Treat it.`;

  it('active Lost Eye with two installed Cybereyes, left destroyed: one line, one shortcut (R)', () => {
    tick = 0;
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left', D), row('eye-r', 'Cybereye', 1, 'right')], lookup);
    expect(injuryHints([{ name: 'lost eye', treated: false }, { name: 'Lost Eye' }], states)).toEqual([
      { foundation: 'Cybereye', lines: [LOST_EYE], targets: [{ id: 'eye-r', label: 'Mark destroyed (R)' }] },
    ]);
  });

  it('#533: offers only the side that is hurt', () => {
    tick = 0;
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left'), row('eye-r', 'Cybereye', 1, 'right')], lookup);
    const targets = (...sides: (string | undefined)[]) => injuryHints(sides.map((side) => ({ name: 'Lost Eye', side })), states)[0].targets.map((t) => t.id);
    expect([targets('left'), targets('left', 'right'), targets(undefined), targets('left', undefined)]).toEqual([['eye-l'], ['eye-l', 'eye-r'], ['eye-l', 'eye-r'], ['eye-l', 'eye-r']]);
  });

  it('#315: gives the hint when the foundation is not installed yet, without a shortcut', () => {
    tick = 0;
    const states = readCyberware([row('arm-x', 'Cyberarm', 0, null)], lookup);
    expect(injuryHints([{ name: 'Lost Eye' }, { name: 'Broken Arm' }], states)).toEqual([
      { foundation: 'Cybereye', lines: [TREAT('Lost Eye', 'Cybereye')], targets: [] },
      { foundation: 'Cyberarm', lines: [TREAT('Broken Arm', 'Cyberarm')], targets: [] },
    ]);
  });

  it('#584: an injury for a minute is said to end by itself, unless a lasting one of that name is there too', () => {
    const until = { encounter: 'e', round: 21 };
    expect(injuryHints([{ name: 'Damaged Eye', until }], [])[0].lines).toEqual([
      'Damaged Eye: ends by itself after a minute; until then no Cybereye or its options can be installed (Core PDF p.111).']);
    expect(injuryHints([{ name: 'Damaged Eye', until }, { name: 'Damaged Eye' }], [])[0].lines).toEqual([TREAT('Damaged Eye', 'Cybereye')]);
  });

  it('treated injuries and unknown names give no hint', () => {
    tick = 0;
    const states = readCyberware([row('eye-l', 'Cybereye', 1, 'left'), row('arm-x', 'Cyberarm', 0, null)], lookup);
    expect(injuryHints([
      { name: 'Lost Eye', treated: true },
      { name: '<b>Lost Eye</b>' },
    ], states)).toEqual([]);
    expect(injuryHints(undefined, states)).toEqual([]);
  });
});

describe('inactiveLabel from derived prerequisites (#477)', () => {
  const prereqLookup = makeCyberwareLookup([
    { name: 'Cyberarm', foundational: true, slots_provided: 4, max_per_character: 2 },
    { name: 'Cyberleg', foundational: true, slots_provided: 3, max_per_character: 2 },
    { name: '[EXAMPLE] Chrome Skin', type: 'cyberlimbs', requires: 'Cyberarm or Cyberleg', limb_type: 'covering', slot_cost: 0 },
    { name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', description: 'Multiple installations stack.' },
    { name: '[EXAMPLE] Frame Omega', type: 'borgware', requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits' },
    { name: '[EXAMPLE] Odd Frame', type: 'borgware', requires: 'BODY 8 and [EXAMPLE] Unknown' },
  ]);
  const stateIn = (rows: CyberwareRowInput[], id: string) => {
    const s = readCyberware(rows, prereqLookup).find((x) => x.id === id);
    if (!s) throw new Error(`no state ${id}`);
    return s;
  };

  it('a frame with a missing kit -> needs BODY 8, 2x kit', () => {
    const rows = [row('k1', '[EXAMPLE] Muscle Graft Kit', 1, null), row('f', '[EXAMPLE] Frame Omega', 1, null)];
    const s = stateIn(rows, 'f');
    expect(s.inactiveReason).toBe('requirement_missing');
    expect(inactiveLabel(s)).toBe('inactive: needs BODY 8, 2x [EXAMPLE] Muscle Graft Kit');
  });

  it('a covering whose installed_in was lost -> invalid placement', () => {
    const rows = [row('a', 'Cyberarm', 1, 'left'), row('l', 'Cyberleg', 1, 'left'), row('c', '[EXAMPLE] Chrome Skin', 1, 'left')];
    expect(inactiveLabel(stateIn(rows, 'c'))).toBe('inactive: invalid placement');
  });

  it('a covering with no cyberlimb -> needs Cyberarm or Cyberleg (not the raw text)', () => {
    const rows = [row('c', '[EXAMPLE] Chrome Skin', 1, 'left')];
    const s = stateIn(rows, 'c');
    expect(s.inactiveReason).toBe('parent_missing');
    expect(inactiveLabel(s)).toBe('inactive: needs Cyberarm or Cyberleg');
  });

  it('an unreadable prerequisite -> requirements unreadable', () => {
    const s = stateIn([row('o', '[EXAMPLE] Odd Frame', 1, null)], 'o');
    expect(s.inactiveReason).toBe('requirement_missing');
    expect(inactiveLabel(s)).toBe('inactive: requirements unreadable');
  });
});

describe('Cyberware tab install texts (#477)', () => {
  const l = makeCyberwareLookup([
    { name: 'Cyberarm', foundational: true, slots_provided: 4 },
    { name: 'Cyberleg', foundational: true, slots_provided: 3 },
    { name: '[EXAMPLE] Chrome Skin', type: 'cyberlimbs', requires: 'Cyberarm or Cyberleg', limb_type: 'covering' },
    { name: '[EXAMPLE] Odd Frame', type: 'borgware', requires: 'BODY 8 and [EXAMPLE] Unknown' },
  ]);

  it('a hosted option names its derived hosts; an unreadable one says so', () => {
    expect(hostedOptionText(l('[EXAMPLE] Chrome Skin')!)).toBe('Install from Cyberarm or Cyberleg');
    expect(hostedOptionText(l('[EXAMPLE] Odd Frame')!)).toBe('Requirements could not be read');
  });

  it('prerequisite failures get the server texts; other reasons get no title', () => {
    expect(requirementInstallTitle('requirement_missing')).toBe('Install the required cyberware first');
    expect(requirementInstallTitle('stat_too_low')).toBe('A STAT requirement is not met');
    expect(requirementInstallTitle('stat_unknown')).toBe('Character STAT is not set');
    expect(requirementInstallTitle('natural_limb_taken')).toBe('A natural limb holds only one piece of cyberware');
    expect(requirementInstallTitle('side_taken')).toBeNull();
  });

  it('the client check for a frame reads the character stats (Install title)', () => {
    const fl = makeCyberwareLookup([
      { name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', description: 'Multiple installations stack.' },
      { name: '[EXAMPLE] Frame Omega', type: 'borgware', requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits' },
    ]);
    const rows = [row('k1', '[EXAMPLE] Muscle Graft Kit', 1, null), row('k2', '[EXAMPLE] Muscle Graft Kit', 1, null),
      row('f', '[EXAMPLE] Frame Omega', 0, null)];
    const states = readCyberware(rows, fl);
    const title = (stats: Record<string, unknown>) => {
      const check = validateInstall(states, 'f', undefined, { stats });
      return check.ok ? null : requirementInstallTitle(check.reason);
    };
    expect(title({ BODY: 7 })).toBe('A STAT requirement is not met');
    expect(title({})).toBe('Character STAT is not set');
    expect(title({ BODY: 8 })).toBeNull();
  });
});
