import { describe, it, expect } from 'vitest';
import { damageRequestBody, damageResultText, damageSummary, injuryNameText, npcDamageBody, parseDamageAmount } from './damageText';
import type { CombatResult } from '@shared/types/combat';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const attack = { hit: true, rollResult: 0, dv: 0, critical: false };

describe('damageRequestBody (#472)', () => {
  it('Direct omits location and attack_kind', () => {
    const body = damageRequestBody(CAMPAIGN, 10, 'direct', 'melee', false);
    expect(body).toEqual({ campaign_id: CAMPAIGN, amount: 10 });
    expect('location' in body).toBe(false);
    expect('attack_kind' in body).toBe(false);
  });

  it('a body or head hit carries its location and attack kind', () => {
    expect(damageRequestBody(CAMPAIGN, 15, 'body', 'ranged', false))
      .toEqual({ campaign_id: CAMPAIGN, amount: 15, location: 'body', attack_kind: 'ranged' });
    expect(damageRequestBody(CAMPAIGN, 6, 'head', 'melee', false))
      .toEqual({ campaign_id: CAMPAIGN, amount: 6, location: 'head', attack_kind: 'melee' });
  });

  it('an interposed shield sends only the amount and the flag', () => {
    expect(damageRequestBody(CAMPAIGN, 7, 'head', 'melee', true))
      .toEqual({ campaign_id: CAMPAIGN, amount: 7, interpose_shield: true });
  });
});

describe('stun weapons and acid (#603)', () => {
  const damage = { armor_sp: 7, penetrating_damage: 0, sp_after_ablation: 5, ablated: 2 };
  it('armor that loses SP is said without a hit to the person, and somebody left at 1 HP is out', () => {
    expect(damageSummary({ ...attack, damage: { ...damage, armor_lowered: true } } as unknown as CombatResult)).toContain('SP 7 → 5');
    expect(damageResultText({ ...attack, damage: { ...damage, penetrating_damage: 6 }, hp_after: 1, unconscious: true } as unknown as CombatResult, 'Vex')).toContain('Unconscious');
  });
});

describe('NPC damage form helpers (#655)', () => {
  it('Direct omits location and attack_kind; a located hit carries both', () => {
    expect(Object.keys(npcDamageBody(4, 'direct', 'melee'))).toEqual(['amount']);
    expect(npcDamageBody(6, 'head', 'melee')).toEqual({ amount: 6, location: 'head', attack_kind: 'melee' });
  });

  it('an amount is a whole number from 1 to 1000', () => {
    expect([' 1 ', '15', '1000'].map(parseDamageAmount)).toEqual([1, 15, 1000]);
    expect(['', '0', '-3', '1.5', '1001', '1e2', '12a', '00012'].map(parseDamageAmount)).toEqual(Array(8).fill(null));
  });
});

describe('damageResultText (#472)', () => {
  it('an attack hit shows raw damage vs SP', () => {
    const r: CombatResult = {
      attack, hp_before: 40, hp_after: 36, death_save_required: false,
      damage: { raw_damage: 15, armor_sp: 11, sp_after_ablation: 10, penetrating_damage: 4, location: 'body', kind: 'attack', effective_sp: 11, multiplier: 1 },
    };
    expect(damageSummary(r)).toBe('raw 15 vs SP 11: HP 40 → 36');
    expect(damageResultText(r, '[EXAMPLE] V')).toBe('[EXAMPLE] V took raw 15 vs SP 11: HP 40 → 36');
  });

  it('direct damage shows the amount only', () => {
    const r: CombatResult = {
      attack, hp_before: 40, hp_after: 30, death_save_required: false,
      damage: { raw_damage: 10, armor_sp: 0, sp_after_ablation: 0, penetrating_damage: 10, kind: 'direct' },
    };
    expect(damageSummary(r)).toBe('10 direct: HP 40 → 30');
  });

  it('a head hit shows the multiplier, and the bonus and injury are appended', () => {
    const r: CombatResult = {
      attack, hp_before: 0, hp_after: 0, death_save_required: true,
      damage: { raw_damage: 9, armor_sp: 0, sp_after_ablation: 0, penetrating_damage: 18, location: 'head', kind: 'attack', multiplier: 2, bonus_damage: 5 },
      critical_injuries: [{ name: '[EXAMPLE]\u200B Ear Ringing', effect: 'x', body_part: 'head', treated: false }, { name: '\u200B', effect: '', body_part: 'head', treated: false }, { name: 'Bruise', effect: '', body_part: 'head', treated: false }],
    };
    expect(damageSummary(r)).toBe('raw 9 vs SP 0 x2: HP 0 → 0 (+5 Critical Injury bonus), Critical Injury: [EXAMPLE] Ear Ringing, Bruise');
  });

  it('never prints undefined for a result without a breakdown', () => {
    const r: CombatResult = { attack, hp_before: 20, hp_after: 17, death_save_required: false };
    expect(damageSummary(r)).toBe('3 direct: HP 20 → 17');
  });
});

describe('injuryNameText', () => {
  it('strips invisible characters and caps at 60 code points', () => {
    expect(injuryNameText(' \u202Eab ')).toBe('ab');
    expect(Array.from(injuryNameText('x'.repeat(100)))).toHaveLength(60);
  });
});
