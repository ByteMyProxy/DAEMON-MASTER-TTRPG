// Issue #292 (plan: .omc/02_plans/issue-292.md, Phase 5). The wizard preset (= average) must come from the shared
// parser so every live catalog format gives the Core preset.
import { describe, it, expect } from 'vitest';
import { parseDiceExpression } from './diceUtils';

describe('parseDiceExpression preset for live catalog formats (#292)', () => {
  // '1d6/2 Round up' -> preset 2 (today 1: no Round-up branch, the parseInt fallback reads the leading 1);
  // '1D6/2 round UP' -> 2; '2 (1d6/2 Round up)' -> 2. Hand-computed: 1d6 mean 3.5, /2 = 1.75, rounded up = 2.
  it('"Round up" formats give preset 2', () => {
    expect(parseDiceExpression('1d6/2 Round up').preset).toBe(2);
    expect(parseDiceExpression('1D6/2 round UP').preset).toBe(2);
    expect(parseDiceExpression('2 (1d6/2 Round up)').preset).toBe(2);
  });

  // REGRESSION GUARD (passes today via the parseInt fallback; must stay green after Phase 5 switches to the shared parser)
  it('"N (dice)" formats give the leading number', () => {
    expect(parseDiceExpression('7 (2d6)').preset).toBe(7);
    expect(parseDiceExpression('14 (4d6)').preset).toBe(14);
    expect(parseDiceExpression('3 (1d6)').preset).toBe(3);
    expect(parseDiceExpression('0 (N/A)').preset).toBe(0);
  });

  // REGRESSION GUARD (passes today; must stay green after Phase 5)
  it('bare dice presets are unchanged', () => {
    expect(parseDiceExpression('2d6').preset).toBe(7);
    expect(parseDiceExpression('1d6').preset).toBe(3);
    expect(parseDiceExpression('4d6').preset).toBe(14);
    expect(parseDiceExpression('1d6/2').preset).toBe(2);
    expect(parseDiceExpression('0').preset).toBe(0);
  });
});
