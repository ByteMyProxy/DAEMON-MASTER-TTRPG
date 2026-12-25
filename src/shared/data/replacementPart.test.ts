// #316 (Core PDF p.110, p.226-227): what replaces a lost body part, and a medical-grade ear next to a Cyberaudio Suite.
import { describe, it, expect } from 'vitest';
import { REPLACEMENT_ERRORS, isMedicalGradeRow, lostPartFoundation, readReplacement } from './cyberwareCondition.js';
import { foundationInstances, makeCyberwareLookup, readCyberware, uninstallCascade, validateInstall, type CyberwareRowInput, type Side } from './cyberwareInstall.js';

describe('readReplacement', () => {
  it('knows the five injuries that take a part', () => {
    expect(['Lost Eye', 'Lost Ear', 'Dismembered Arm', 'dismembered hand', 'Dismembered Leg'].map(lostPartFoundation))
      .toEqual(['Cybereye', 'Cyberaudio Suite', 'Cyberarm', 'Cyberarm', 'Cyberleg']);
    for (const other of ['Broken Arm', 'Damaged Eye', '__proto__', null, 7]) expect(lostPartFoundation(other)).toBeUndefined();
  });
  it('reads a complete choice', () => {
    expect(readReplacement({ part: 'cloned' }, 'Lost Eye')).toEqual({ part: 'cloned', bought: false });
    expect(readReplacement({ part: 'medical_grade', side: 'left', bought: true }, 'Lost Eye')).toEqual({ part: 'medical_grade', side: 'left', bought: true });
    expect(readReplacement({ part: 'medical_grade' }, 'Lost Ear')).toEqual({ part: 'medical_grade', bought: false });
  });
  it.each([
    [null, 'INVALID'], [[], 'INVALID'], ['cloned', 'INVALID'], [{}, 'INVALID'], [{ part: 'golden' }, 'INVALID'],
    [{ part: 'cloned', cost: 0 }, 'INVALID'], [{ part: 'cloned', bought: 'no' }, 'INVALID'], [{ part: 'cloned', side: 'top' }, 'INVALID'],
    [{ part: 'medical_grade' }, 'SIDE'], [Object.create({ part: 'cloned' }), 'INVALID'],
  ] as const)('refuses %j', (raw, error) => {
    expect(readReplacement(raw, 'Lost Eye')).toBe(REPLACEMENT_ERRORS[error]);
  });
  it('refuses a side for an ear and any part for an injury that takes none', () => {
    expect(readReplacement({ part: 'medical_grade', side: 'left' }, 'Lost Ear')).toBe(REPLACEMENT_ERRORS.INVALID);
    expect(readReplacement({ part: 'cloned' }, 'Broken Arm')).toBe(REPLACEMENT_ERRORS.NOT_LOST);
  });
});

describe('a medical-grade ear', () => {
  const lookup = makeCyberwareLookup([
    { name: 'Cyberaudio Suite', type: 'cyberaudio', foundational: true, slots_provided: 3, max_per_character: 1 },
    { name: '[EXAMPLE] Tuner', type: 'cyberaudio', requires: 'Cyberaudio Suite' },
  ]);
  const row = (id: string, name: string, equipped: number, data: object | null = null, slot: Side | null = null): CyberwareRowInput =>
    ({ id, item_name: name, item_data: data && JSON.stringify(data), equipped, slot, acquired_at: id });
  const ear = row('1', 'Cyberaudio Suite', 1, { medical_grade: true });

  it('works, is no Suite, and leaves room for one', () => {
    expect(isMedicalGradeRow('Cyberaudio Suite', { medical_grade: true })).toBe(true);
    const states = readCyberware([ear, row('2', 'Cyberaudio Suite', 0), row('3', '[EXAMPLE] Tuner', 0)], lookup);
    expect(states[0]).toMatchObject({ working: true, instanceKey: null });
    expect(foundationInstances(states)).toEqual([]);
    expect(validateInstall(states, '2')).toEqual({ ok: true, side: null });
    expect(validateInstall(states, '3')).toEqual({ ok: false, reason: 'parent_missing' });
  });
  it('does not keep a destroyed Suite going', () => {
    const states = readCyberware([ear, row('2', 'Cyberaudio Suite', 1, { destroyed: true }), row('3', '[EXAMPLE] Tuner', 1), row('4', '[EXAMPLE] Tuner', 0)], lookup);
    expect(states[2]).toMatchObject({ working: false, inactiveReason: 'parent_not_working' });
    expect(validateInstall(states, '4')).toEqual({ ok: false, reason: 'parent_destroyed' });
    expect(uninstallCascade(states, '2')).toEqual(['2', '3']);
    expect(uninstallCascade(states, '1')).toEqual(['1']);
  });
  it('can go back in while a Suite is installed', () => {
    const states = readCyberware([{ ...ear, equipped: 0 }, row('2', 'Cyberaudio Suite', 1)], lookup);
    expect(validateInstall(states, '1')).toEqual({ ok: true, side: null });
  });
});
