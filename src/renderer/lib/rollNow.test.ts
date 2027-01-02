// #471 Phase 4 (plan .omc/02_plans/resolved/issue-471.md): Roll Now planning. Invented [EXAMPLE] data only.
import { describe, it, expect } from 'vitest';
import { opposedOf, planRollNow, rollNowBody, shouldApplyRollAnswer, ROLL_NOW_ERRORS, gmStatNote } from './rollNow';
import type { RollNowCharacter } from './rollNow';
import { parsePlayerRollFence, parseRollRequestFence } from './mechanicsDispatcher';
import { rollRawDice, serializePlayerRoll } from './diceClient';
import { diceTrayRollBody, playerRollFromServer } from './diceTrayRoll';
import { buildSkillCatalogMap } from '@shared/rules/improvement';
import type { RngFn } from '@shared/dice/index.js';

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

const fence = (json: string) => `<!--ROLL_REQUEST\n${json}\nROLL_REQUEST-->`;
const req = (json: string) => {
  const r = parseRollRequestFence(fence(json));
  if (!r) throw new Error('fence did not parse');
  return r;
};

const CHAR = {
  stats: { REF: 8, COOL: 5, INT: 6, DEX: 7, EMP: 8 },
  humanity: 44,
  role: 'Solo',
  role_ability_rank: 4,
  skills: [
    { name: 'Handgun', level: 4, stat: 'REF' },
    { name: 'Perception', level: 5, stat: 'INT' },
    { name: 'Persuasion', level: 3, stat: 'EMP' },
    { name: '[EXAMPLE] Odd Skill', level: 2, stat: '' },
  ],
} as unknown as RollNowCharacter;

const MAP = buildSkillCatalogMap([
  { name: 'Handgun', stat: 'REF' },
  { name: 'Perception', stat: 'INT' },
  { name: 'Stealth', stat: 'DEX' },
  { name: 'Language', stat: 'INT' },
]);

const CANNED = {
  d10Roll: 6, total: 18, critical: false, fumble: false, success: true,
  stat: 8, base_stat: 8, modifier: 0, applied_modifiers: [],
};

describe('planRollNow (#471)', () => {
  it('wrong GM STAT: the linked STAT wins, with a note; the server answer becomes the chat block', () => {
    const plan = planRollNow(req('{"label":"[EXAMPLE] Shoot","dice":"1d10","stat":"COOL","skill":"Handgun","dv":13}'), CHAR, MAP);
    expect(plan).toEqual({
      kind: 'server', label: '[EXAMPLE] Shoot', statName: 'REF', skillLevel: 4, modifiers: [], dv: 13, gmStatIgnored: 'COOL', skillName: 'Handgun',
    });
    expect(gmStatNote('COOL', 'REF')).toBe('GM named COOL; rolled with the linked STAT REF');
    if (plan.kind !== 'server') throw new Error('expected server');
    const { block } = playerRollFromServer(CANNED, plan.label, plan.skillLevel, plan.dv);
    expect(block).toMatchObject({ total: 18, stat: 8, skill: 4, hit: true, dv: 13 });
  });

  it('a bare specialty skill: the one on the sheet, refused with several, level 0 with none (#496)', () => {
    const planFor = (skills: object[]) => planRollNow(req('{"label":"[EXAMPLE] Read","skill":"Language","dv":13}'), { ...CHAR, skills } as unknown as RollNowCharacter, MAP);
    const lang = (name: string, level: number) => ({ name, level, stat: 'INT' });
    expect(planFor([lang('Language (LangA)', 4), lang('Language (LangB)', 0)])).toMatchObject({ kind: 'server', statName: 'INT', skillLevel: 4 });
    expect(planFor([lang('Language (LangA)', 4), lang('Language (LangB)', 1)])).toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.WHICH_SPECIALTY });
    expect(planFor([lang('Language (LangA)', 4), lang('Language', 2)])).toMatchObject({ skillLevel: 2 });
    expect(planFor([])).toMatchObject({ kind: 'server', statName: 'INT', skillLevel: 0 });
  });

  it('#550: a specialty known only from a Skill Chip is rolled at level 0, and counts beside one on the sheet', () => {
    const planFor = (skills: object[], skill: string) => planRollNow(
      req(`{"label":"[EXAMPLE] Read","skill":"${skill}","dv":13}`), { ...CHAR, skills } as unknown as RollNowCharacter, MAP, [{ skill: 'Language (LangB)', level: 3 }],
    );
    const a = { name: 'Language (LangA)', level: 4, stat: 'INT' };
    expect(planFor([], 'Language')).toMatchObject({ kind: 'server', statName: 'INT', skillLevel: 0, skillName: 'Language (LangB)' });
    expect(planFor([], 'Language (LangB)')).toMatchObject({ kind: 'server', statName: 'INT', skillLevel: 0, skillName: 'Language (LangB)' });
    expect(planFor([a], 'Language')).toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.WHICH_SPECIALTY });
    expect(planFor([{ ...a, name: 'Language (LangB)', level: 0 }], 'Language')).toMatchObject({ skillName: 'Language (LangB)' });
  });

  it('skill only: the linked STAT (not 0)', () => {
    const plan = planRollNow(req('{"label":"[EXAMPLE] Spot","skill":"Perception"}'), CHAR, MAP);
    expect(plan).toMatchObject({ kind: 'server', statName: 'INT', skillLevel: 5 });
    expect(plan).not.toHaveProperty('gmStatIgnored');
  });

  it('EMP skill plans EMP; the server answer for Humanity 44 shows stat 4, base 8', () => {
    const plan = planRollNow(req('{"label":"[EXAMPLE] Talk","skill":"Persuasion"}'), CHAR, MAP);
    expect(plan).toMatchObject({ kind: 'server', statName: 'EMP', skillLevel: 3 });
    const out = playerRollFromServer({ ...CANNED, stat: 4, base_stat: 8, total: 13 }, 'x', 3);
    expect(out.block.stat).toBe(4);
    expect(out.baseStat).toBe(8);
  });

  it('catalog-only skill: catalog STAT at level 0; a specialisation resolves through the base', () => {
    expect(planRollNow(req('{"label":"[EXAMPLE] Sneak","skill":"Stealth"}'), CHAR, MAP))
      .toMatchObject({ kind: 'server', statName: 'DEX', skillLevel: 0 });
    expect(planRollNow(req('{"label":"[EXAMPLE] Read","skill":"Language (Japanese)"}'), CHAR, MAP))
      .toMatchObject({ kind: 'server', statName: 'INT', skillLevel: 0 });
  });

  it('STAT only, unknown skill and known skill without a usable STAT', () => {
    expect(planRollNow(req('{"label":"[EXAMPLE] Fix","stat":"TECH"}'), CHAR, MAP))
      .toMatchObject({ kind: 'server', statName: 'TECH', skillLevel: 0 });
    expect(planRollNow(req('{"label":"[EXAMPLE] Weave","skill":"[EXAMPLE] Basket Weaving"}'), CHAR, MAP))
      .toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.UNKNOWN_SKILL });
    expect(planRollNow(req('{"label":"[EXAMPLE] Weave","skill":"[EXAMPLE] Basket Weaving","stat":"TECH"}'), CHAR, MAP))
      .toMatchObject({ kind: 'server', statName: 'TECH', skillLevel: 0 });
    const odd = planRollNow(req('{"label":"[EXAMPLE] Odd","skill":"[EXAMPLE] Odd Skill","stat":"COOL"}'), CHAR, MAP);
    expect(odd).toMatchObject({ kind: 'server', statName: 'COOL', skillLevel: 2 });
    expect(odd).not.toHaveProperty('gmStatIgnored');
    expect(planRollNow(req('{"label":"[EXAMPLE] Odd","skill":"[EXAMPLE] Odd Skill"}'), CHAR, MAP))
      .toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.UNKNOWN_SKILL });
  });

  it('Death Save: always a raw 1d10 without modifiers, whatever the request carries', () => {
    const cases = [
      '{"label":"Death Save","dice":"1d10"}',
      '{"label":"Death Save","dice":"1d10","stat":"BODY"}',
      '{"label":"[EXAMPLE] death save vs bleed","dice":"2d6","skill":"Handgun","modifiers":[{"label":"[EXAMPLE] Smoke","value":-2}]}',
    ];
    for (const c of cases) {
      expect(planRollNow(req(c), CHAR, MAP)).toEqual({ kind: 'raw', label: req(c).label, count: 1, sides: 10 });
    }
    const block = rollRawDice('Death Save', 1, 10, seq([10]));
    expect(block).toMatchObject({ total: 10, crit: false, fumble: false });
    expect(block.explodingD10).toBeUndefined();
  });

  const MEDIA = { ...CHAR, role: 'Media' } as RollNowCharacter;
  it('role ability is checked first, before a same-named sheet skill', () => {
    const withSkill = { ...CHAR, role: 'Media', skills: [...(CHAR.skills ?? []), { name: 'Credibility', level: 2, stat: 'REF' }] } as RollNowCharacter;
    expect(planRollNow(req('{"label":"[EXAMPLE] Sense","skill":"Credibility"}'), withSkill, MAP))
      .toMatchObject({ kind: 'role', rank: 4 });
  });

  it('an older Role is rolled with its own rank (#503)', () => {
    const gains = (n: number) => Array.from({ length: n }, () => ({}));
    const two = { ...CHAR, role: 'Solo', role_ability_rank: 1, role_ranks: [{ role: 'Media', gains: gains(6) }, { role: 'Solo', gains: gains(1) }] } as RollNowCharacter;
    expect(planRollNow(req('{"label":"[EXAMPLE] Sense","skill":"Credibility"}'), two, MAP)).toMatchObject({ kind: 'role', role: 'Media', rank: 6 });
    expect(planRollNow(req('{"label":"[EXAMPLE] Edge","skill":"Combat Awareness"}'), two, MAP)).toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.NO_ROLE_CHECK });
  });

  it('role ability: a server check with the rank and no STAT (#652); bad rank or role is not a role ability', () => {
    const plan = planRollNow(req('{"label":"[EXAMPLE] Sense","skill":"credibility"}'), MEDIA, MAP);
    expect(plan).toEqual({ kind: 'role', role: 'Media', label: '[EXAMPLE] Sense', rank: 4, modifiers: [] });
    if (plan.kind !== 'role') throw new Error('expected role');
    expect(rollNowBody(plan, 'c1')).toEqual({ role_ability: true, role: 'Media', skill: 4, campaign_id: 'c1' });
    const smoke = { source: 'gm' as const, label: '[EXAMPLE] Smoke', value: -2 };
    expect(rollNowBody({ ...plan, dv: 13, modifiers: [smoke] }, 'c1'))
      .toEqual({ role_ability: true, role: 'Media', skill: 4, campaign_id: 'c1', dv: 13, modifiers: [smoke] });
    for (const [bad, error] of [
      [{ role_ability_rank: 11 }, ROLL_NOW_ERRORS.NO_ROLE_RANK], [{ role_ability_rank: 2.5 }, ROLL_NOW_ERRORS.NO_ROLE_RANK],
      [{ role_ability_rank: undefined }, ROLL_NOW_ERRORS.NO_ROLE_RANK], [{ role: '__proto__' }, ROLL_NOW_ERRORS.UNKNOWN_SKILL],
    ] as const) {
      const c = { ...MEDIA, ...bad } as RollNowCharacter;
      expect(planRollNow(req('{"label":"[EXAMPLE] Sense","skill":"Credibility"}'), c, MAP))
        .toEqual({ kind: 'refused', error });
    }
  });

  it('#564: an Interface request sends the one ability its label names, so the server adds its Boosters', () => {
    const runner = { ...CHAR, role: 'Netrunner' } as RollNowCharacter;
    const body = (label: string, char = runner, skill = 'Interface') => {
      const plan = planRollNow(req(JSON.stringify({ label, skill })), char, MAP);
      if (plan.kind !== 'role') throw new Error('expected role');
      return rollNowBody(plan, 'c1');
    };
    expect(body('Pathfinder check').interface_ability).toBe('pathfinder');
    expect(body('Interface check')).not.toHaveProperty('interface_ability');
    expect(body('Cloak check', MEDIA, 'Credibility')).not.toHaveProperty('interface_ability');
  });

  it('a Role Ability without a check of its own is refused (#501)', () => {
    for (const [role, skill] of [['Solo', 'Combat Awareness'], ['Tech', 'Maker'], ['Medtech', 'Medicine'], ['Exec', 'Teamwork'], ['Lawman', 'Backup'], ['Fixer', 'Operator'], ['Nomad', 'Moto']]) {
      expect(planRollNow(req(JSON.stringify({ label: '[EXAMPLE] Try', skill })), { ...CHAR, role } as RollNowCharacter, MAP))
        .toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.NO_ROLE_CHECK });
    }
  });

  it('the pre-#479 Solo ability name is an unknown skill', () => {
    expect(planRollNow(req('{"label":"[EXAMPLE] Sense","skill":"Combat Sense"}'), CHAR, MAP))
      .toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.UNKNOWN_SKILL });
  });

  it('dice: percentile, raw (modifiers ignored) and refused', () => {
    expect(planRollNow(req('{"label":"[EXAMPLE] Loot","dice":"1d100","dv":40}'), CHAR, MAP))
      .toEqual({ kind: 'percentile', label: '[EXAMPLE] Loot', dv: 40 });
    expect(planRollNow(req('{"label":"[EXAMPLE] Loot","dice":"d%"}'), CHAR, MAP))
      .toEqual({ kind: 'percentile', label: '[EXAMPLE] Loot' });
    expect(planRollNow(req('{"label":"[EXAMPLE] Damage","dice":"2d6","skill":"Handgun","modifiers":[{"label":"[EXAMPLE] Smoke","value":-2}]}'), CHAR, MAP))
      .toEqual({ kind: 'raw', label: '[EXAMPLE] Damage', count: 2, sides: 6 });
    for (const d of ['1d12', '2d100']) {
      expect(planRollNow(req(`{"label":"[EXAMPLE] Odd","dice":"${d}"}`), CHAR, MAP))
        .toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.UNSUPPORTED_DICE });
    }
  });

  it('no character: a stat or skill request is refused NO_CHARACTER; plain dice still roll', () => {
    expect(planRollNow(req('{"label":"[EXAMPLE] Spot","skill":"Perception"}'), null, MAP))
      .toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.NO_CHARACTER });
    expect(planRollNow(req('{"label":"[EXAMPLE] Fix","stat":"TECH"}'), null, MAP))
      .toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.NO_CHARACTER });
    expect(planRollNow(req('{"label":"[EXAMPLE] Damage","dice":"3d6"}'), null, MAP))
      .toEqual({ kind: 'raw', label: '[EXAMPLE] Damage', count: 3, sides: 6 });
  });

  it('GM terms ride on the server plan', () => {
    const plan = planRollNow(req('{"label":"[EXAMPLE] Spot","skill":"Perception","modifiers":[{"label":"[EXAMPLE] Smoke","value":-2}]}'), CHAR, MAP);
    expect(plan).toMatchObject({ kind: 'server', modifiers: [{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }] });
  });

  it('dv comes only from the parsed fence and the body sends it only through validDv', () => {
    const noDv = planRollNow(req('{"label":"[EXAMPLE] Spot","skill":"Perception","dv":0}'), CHAR, MAP);
    expect(noDv).not.toHaveProperty('dv');
    const odd = planRollNow({ label: '[EXAMPLE] Spot', dice: '1d10', skill: 'Perception', dv: 2.5 }, CHAR, MAP);
    expect(odd).not.toHaveProperty('dv');
    const plan = planRollNow(req('{"label":"[EXAMPLE] Spot","skill":"Perception","dv":15}'), CHAR, MAP);
    if (plan.kind !== 'server') throw new Error('expected server');
    expect(diceTrayRollBody({ campaignId: 'c1', statName: plan.statName, stat: 0, skill: plan.skillLevel, dv: plan.dv, terms: [] }))
      .toEqual({ campaign_id: 'c1', stat_name: 'INT', skill: 5, dv: 15 });
  });
});

describe('shouldApplyRollAnswer (#471)', () => {
  it('applies only for the same non-empty campaign while mounted', () => {
    expect(shouldApplyRollAnswer('c1', 'c1', true)).toBe(true);
    expect(shouldApplyRollAnswer('c1', 'c2', true)).toBe(false);
    expect(shouldApplyRollAnswer('c1', null, true)).toBe(false);
    expect(shouldApplyRollAnswer('c1', 'c1', false)).toBe(false);
    expect(shouldApplyRollAnswer('', '', true)).toBe(false);
  });
});

describe('opposed requests (#493)', () => {
  const OPP = '"opposed":{"opponent":"[EXAMPLE] Guard","skill":"Perception","stat":"INT","stat_value":5,"skill_value":4}';
  const opposed = { opponent: '[EXAMPLE] Guard', skill: 'Perception', stat: 'INT', stat_value: 5, skill_value: 4 };

  it('a skill check goes against the person and leaves a DV out', () => {
    const plan = planRollNow(req(`{"label":"Sneak","dice":"1d10","skill":"Stealth","dv":15,${OPP}}`), CHAR, MAP);
    expect(plan).toMatchObject({ kind: 'server', statName: 'DEX', opposed: { ...opposed, player_skill: 'Stealth' } });
    expect(Object.hasOwn(plan, 'dv')).toBe(false);
    if (plan.kind !== 'server') throw new Error('not a server plan');
    expect(rollNowBody(plan, 'c')).toEqual({ campaign_id: 'c', stat_name: 'DEX', skill: 0, skill_name: 'Stealth', opposed: { ...opposed, player_skill: 'Stealth' } });
    expect(rollNowBody(plan, 'c', ['[EXAMPLE] Ears'])).toMatchObject({ skill_name: 'Stealth', cyberware: ['[EXAMPLE] Ears'] }); // #549
  });

  it('an unusable opposed form leaves the request with its DV', () => {
    const plan = planRollNow(req('{"label":"Sneak","dice":"1d10","skill":"Stealth","dv":15,"opposed":{"opponent":"[EXAMPLE] Guard"}}'), CHAR, MAP);
    expect(plan).toMatchObject({ kind: 'server', dv: 15 });
    expect(Object.hasOwn(plan, 'opposed')).toBe(false);
  });

  it('without a STAT or skill for the player it is refused; a Death Save stays raw', () => {
    expect(planRollNow(req(`{"label":"Contest","dice":"1d10",${OPP}}`), CHAR, MAP)).toEqual({ kind: 'refused', error: ROLL_NOW_ERRORS.OPPOSED_CHECK });
    expect(planRollNow(req(`{"label":"Death Save","dice":"1d10",${OPP}}`), CHAR, MAP)).toEqual({ kind: 'raw', label: 'Death Save', count: 1, sides: 10 });
  });

  it('a NET ability keeps its DV: NET contests have their own resolver', () => {
    const runner = { ...CHAR, role: 'Netrunner' } as RollNowCharacter;
    const plan = planRollNow(req(`{"label":"Backdoor","dice":"1d10","skill":"Interface","dv":9,${OPP}}`), runner, MAP);
    expect(plan).toMatchObject({ kind: 'role', dv: 9, ability: 'backdoor' });
    expect(opposedOf(req(`{"label":"Backdoor","dice":"1d10","skill":"Interface","dv":9,${OPP}}`))).toBeUndefined();
    expect(Object.hasOwn(plan, 'opposed')).toBe(false);
  });

  it('the answer becomes a block with both rolls, which survives the chat fence', () => {
    const opponent = { name: 'Guard', skill_name: 'Perception', stat_name: 'INT' as const, total: 18, d10Roll: 9, critical: false, fumble: false, stat: 5, skill: 4, modifier: 0, applied_modifiers: [] };
    const { block } = playerRollFromServer({ ...CANNED, success: true, opposed: { side: 'defender', opponent } }, 'Watch', 4);
    expect(block).toMatchObject({ total: 18, hit: true, opposed: { side: 'defender', name: 'Guard', skill_name: 'Perception', d10: 9, total: 18 } });
    expect(parsePlayerRollFence(serializePlayerRoll(block))).toMatchObject({ hit: true, opposed: block.opposed });
    // what the fence claims about the winner is not believed
    expect(parsePlayerRollFence(serializePlayerRoll({ ...block, hit: false }))?.hit).toBe(true);
    expect(parsePlayerRollFence(serializePlayerRoll({ ...block, opposed: { ...block.opposed!, stat: 90 } }))?.opposed).toBeUndefined();
  });
});
