// #468 Phase 4 (plan .omc/02_plans/resolved/issue-468.md): ROLL_REQUEST / PLAYER_ROLL fence parsing (LLM output is
// untrusted). Invented [EXAMPLE] data only.
import { describe, it, expect } from 'vitest';
import { parsePlayerRollFence, parseRollRequestFence } from './mechanicsDispatcher';
import { MAX_SPECIALISED_NAME } from '@shared/rules/improvement';

const fence = (json: string) => `<!--ROLL_REQUEST\n${json}\nROLL_REQUEST-->`;
const playerFence = (obj: unknown) => `<!--PLAYER_ROLL\n${JSON.stringify(obj)}\nPLAYER_ROLL-->`;

describe('ROLL_REQUEST parsing (#468)', () => {
  it('takes the known words of `involves` and leaves the rest out (#532)', () => {
    const read = (involves: unknown) => parseRollRequestFence(fence(JSON.stringify({ label: 'x', involves })))!.involves;
    expect([read(['vision', 'smell', 'hand', 'vision']), read(['smell']), read('vision'), read(undefined)]).toEqual([['vision', 'hand'], undefined, undefined, undefined]);
  });

  it('#742: takes the name of any specialty a character can have', () => {
    const skill = `Local Expert (${'s'.repeat(100)})`;
    expect(parseRollRequestFence(fence(JSON.stringify({ label: 'x', skill })))!.skill).toBe(skill);
  });

  it('parses a valid request with a bounded modifiers list', () => {
    const r = parseRollRequestFence(fence('{"label":"[EXAMPLE] Spot","dice":"1d10","stat":"INT","skill":"Perception","dv":15,'
      + '"modifiers":[{"label":"[EXAMPLE] Smoke","value":-2},{"label":"bad","value":50}]}'));
    expect(r).toEqual({
      label: '[EXAMPLE] Spot', dice: '1d10', stat: 'INT', skill: 'Perception', dv: 15,
      modifiers: [{ source: 'gm', label: '[EXAMPLE] Smoke', value: -2 }],
    });
  });

  it('drops invalid terms and fields and never throws on malformed input', () => {
    expect(parseRollRequestFence(fence('{"label":"x","modifiers":"x"}'))!.modifiers).toEqual([]);
    expect(parseRollRequestFence(fence('{"label":"x","dv":-3}'))!.dv).toBeUndefined();
    expect(parseRollRequestFence(fence('{"label":"x","dv":15.5}'))!.dv).toBeUndefined();
    expect(parseRollRequestFence(fence('{"label":"x"}'))!.dice).toBe('1d10');
    expect(parseRollRequestFence(fence('{"label":"x","dice":"1D10"}'))!.dice).toBe('1d10');
    expect(parseRollRequestFence(fence('{"label":"x","dice":"lots"}'))!.dice).toBe('1d10');
    expect(parseRollRequestFence(fence('{"label":"x","stat":"int"}'))!.stat).toBe('INT');
    expect(parseRollRequestFence(fence('{"label":"x","stat":"constructor"}'))!.stat).toBeUndefined();
    expect(parseRollRequestFence(fence('{"label":"x","skill":42}'))!.skill).toBeUndefined();
    expect(parseRollRequestFence(fence(`{"label":"x","skill":"${'s'.repeat(MAX_SPECIALISED_NAME + 1)}"}`))!.skill).toBeUndefined();
    expect(parseRollRequestFence(fence(`{"label":"${'L'.repeat(150)}"}`))!.label).toHaveLength(100);
    expect(parseRollRequestFence(fence('{"label":"x","extra":1}'))).toEqual({ label: 'x', dice: '1d10', modifiers: [] });
    // label invalid -> null; proto keys -> null; not JSON -> null; not an object -> null
    expect(parseRollRequestFence(fence('{"label":"   "}'))).toBeNull();
    expect(parseRollRequestFence(fence('{"label":7}'))).toBeNull();
    expect(parseRollRequestFence(fence('{"label":"x","__proto__":{"a":1}}'))).toBeNull();
    expect(parseRollRequestFence(fence('{"label":"x","modifiers":[{"label":"y","value":-1,"constructor":1}]}'))).toBeNull();
    expect(parseRollRequestFence(fence('not json'))).toBeNull();
    expect(parseRollRequestFence(fence('[1,2]'))).toBeNull();
  });

  it('drops all GM terms when their sum is outside -20..20', () => {
    const terms = JSON.stringify([-10, -10, -10].map((value, i) => ({ label: `[EXAMPLE] T${i}`, value })));
    expect(parseRollRequestFence(fence(`{"label":"x","modifiers":${terms}}`))!.modifiers).toEqual([]);
    const ok = JSON.stringify([-10, -10].map((value, i) => ({ label: `[EXAMPLE] T${i}`, value })));
    expect(parseRollRequestFence(fence(`{"label":"x","modifiers":${ok}}`))!.modifiers).toHaveLength(2);
  });
});

describe('PLAYER_ROLL parsing (#468)', () => {
  const base = { label: 'x', expression: '1d10(5)', d10: 5, stat: 4, skill: 0, modifier: 3, total: 12, crit: false, fumble: false };

  it('keeps any ROLL_MODIFIER_SOURCES source for display; an unknown source falls back to gm', () => {
    const b = parsePlayerRollFence(playerFence({ ...base, modifiers: [
      { source: 'program', label: '[EXAMPLE] Sword', value: 3 },
      { source: 'aimed', label: 'Aimed Shot', value: -8 },
      { source: 'situational', label: '[EXAMPLE] Fog', value: -2 },
      { source: 'evil', label: '[EXAMPLE] Other', value: 1 },
      { source: 'manual', label: '', value: 1 },
    ] }));
    expect(b!.modifiers).toEqual([
      { source: 'program', label: '[EXAMPLE] Sword', value: 3 },
      { source: 'aimed', label: 'Aimed Shot', value: -8 },
      { source: 'situational', label: '[EXAMPLE] Fog', value: -2 },
      { source: 'gm', label: '[EXAMPLE] Other', value: 1 },
    ]);
  });

  // Epic #478 review: a server-built applied list adds provider terms (aimed, wound, quality) after the bounded
  // request terms, so it is read under the applied bounds, not the request ones.
  it('keeps 12 request terms plus a wound term (13 applied terms)', () => {
    const request = Array.from({ length: 12 }, (_, i) => ({ source: 'manual', label: `[EXAMPLE] T${i}`, value: 0 }));
    const wound = { source: 'wound', label: 'Seriously Wounded', value: -2 };
    const b = parsePlayerRollFence(playerFence({ ...base, modifiers: [...request, wound] }));
    expect(b!.modifiers).toHaveLength(13);
    expect(b!.modifiers![12]).toEqual(wound);
  });

  it('keeps an applied list summing to -24 (request -20 plus a wound term)', () => {
    const terms = [
      { source: 'manual', label: '[EXAMPLE] A', value: -10 },
      { source: 'manual', label: '[EXAMPLE] B', value: -10 },
      { source: 'wound', label: 'Mortally Wounded', value: -4 },
    ];
    expect(parsePlayerRollFence(playerFence({ ...base, modifiers: terms }))!.modifiers).toEqual(terms);
  });

  it('#564: keeps a request sum of +20 beside a stack of Boosters', () => {
    const terms = [['gm', 10], ['gm', 10], ['program', 10], ['program', 6]].map(([source, value]) => ({ source, label: '[EXAMPLE] T', value }));
    expect(parsePlayerRollFence(playerFence({ ...base, modifiers: terms }))!.modifiers).toEqual(terms);
  });

  it('drops all terms when the sum is outside the applied bounds', () => {
    const terms = Array.from({ length: 10 }, (_, i) => ({ source: 'manual', label: `[EXAMPLE] T${i}`, value: -10 }));
    expect(parsePlayerRollFence(playerFence({ ...base, modifiers: terms }))!.modifiers).toBeUndefined();
  });

  it('an old fence without modifiers parses as before; a malformed list is removed', () => {
    expect(parsePlayerRollFence(playerFence(base))).toEqual(base);
    expect(parsePlayerRollFence(playerFence({ ...base, modifiers: 'x' }))).toEqual(base);
  });
});

describe('ROLL_REQUEST dice and PLAYER_ROLL percentile (#471)', () => {
  const dice = (d: unknown) => parseRollRequestFence(fence(JSON.stringify({ label: '[EXAMPLE] Loot', dice: d })))!.dice;

  it('normalises GM dice to NdM: d%/D100/1d100 -> 1d100, d6 -> 1d6; others kept; malformed or absent -> 1d10', () => {
    expect(dice('d%')).toBe('1d100');
    expect(dice('D100')).toBe('1d100');
    expect(dice('1d100')).toBe('1d100');
    expect(dice('d6')).toBe('1d6');
    expect(dice('1d12')).toBe('1d12');
    expect(dice('2D6')).toBe('2d6');
    expect(dice('abc')).toBe('1d10');
    expect(dice('1d10+2')).toBe('1d10');
    expect(dice(100)).toBe('1d10');
    expect(parseRollRequestFence(fence('{"label":"x"}'))!.dice).toBe('1d10');
  });

  const base = { label: '[EXAMPLE] Loot', expression: '1d100(tens 3 ones 7) = 37', d10: 7, stat: 0, skill: 0, modifier: 0, total: 37, crit: false, fumble: false };

  it('keeps a valid percentile, rebuilt as exactly {tens, ones}', () => {
    expect(parsePlayerRollFence(playerFence({ ...base, percentile: { tens: 3, ones: 7 } }))!.percentile).toEqual({ tens: 3, ones: 7 });
    const rebuilt = parsePlayerRollFence(playerFence({ ...base, percentile: { tens: 3, ones: 7, x: 1 } }))!.percentile;
    expect(rebuilt).toEqual({ tens: 3, ones: 7 });
    expect(Object.keys(rebuilt!)).toEqual(['tens', 'ones']);
  });

  it('deletes an array, null, out-of-range, string, fractional or inherited percentile', () => {
    for (const percentile of [[3, 7], null, { tens: 10, ones: 0 }, { tens: '3', ones: 7 }, { tens: 1.5, ones: 7 }, { tens: 3 }]) {
      const block = parsePlayerRollFence(playerFence({ ...base, percentile }))!;
      expect(Object.hasOwn(block, 'percentile')).toBe(false);
    }
    const inherited = parsePlayerRollFence(`<!--PLAYER_ROLL\n${JSON.stringify(base).slice(0, -1)},"percentile":{"__proto__":{"tens":3,"ones":7}}}\nPLAYER_ROLL-->`);
    // hasDangerousKeys refuses the whole fence, or the percentile is deleted: either way no inherited digits survive
    expect(inherited === null || !Object.hasOwn(inherited, 'percentile')).toBe(true);
    const absent = parsePlayerRollFence(playerFence(base))!;
    expect(Object.hasOwn(absent, 'percentile')).toBe(false);
  });
});
