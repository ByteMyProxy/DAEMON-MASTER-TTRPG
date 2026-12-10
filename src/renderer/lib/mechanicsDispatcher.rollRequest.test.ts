// #468 Phase 4 (plan .omc/02_plans/resolved/issue-468.md): ROLL_REQUEST / PLAYER_ROLL fence parsing (LLM output is
// untrusted). Invented [EXAMPLE] data only.
import { describe, it, expect } from 'vitest';
import { parsePlayerRollFence, parseRollRequestFence } from './mechanicsDispatcher';

const fence = (json: string) => `<!--ROLL_REQUEST\n${json}\nROLL_REQUEST-->`;
const playerFence = (obj: unknown) => `<!--PLAYER_ROLL\n${JSON.stringify(obj)}\nPLAYER_ROLL-->`;

describe('ROLL_REQUEST parsing (#468)', () => {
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
    expect(parseRollRequestFence(fence(`{"label":"x","skill":"${'s'.repeat(51)}"}`))!.skill).toBeUndefined();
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

  it('an old fence without modifiers parses as before; a malformed list is removed', () => {
    expect(parsePlayerRollFence(playerFence(base))).toEqual(base);
    expect(parsePlayerRollFence(playerFence({ ...base, modifiers: 'x' }))).toEqual(base);
  });
});
