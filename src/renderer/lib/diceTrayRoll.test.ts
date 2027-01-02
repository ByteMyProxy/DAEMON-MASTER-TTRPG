// #470 (plan A7): the Dice Tray /roll body and the STAT the chat roll block shows.
import { describe, it, expect } from 'vitest';
import { diceTrayChatStat, diceTrayFill, diceTrayRollBody, playerRollFromServer, roleRollBody, validDv } from './diceTrayRoll';
import { buildSkillCatalogMap } from '@shared/rules/improvement';
import { ROLL_EXPRESSION_RE } from '@shared/dice/expression';

describe('diceTrayRollBody (#470)', () => {
  const base = { stat: 8, skill: 4, dv: 15, terms: [] };

  it('active campaign + a picked STAT: campaign_id and stat_name, no stat', () => {
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: 'REF' })).toEqual({ campaign_id: 'c1', stat_name: 'REF', skill: 4, dv: 15 });
  });

  it('active campaign without a STAT key: the free roll, never campaign_id with a bare stat', () => {
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: '_role' })).toEqual({ stat: 8, skill: 4, dv: 15 });
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: undefined })).toEqual({ stat: 8, skill: 4, dv: 15 });
  });

  it('no campaign: the old free roll', () => {
    expect(diceTrayRollBody({ ...base, campaignId: null, statName: 'REF' })).toEqual({ stat: 8, skill: 4, dv: 15 });
  });

  it('#549: the Skill and the claimed pieces go with a campaign STAT check only', () => {
    const own = { ...base, campaignId: 'c1', statName: 'REF', skillName: '[EXAMPLE] Humming' };
    expect(diceTrayRollBody({ ...own, skillName: 'Humming', cyberware: ['[EXAMPLE] Ear'] })).toMatchObject({ skill_name: 'Humming', cyberware: ['[EXAMPLE] Ear'] });
    expect(diceTrayRollBody({ ...own, skillName: 'Humming', cyberware: [] })).not.toHaveProperty('cyberware');
    // a specialty the server's name rule does not take goes by its Skill, and any other name is left out
    expect(diceTrayRollBody({ ...own, skillName: 'Language (Español)' })).toHaveProperty('skill_name', 'Language');
    for (const skillName of ['Ñandú', '', undefined]) expect(diceTrayRollBody({ ...own, skillName, cyberware: ['a'] })).toEqual({ campaign_id: 'c1', stat_name: 'REF', skill: 4, dv: 15 });
    expect(diceTrayRollBody({ ...own, campaignId: null, skillName: 'Humming', cyberware: ['a'] })).toEqual({ stat: 8, skill: 4, dv: 15 });
  });

  it('terms are sent only when present', () => {
    const terms = [{ source: 'manual' as const, label: '[EXAMPLE] Help', value: 1 }];
    expect(diceTrayRollBody({ ...base, campaignId: undefined, statName: undefined, terms }).modifiers).toEqual(terms);
  });
});

describe('diceTrayChatStat (#470)', () => {
  it('the echoed effective stat wins, with its base when it differs', () => {
    expect(diceTrayChatStat({ stat: 4, base_stat: 8 }, 8)).toEqual({ stat: 4, base_stat: 8 });
    expect(diceTrayChatStat({ stat: 8, base_stat: 8 }, 8)).toEqual({ stat: 8 });
    expect(diceTrayChatStat({}, 6)).toEqual({ stat: 6 });
    expect(diceTrayChatStat({ stat: 'x', base_stat: 99 }, 6)).toEqual({ stat: 6 });
  });
});

describe('#471: optional DV, server roll block, free-roll fill', () => {
  const base = { stat: 8, skill: 4, terms: [] };

  it('dv is sent only as a finite integer >= 1', () => {
    for (const dv of [undefined, Number.NaN, 0, 2.5, -3, Number.POSITIVE_INFINITY]) {
      expect(Object.hasOwn(diceTrayRollBody({ ...base, campaignId: 'c1', statName: 'REF', dv }), 'dv')).toBe(false);
    }
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: 'REF', dv: 13 }).dv).toBe(13);
    expect(validDv(13)).toBe(true);
    expect(validDv('13')).toBe(false);
  });

  it('hand-typed check: a campaign and a STAT select -> stat_name, no stat; no STAT -> free body', () => {
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: 'COOL' })).toEqual({ campaign_id: 'c1', stat_name: 'COOL', skill: 4 });
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: '' })).toEqual({ stat: 8, skill: 4 });
  });

  it('Phase 5: a campaign REF check with a blank DV -> server body without dv', () => {
    expect(diceTrayRollBody({ ...base, campaignId: 'c1', statName: 'REF', dv: undefined }))
      .toEqual({ campaign_id: 'c1', stat_name: 'REF', skill: 4 });
  });

  const resp = { d10Roll: 6, total: 18, critical: false, fumble: false, success: true, stat: 8, base_stat: 8, modifier: 0, applied_modifiers: [] };

  it('playerRollFromServer: server STAT, hit only with a DV, grammar-valid expression', () => {
    const { block, baseStat } = playerRollFromServer(resp, '[EXAMPLE] Shoot', 4, 13);
    expect(block).toMatchObject({ label: '[EXAMPLE] Shoot', total: 18, stat: 8, skill: 4, dv: 13, hit: true, modifiers: [] });
    expect(baseStat).toBeUndefined();
    expect(ROLL_EXPRESSION_RE.test(block.expression)).toBe(true);
    const noDv = playerRollFromServer(resp, '[EXAMPLE] Shoot', 4).block;
    expect(noDv.hit).toBeUndefined();
    expect(noDv.dv).toBeUndefined();
    const lowered = playerRollFromServer({ ...resp, stat: 4, base_stat: 8, modifier: -2,
      applied_modifiers: [{ source: 'wound', label: 'Seriously Wounded', value: -2 }] }, '[EXAMPLE] Talk', 3);
    expect(lowered.baseStat).toBe(8);
    expect(lowered.block).toMatchObject({ stat: 4, modifier: -2, modifiers: [{ source: 'wound', label: 'Seriously Wounded', value: -2 }] });
    expect(lowered.block.expression).toBe('1d10(6) + stat(4) + skill(3) + mod(-2)');
  });

  it('diceTrayFill: free roll sends the lowered EMP; role entry fills 0', () => {
    const map = buildSkillCatalogMap([{ name: 'Persuasion', stat: 'EMP' }, { name: 'Handgun', stat: 'REF' }]);
    const char = { stats: { EMP: 8, REF: 7 }, humanity: 44 };
    const fill = diceTrayFill({ name: 'Persuasion', level: 3, stat: 'EMP' }, char, map);
    expect(fill).toEqual({ stat: '4', statName: 'EMP', skill: '3' });
    expect(diceTrayRollBody({ campaignId: null, statName: fill.statName, stat: Number(fill.stat), skill: 3, terms: [] }))
      .toEqual({ stat: 4, skill: 3 });
    expect(diceTrayFill({ name: 'Handgun', level: 4, stat: 'COOL' }, char, map)).toEqual({ stat: '7', statName: 'REF', skill: '4' });
    expect(diceTrayFill({ name: '[EXAMPLE] Lift', level: 1, stat: 'BODY' }, { stats: { BODY: 6 } }, map, [{ kind: 'add', value: 2 }]))
      .toEqual({ stat: '8', statName: 'BODY', skill: '1' }); // #487
    expect(diceTrayFill({ name: 'Handgun', level: 4, stat: 'REF' }, char, map, [], [{ stat: 'REF', value: 2, drug: '[EXAMPLE] Zip' }]).stat).toBe('9'); // #612
    expect(diceTrayFill({ name: 'Combat Awareness', level: 4, stat: '_role' }, char, map)).toEqual({ stat: '0', statName: '_role', skill: '4' });
    expect(diceTrayFill({ name: '[EXAMPLE] Odd', level: 2, stat: '' }, char, map)).toEqual({ stat: '0', statName: '', skill: '2' });
  });
});

describe('roleRollBody (#652)', () => {
  const terms = [{ source: 'manual' as const, label: '[EXAMPLE] Help', value: 1 }];

  it('the rank only without a campaign, never a STAT; campaign, DV and terms when present', () => {
    expect(roleRollBody({ campaignId: null, rank: 4, terms: [] })).toEqual({ role_ability: true, skill: 4 });
    expect(roleRollBody({ campaignId: 'c1', rank: 4, dv: 13, terms }))
      .toEqual({ role_ability: true, campaign_id: 'c1', dv: 13, modifiers: terms });
    expect(Object.hasOwn(roleRollBody({ campaignId: 'c1', rank: 4, dv: 0, terms: [] }), 'dv')).toBe(false);
  });

  it('the answer reads stat(0) + skill(rank); a total equal to the DV fails as the server says', () => {
    const resp = { d10Roll: 5, total: 9, critical: false, fumble: false, success: false, stat: 0, modifier: 0, applied_modifiers: [] };
    const { block } = playerRollFromServer(resp, '[EXAMPLE] Sense', 4, 9);
    expect(block).toMatchObject({ total: 9, hit: false, expression: '1d10(5) + stat(0) + skill(4) + mod(0)' });
  });
});
