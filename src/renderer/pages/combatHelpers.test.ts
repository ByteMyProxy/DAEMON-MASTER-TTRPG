import { describe, it, expect } from 'vitest';
import {
  attackKindOptions, attackStatName, bodyDamageDice, formatTreatmentOptions, getWoundBadge, hasActiveCrackedSkull,
  injuryStatus, martialArtsLevel, skillLevel, stabilizeDvFor, treatmentChoice, weaponAttackKind, woundLabel,
  armorSourceLabel, formatArmorRecovered, parseRepairAmount,
} from './combatHelpers';
import type { ActiveCriticalInjury, CyberpunkCharacter } from '@shared/types/character';
import type { CriticalInjuryRecord } from '@shared/types/gamedata';

function char(partial: Partial<CyberpunkCharacter>): CyberpunkCharacter {
  return { name: 'V', role: 'Solo', ...partial } as CyberpunkCharacter;
}

function injury(partial: Partial<ActiveCriticalInjury>): ActiveCriticalInjury {
  return { name: 'Broken Ribs', effect: 'x', body_part: 'body', treated: false, ...partial };
}

const CATALOG: CriticalInjuryRecord[] = [
  {
    name: 'Broken Ribs', location: 'body', roll: 5, effect: 'x',
    quick_fix: 'Paramedic DV13', treatment: 'Paramedic DV15 or Surgery DV13', death_save_penalty: 0,
  },
];

describe('attack kind helpers', () => {
  it('weapon skill maps to the attack kind', () => {
    expect(weaponAttackKind('Melee Weapon')).toBe('melee');
    expect(weaponAttackKind('Brawling')).toBe('brawling');
    expect(weaponAttackKind('Handgun')).toBe('ranged');
    expect(weaponAttackKind(undefined)).toBe('ranged');
  });

  it('melee kinds use DEX, ranged uses REF', () => {
    expect(attackStatName('ranged')).toBe('REF');
    expect(attackStatName('melee')).toBe('DEX');
    expect(attackStatName('martial_arts')).toBe('DEX');
    expect(attackStatName('brawling')).toBe('DEX');
  });

  it('a ranged weapon offers ranged + unarmed brawling, never melee', () => {
    expect(attackKindOptions('Handgun', true, 0)).toEqual(['ranged', 'brawling']);
  });

  it('martial arts is offered only with the skill', () => {
    expect(attackKindOptions('Melee Weapon', true, 3)).toEqual(['melee', 'brawling', 'martial_arts']);
    expect(attackKindOptions(undefined, false, 0)).toEqual(['brawling']);
  });

  it('a brawling weapon is not listed twice', () => {
    expect(attackKindOptions('Brawling', true, 0)).toEqual(['brawling']);
  });

  it('martialArtsLevel takes the best Martial Arts form', () => {
    const c = char({ skills: [
      { name: 'Martial Arts (Karate)', level: 3, stat: 'DEX' },
      { name: 'martial arts', level: 2, stat: 'DEX' },
      { name: 'Martial Artsy', level: 9, stat: 'DEX' },
    ] });
    expect(martialArtsLevel(c)).toBe(3);
    expect(martialArtsLevel(char({}))).toBe(0);
  });

  it('skillLevel matches case-insensitively', () => {
    const c = char({ skills: [{ name: 'Brawling', level: 4, stat: 'DEX' }] });
    expect(skillLevel(c, 'brawling ')).toBe(4);
    expect(skillLevel(c, 'Evasion')).toBeUndefined();
  });

  it('BODY damage: brawling with a Cyberarm at BODY 4 => 2d6, martial arts ignores it', () => {
    const c = char({ stats: { BODY: 4 } as CyberpunkCharacter['stats'], cyberware: ['Cyberarm'] });
    expect(bodyDamageDice('brawling', c)).toBe('2d6');
    expect(bodyDamageDice('martial_arts', c)).toBe('1d6');
    expect(bodyDamageDice('ranged', c)).toBeNull();
  });

  it('BODY damage: BODY 7 => 3d6, missing BODY => 1d6', () => {
    expect(bodyDamageDice('brawling', char({ stats: { BODY: 7 } as CyberpunkCharacter['stats'] }))).toBe('3d6');
    expect(bodyDamageDice('martial_arts', char({}))).toBe('1d6');
  });

  it('Cracked Skull counts only on the head while its effect is active', () => {
    expect(hasActiveCrackedSkull([injury({ name: 'Cracked Skull', body_part: 'head' })])).toBe(true);
    expect(hasActiveCrackedSkull([injury({ name: 'Cracked Skull', body_part: 'head', quick_fixed: true })])).toBe(false);
    expect(hasActiveCrackedSkull([injury({ name: 'Cracked Skull', body_part: 'body' })])).toBe(false);
  });
});

describe('wound helpers', () => {
  it('max 40: 20 HP is not Seriously Wounded (less than half, rounded up)', () => {
    expect(getWoundBadge(20, 40)).toBeNull();
    expect(getWoundBadge(19, 40)?.label).toBe('SERIOUSLY WOUNDED');
    expect(getWoundBadge(0, 40)?.label).toBe('MORTALLY WOUNDED');
    expect(getWoundBadge(40, 40)).toBeNull();
  });

  it('max 35: 18 light, 17 serious', () => {
    expect(woundLabel(18, 35)).toBe('Lightly Wounded');
    expect(woundLabel(17, 35)).toBe('Seriously Wounded');
    expect(woundLabel(35, 35)).toBe('Full Health');
    expect(woundLabel(0, 35)).toBe('Mortally Wounded');
  });

  it('stabilization DV by wound state', () => {
    expect(stabilizeDvFor(40, 40)).toBeNull();
    expect(stabilizeDvFor(39, 40)).toBe(10);
    expect(stabilizeDvFor(19, 40)).toBe(13);
    expect(stabilizeDvFor(0, 40)).toBe(15);
  });
});

describe('injury helpers', () => {
  it('status: active / quick-fixed / treated', () => {
    expect(injuryStatus(injury({}))).toBe('active');
    expect(injuryStatus(injury({ quick_fixed: true }))).toBe('quick-fixed');
    expect(injuryStatus(injury({ treated: true }))).toBe('treated');
  });

  it('Broken Ribs offers Paramedic DV13 for a Quick Fix', () => {
    const c = treatmentChoice(injury({ quick_fix: 'Paramedic DV13' }), 'quick_fix', []);
    expect(c).toEqual({ ok: true, options: [{ skill: 'Paramedic', dv: 13 }] });
  });

  it('Broken Ribs Treatment offers Paramedic DV15 / Surgery DV13', () => {
    const c = treatmentChoice(injury({ treatment: 'Paramedic DV15 or Surgery DV13' }), 'treatment', []);
    expect(c.ok && formatTreatmentOptions(c.options)).toBe('Paramedic DV15 / Surgery DV13');
  });

  it('N/A Quick Fix is disabled with a reason', () => {
    const c = treatmentChoice(injury({ name: 'Dismembered Arm', quick_fix: 'N/A' }), 'quick_fix', []);
    expect(c).toEqual({ ok: false, reason: 'No Quick Fix for this injury' });
  });

  it('Treatment of a permanently quick-fixable injury is disabled', () => {
    const c = treatmentChoice(
      injury({ name: 'Foreign Object', treatment: 'Quick Fix removes Injury Effect permanently' }), 'treatment', [],
    );
    expect(c).toEqual({ ok: false, reason: 'A Quick Fix heals this injury permanently' });
  });

  it('unreadable text is disabled and the raw text is returned for display', () => {
    const c = treatmentChoice(injury({ quick_fix: 'Cybertech DV13' }), 'quick_fix', []);
    expect(c).toEqual({ ok: false, reason: 'Treatment text not machine-readable: use a manual roll', raw: 'Cybertech DV13' });
  });

  it('a quick-fixed injury cannot be quick-fixed again but can be treated', () => {
    const inj = injury({ quick_fixed: true, quick_fix: 'Paramedic DV13', treatment: 'Surgery DV15' });
    expect(treatmentChoice(inj, 'quick_fix', []).ok).toBe(false);
    expect(treatmentChoice(inj, 'treatment', [])).toEqual({ ok: true, options: [{ skill: 'Surgery', dv: 15 }] });
  });

  it('an old injury without stored text resolves from the catalog (same location + name)', () => {
    expect(treatmentChoice(injury({}), 'treatment', CATALOG)).toEqual({
      ok: true, options: [{ skill: 'Paramedic', dv: 15 }, { skill: 'Surgery', dv: 13 }],
    });
    expect(treatmentChoice(injury({ body_part: 'head' }), 'treatment', CATALOG).ok).toBe(false);
  });
});

describe('armor SP display (#270)', () => {
  it('names the source that sets the SP', () => {
    expect(armorSourceLabel({ current: 10, max: 11 }, { name: '[EXAMPLE] Vest', kind: 'worn' }, [])).toBe('[EXAMPLE] Vest');
  });
  it('shows "no armor" only for an empty inventory source list at SP 0', () => {
    expect(armorSourceLabel({ current: 0, max: 0 }, null, [])).toBe('no armor');
    expect(armorSourceLabel({ current: 0, max: 0 }, null, undefined)).toBeNull();
    expect(armorSourceLabel({ current: 7, max: 7 }, null, [])).toBeNull();
    expect(armorSourceLabel({ current: 7, max: 7 }, undefined, undefined)).toBeNull();
  });
  it('lists recovered SP as name before -> after', () => {
    expect(formatArmorRecovered([
      { inventory_id: 'a', name: '[EXAMPLE] Weave', sp_before: 6, sp_after: 7 },
      { inventory_id: 'b', name: '[EXAMPLE] Plate', sp_before: 3, sp_after: 4 },
    ])).toBe('[EXAMPLE] Weave 6 → 7, [EXAMPLE] Plate 3 → 4');
  });
  it('accepts a repair amount only as an integer 1-50', () => {
    expect(parseRepairAmount('')).toBeUndefined();
    expect(parseRepairAmount('  ')).toBeUndefined();
    expect(parseRepairAmount('1')).toBe(1);
    expect(parseRepairAmount('50')).toBe(50);
    expect(parseRepairAmount('51')).toBeNull();
    expect(parseRepairAmount('0')).toBeNull();
    expect(parseRepairAmount('2.5')).toBeNull();
    expect(parseRepairAmount('-3')).toBeNull();
    expect(parseRepairAmount('abc')).toBeNull();
  });
});
