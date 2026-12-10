// #471: STAT display through effectiveStat (lowered EMP) and the linked-STAT lookup. Invented [EXAMPLE] data only.
import { describe, it, expect } from 'vitest';
import { linkedStat, statDisplay, statDisplayText } from './statDisplay';
import { buildSkillCatalogMap } from '@shared/rules/improvement';

const ctx = { armorPenalty: 0, humanity: 44 };

describe('statDisplay (#471)', () => {
  it('EMP lowered by Humanity shows its base; other STATs unchanged; unknown base -> null', () => {
    expect(statDisplay('EMP', 8, ctx)).toEqual({ value: 4, base: 8 });
    expect(statDisplayText(statDisplay('EMP', 8, ctx))).toBe('4 (base 8)');
    expect(statDisplay('REF', 8, ctx)).toEqual({ value: 8 });
    expect(statDisplayText(statDisplay('REF', 8, ctx))).toBe('8');
    expect(statDisplay('EMP', undefined, ctx)).toEqual({ value: null });
    expect(statDisplayText(statDisplay('EMP', undefined, ctx))).toBe('—');
    expect(statDisplay('EMP', 4, { armorPenalty: 0, humanity: 80 })).toEqual({ value: 4 });
  });
});

describe('linkedStat (#471, S3)', () => {
  it('catalog row first, then the sheet entry; only CPR_STATS keys', () => {
    expect(linkedStat({ name: 'Handgun', stat: 'COOL' }, buildSkillCatalogMap([{ name: 'Handgun', stat: 'REF' }]))).toBe('REF');
    expect(linkedStat({ name: '[EXAMPLE] Skill', stat: 'dex' }, buildSkillCatalogMap([{ name: '[EXAMPLE] Skill', stat: 'xyz' }]))).toBe('DEX');
    expect(linkedStat({ name: '[EXAMPLE] Skill', stat: '__proto__' }, buildSkillCatalogMap([]))).toBeUndefined();
    expect(linkedStat({ name: '[EXAMPLE] Skill', stat: undefined }, buildSkillCatalogMap([]))).toBeUndefined();
    expect(linkedStat({ name: 'Language (Japanese)', stat: '' }, buildSkillCatalogMap([{ name: 'Language', stat: 'INT' }]))).toBe('INT');
  });
});
