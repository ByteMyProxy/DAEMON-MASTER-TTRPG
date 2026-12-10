/**
 * The one roll-expression grammar (#471). A roll context sent with a chat message carries its expression into the
 * GM prompt, so only the exact shapes the app emits are accepted, as an anchored token grammar with bounded digits
 * and no overlapping nested quantifiers (linear matching, CWE-1333):
 * - skill check (`rollSkillCheck`, `playerRollFromServer`):
 *   `1d10(d) [+crit(x) |-fumble(x) ]+ stat(s) + skill(k) + mod(m)`
 * - raw dice (`rollRawDice`, 1-20 d6 or d10): `NdS(a+b+...) = T`
 * - percentile (`rollPercentileBlock`): `1d100(tens T ones O) = N`
 * A new emitter shape must extend this pattern and its emitter test (`expression.test.ts`).
 */
export const ROLL_EXPRESSION_RE =
  /^(?:1d10\(\d{1,2}\) (?:\+crit\(\d{1,2}\) |-fumble\(\d{1,2}\) )?\+ stat\(\d{1,2}\) \+ skill\(\d{1,2}\) \+ mod\(-?\d{1,3}\)|\d{1,2}d(?:6|10)\(\d{1,2}(?:\+\d{1,2}){0,19}\) = \d{1,3}|1d100\(tens \d ones \d\) = \d{1,3})$/;
