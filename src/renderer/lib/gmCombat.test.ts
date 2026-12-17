// #472: GM chat combat changes are planned into bounded server-route calls; refusals use fixed texts only.
import { describe, it, expect, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { DAMAGE_ROUTE_ERRORS } from '@shared/combat/damageErrors';
import type { MechanicsBlock, StateMutation } from '@shared/types/chat';
import {
  GM_COMBAT_ERRORS, GM_COMBAT_NOTES, GM_MAX_AMOUNT, applyGmCombat, planGmCombat, runGmCombat,
} from './gmCombat';
import type { GmCombatCall } from './gmCombat';
import { isValidMechanicsBlock } from './mechanicsDispatcher';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const hp = (delta: number): StateMutation => ({ field: 'combat.hp', delta });
const roll = (result: 'HIT' | 'MISS' | 'CRITICAL') => ({ skill: '[EXAMPLE] Handgun', base: 14, dv: 13, result });
const refused = (text: string) => ({ kind: 'refused', text });
const note = (text: string) => ({ kind: 'note', text });

describe('planGmCombat (#472)', () => {
  it('a damage block makes one /damage call (torso -> body) and ignores the HP/armor deltas', () => {
    const { calls, results } = planGmCombat({
      damage: { amount: 8, location: 'Torso', armor_remaining: 4 },
      state_mutations: [hp(-6), { field: 'combat.armorBody.current', delta: -2 }],
    });
    expect(calls).toEqual([{ path: '/api/game/damage', body: { amount: 8, location: 'body', attack_kind: 'ranged' } }]);
    expect(results).toEqual([note(GM_COMBAT_NOTES.DELTA_IGNORED)]);
  });

  // Epic #478 review: the attack kind decides SP halving on the server, so it is always sent with a GM hit.
  it('passes a valid attack_kind through', () => {
    for (const kind of ['ranged', 'melee', 'martial_arts', 'brawling'] as const) {
      const { calls } = planGmCombat({ damage: { amount: 6, location: 'body', attack_kind: kind } });
      expect(calls).toEqual([{ path: '/api/game/damage', body: { amount: 6, location: 'body', attack_kind: kind } }]);
    }
  });

  it('without attack_kind derives it from roll.skill (Melee Weapon, Brawling, Martial Arts), else ranged', () => {
    const kindFor = (skill: string) => planGmCombat({
      roll: { skill, base: 14, dv: 13, result: 'HIT' }, damage: { amount: 6, location: 'body' },
    }).calls[0]?.body.attack_kind;
    expect(kindFor('Melee Weapon')).toBe('melee');
    expect(kindFor(' melee weapon ')).toBe('melee');
    expect(kindFor('Brawling')).toBe('brawling');
    expect(kindFor('Martial Arts')).toBe('martial_arts');
    expect(kindFor('Martial Arts ([EXAMPLE] Style)')).toBe('martial_arts');
    expect(kindFor('Handgun')).toBe('ranged');
    expect(planGmCombat({ damage: { amount: 6, location: 'body' } }).calls[0]?.body.attack_kind).toBe('ranged');
  });

  it('an invalid attack_kind is dropped and the fallback applies; an explicit kind wins over roll.skill', () => {
    const bad = (attack_kind: unknown, skill?: string) => planGmCombat({
      ...(skill !== undefined && { roll: { skill, base: 14, dv: 13, result: 'HIT' as const } }),
      damage: { amount: 6, location: 'body', attack_kind } as unknown as MechanicsBlock['damage'],
    }).calls[0]?.body.attack_kind;
    expect(bad('Melee')).toBe('ranged');
    expect(bad('MELEE')).toBe('ranged');
    expect(bad('sword', 'Melee Weapon')).toBe('melee');
    expect(planGmCombat({
      roll: { skill: 'Melee Weapon', base: 14, dv: 13, result: 'HIT' },
      damage: { amount: 6, location: 'body', attack_kind: 'brawling' },
    }).calls[0]?.body.attack_kind).toBe('brawling');
  });

  it('damage on a MISS makes no call; HIT and CRITICAL make one', () => {
    const miss = planGmCombat({ roll: roll('MISS'), damage: { amount: 8, location: 'body' } });
    expect(miss.calls).toEqual([]);
    expect(miss.results).toEqual([note(GM_COMBAT_NOTES.DAMAGE_ON_MISS)]);
    for (const r of ['HIT', 'CRITICAL'] as const) {
      expect(planGmCombat({ roll: roll(r), damage: { amount: 8, location: 'body' } }).calls).toHaveLength(1);
    }
  });

  it('head, chest and padded/upper-case locations map; others are refused', () => {
    expect(planGmCombat({ damage: { amount: 3, location: ' HEAD ' } }).calls[0]?.body.location).toBe('head');
    expect(planGmCombat({ damage: { amount: 3, location: 'chest' } }).calls[0]?.body.location).toBe('body');
    const leg = planGmCombat({ damage: { amount: 3, location: 'leg' } });
    expect(leg.calls).toEqual([]);
    expect(leg.results).toEqual([refused(GM_COMBAT_ERRORS.LOCATION)]);
  });

  it('combat.hp and armor mutations map to /damage, /heal and /repair-armor', () => {
    const { calls, results } = planGmCombat({
      state_mutations: [hp(-5), hp(4), { field: 'combat.armorHead.current', delta: 2 }, { field: 'combat.armorBody.current', delta: -1 }],
    });
    expect(calls).toEqual<GmCombatCall[]>([
      { path: '/api/game/damage', body: { amount: 5 } },
      { path: '/api/game/heal', body: { amount: 4 } },
      { path: '/api/game/repair-armor', body: { location: 'head', amount: 2 } },
    ]);
    expect(results).toEqual([note(GM_COMBAT_NOTES.ARMOR_IGNORED)]);
  });

  it('a fractional or zero delta is NOT_INTEGER; value-only, unknown and wrong-case fields are UNKNOWN_FIELD', () => {
    const { calls, results } = planGmCombat({
      state_mutations: [hp(-2.5), hp(0), { field: 'combat.hp', value: 5 }, { field: 'combat.mana', delta: -1 }],
    });
    expect(calls).toEqual([]);
    expect(results).toEqual([
      refused(GM_COMBAT_ERRORS.NOT_INTEGER), refused(GM_COMBAT_ERRORS.NOT_INTEGER),
      refused(GM_COMBAT_ERRORS.UNKNOWN_FIELD), refused(GM_COMBAT_ERRORS.UNKNOWN_FIELD),
    ]);
    const upper = planGmCombat({ state_mutations: [{ field: 'Combat.hp', delta: -1 }] });
    expect(upper.calls).toEqual([]);
    expect(upper.results).toEqual([refused(GM_COMBAT_ERRORS.UNKNOWN_FIELD)]);
  });

  it('caps: six combat.hp -1 give 4 calls and 2 TOO_MANY', () => {
    const { calls, results } = planGmCombat({ state_mutations: Array.from({ length: 6 }, () => hp(-1)) });
    expect(calls).toHaveLength(4);
    expect(results).toEqual([refused(GM_COMBAT_ERRORS.TOO_MANY), refused(GM_COMBAT_ERRORS.TOO_MANY)]);
  });

  it(`caps: amounts above ${GM_MAX_AMOUNT} are TOO_LARGE; ${GM_MAX_AMOUNT} passes`, () => {
    expect(planGmCombat({ state_mutations: [hp(-51)] }).results).toEqual([refused(GM_COMBAT_ERRORS.TOO_LARGE)]);
    expect(planGmCombat({ damage: { amount: 51, location: 'body' } }).results).toEqual([refused(GM_COMBAT_ERRORS.TOO_LARGE)]);
    expect(planGmCombat({ state_mutations: [hp(-50)] }).calls).toEqual([{ path: '/api/game/damage', body: { amount: 50 } }]);
    expect(planGmCombat({ damage: { amount: 50, location: 'body' } }).calls).toHaveLength(1);
  });

  it('a non-integer, zero or negative damage amount is NOT_INTEGER', () => {
    for (const amount of [7.5, 0, -3]) {
      const out = planGmCombat({ damage: { amount, location: 'body' } });
      expect(out.calls).toEqual([]);
      expect(out.results).toEqual([refused(GM_COMBAT_ERRORS.NOT_INTEGER)]);
    }
  });

  it('non-combat mutations are left to the other handlers', () => {
    expect(planGmCombat({ state_mutations: [{ field: 'character.money', delta: 100 }] })).toEqual({ calls: [], results: [] });
  });
});

describe('runGmCombat (#472)', () => {
  const calls: GmCombatCall[] = [
    { path: '/api/game/damage', body: { amount: 5 } },
    { path: '/api/game/heal', body: { amount: 2 } },
    { path: '/api/game/repair-armor', body: { location: 'body', amount: 1 } },
  ];

  it('sends the campaign id and builds the text from the response numbers', async () => {
    const post = vi.fn()
      .mockResolvedValueOnce({ hp_before: 30, hp_after: 25, critical_injury: { name: '[EXAMPLE] Bruise\u200B', effect: 'x', body_part: 'body', treated: false } })
      .mockResolvedValueOnce({ hp_before: 25, hp_after: 27, amount_healed: 2 })
      .mockResolvedValueOnce({ location: 'body', sp_before: 10, sp_after: 11 });
    const out = await runGmCombat(CAMPAIGN, calls, post);
    expect(post).toHaveBeenNthCalledWith(1, '/api/game/damage', { campaign_id: CAMPAIGN, amount: 5 });
    expect(out).toEqual([
      { kind: 'applied', text: 'HP 30 → 25, Critical Injury: [EXAMPLE] Bruise' },
      { kind: 'applied', text: 'HP 25 → 27' },
      { kind: 'applied', text: 'Body SP 11' },
    ]);
    expect(out.map((o) => o.text).join(' ')).not.toContain('undefined');
  });

  it('shows a DAMAGE_ROUTE_ERRORS refusal and runs the next call', async () => {
    const post = vi.fn()
      .mockRejectedValueOnce(new ApiError(400, DAMAGE_ROUTE_ERRORS.AMOUNT))
      .mockResolvedValue({ hp_before: 25, hp_after: 27 });
    const out = await runGmCombat(CAMPAIGN, calls.slice(0, 2), post);
    expect(out[0]).toEqual(refused('amount must be an integer between 0 and 1000'));
    expect(out[1]?.kind).toBe('applied');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a world-state refusal shows its fixed text', async () => {
    const post = vi.fn().mockRejectedValueOnce(new ApiError(400, DAMAGE_ROUTE_ERRORS.WORLD_STATE));
    const out = await runGmCombat(CAMPAIGN, calls.slice(0, 1), post);
    expect(out).toEqual([refused('Invalid world state')]);
  });

  it('any other server text or error is Change failed', async () => {
    const post = vi.fn()
      .mockRejectedValueOnce(new ApiError(400, 'Some other server text'))
      .mockRejectedValueOnce(new TypeError('network'));
    const out = await runGmCombat(CAMPAIGN, calls.slice(0, 2), post);
    expect(out).toEqual([refused(GM_COMBAT_ERRORS.FAILED), refused(GM_COMBAT_ERRORS.FAILED)]);
  });

  it('the first 429 stops the batch with one Rate limited line', async () => {
    const post = vi.fn()
      .mockResolvedValueOnce({ hp_before: 30, hp_after: 25 })
      .mockRejectedValueOnce(new ApiError(429, 'Too many requests'))
      .mockResolvedValue({});
    const out = await runGmCombat(CAMPAIGN, calls, post);
    expect(out).toEqual([{ kind: 'applied', text: 'HP 30 → 25' }, refused(GM_COMBAT_ERRORS.RATE_LIMITED)]);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('applyGmCombat runs the plan and appends the local results', async () => {
    const post = vi.fn().mockResolvedValue({ hp_before: 30, hp_after: 26 });
    const out = await applyGmCombat(CAMPAIGN, { damage: { amount: 8, location: 'body' }, state_mutations: [hp(-4)] }, post);
    expect(post).toHaveBeenCalledTimes(1);
    expect(out).toEqual([{ kind: 'applied', text: 'HP 30 → 26' }, note(GM_COMBAT_NOTES.DELTA_IGNORED)]);
  });
});

describe('isValidMechanicsBlock armor_remaining (#472)', () => {
  it('accepts a damage block without armor_remaining and rejects a non-number', () => {
    expect(isValidMechanicsBlock({ damage: { amount: 8, location: 'body' } })).toBe(true);
    expect(isValidMechanicsBlock({ damage: { amount: 8, location: 'body', armor_remaining: 4 } })).toBe(true);
    expect(isValidMechanicsBlock({ damage: { amount: 8, location: 'body', armor_remaining: 'x' } })).toBe(false);
  });

  it('accepts a string attack_kind (unknown ones are dropped by planGmCombat) and rejects a non-string', () => {
    expect(isValidMechanicsBlock({ damage: { amount: 8, location: 'body', attack_kind: 'melee' } })).toBe(true);
    expect(isValidMechanicsBlock({ damage: { amount: 8, location: 'body', attack_kind: 'sword' } } as unknown as MechanicsBlock)).toBe(true);
    expect(isValidMechanicsBlock({ damage: { amount: 8, location: 'body', attack_kind: 3 } })).toBe(false);
  });

  it('rejects dangerous keys anywhere in the block', () => {
    const block = JSON.parse('{"roll":{"skill":"a","base":1,"dv":1,"result":"HIT","__proto__":{}}}') as MechanicsBlock;
    expect(isValidMechanicsBlock(block)).toBe(false);
  });
});
