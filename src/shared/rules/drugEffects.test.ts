// #612: what street drugs do (Core Rulebook PDF p.228-230, p.358-359). Invented [EXAMPLE] drugs and values; the wording is the one the app reads.
import { describe, expect, it } from 'vitest';
import { drugEffectLines, drugEffectsForGM, drugLookup, drugTerms, readDrugRules, shiftStat, streetDrugEffects, NO_DRUG_EFFECTS } from './drugEffects.js';
import { drugName } from './streetDrugs.js';

const P = 'For the duration of the Primary Effect, ';
const drug = (name: string, primary: string, secondary: string) => ({ name, description: `Primary Effect: Lasts 3 Hours. ${primary} Secondary Effect (DV13): If the user wasn't already addicted to ${name}, they are now. ${secondary}` });
const LACE = drug('Veil', `User takes 1d6 Humanity Loss upon taking a dose, which is returned if the user isn't affected by Veil's Secondary Effect. ${P}the user ignores the effects of the Seriously Wounded Wound State.`,
  'While addicted, unless the user is currently experiencing the Primary Effect of Veil, their REF is lowered by 3 points.');
const GLASS = drug('Prism', `${P}The GM will occasionally tell you when you are “flashing out,” meaning you hum. You lose your ability to do an Action on a Turn while in this state.`,
  'While addicted, The GM will occasionally tell you when you are "flashing out," humming, that cause you to lose your ability to do an Action on a Turn while in this state. Its Primary Effect changes: you are instead immune to "flashing out" while experiencing the Primary Effect of Prism.');
const BOOST = drug('Spark', `${P}the user's INT increases by 3 points. This can raise your INT above 8.`, 'While addicted, their INT is lowered by 1 point.');
const SMASH = drug('Froth', 'In game terms this gives the user +3 to the following Skills: Humming, Basket Weaving, and Juggling.',
  'While addicted, the user feels flat and has -1 to the following Skills: Humming, Basket Weaving, and Juggling. While addicted to Froth, your GM will occasionally tell you when you crave more Froth.');
const COKE = drug('Zip', `${P}the user's REF increases by 2 points. ${P}your GM will occasionally tell you when you feel paranoid, and you hum.`,
  'While addicted, their REF is lowered by 4 points, unless the user is currently experiencing the Primary Effect of Zip.');
const gear = [LACE, GLASS, BOOST, SMASH, COKE, { name: 'Lamp', description: '[EXAMPLE] A lamp.' }];
const SKILLS = ['Humming', 'Basket Weaving', 'Juggling', 'Juggling Knives', 'Play Instrument'];
const effects = (on: string[], addictions: string[] = [], rows = gear) => streetDrugEffects({ street_drugs: on.map((name) => ({ name, hours_left: 2 })), addictions }, drugLookup(rows), () => SKILLS);

describe('what a drug does', () => {
  it('raises a STAT while it lasts; an addiction lowers it, for some drugs only without the drug', () => {
    expect(effects(['zip']).stats).toEqual([{ stat: 'REF', value: 2, drug: 'Zip' }]);
    expect(effects([], ['ZIP']).stats).toEqual([{ stat: 'REF', value: -4, drug: 'Zip', addicted: true }]);
    expect(effects(['Zip'], ['Zip']).stats).toEqual([{ stat: 'REF', value: 2, drug: 'Zip' }]);
    expect(effects(['Veil'], ['Veil']).stats).toEqual([]);
    expect(effects([], ['Veil']).stats).toEqual([{ stat: 'REF', value: -3, drug: 'Veil', addicted: true }]);
    expect(effects(['Spark'], ['Spark']).stats.map((s) => s.value)).toEqual([3, -1]);
  });
  it('#614: is found by the name it is stored under, also when the catalog prints it longer or with signs', () => {
    for (const name of ['Zip <New>', `Zip ${'x'.repeat(120)}`]) {
      const long = { ...COKE, name };
      expect(effects([drugName(name)], [], [long]).stats.map((s) => s.value), name).toEqual([2]);
    }
  });
  it('changes the listed Skills, and a specialty of them', () => {
    const both = effects(['Froth'], ['Froth']);
    expect(drugTerms(both, 'Juggling')).toEqual([{ source: 'drug', label: 'Froth', value: 3 }, { source: 'drug', label: 'Addicted: Froth', value: -1 }]);
    expect(drugTerms(both, 'Juggling (Cups)')).toHaveLength(2);
    expect(drugTerms(both, 'Juggling Knives')).toEqual([]);
    expect(both.feels).toEqual([{ drug: 'Froth', kind: 'craving' }]);
  });
  it('flashing out: on the drug; addicted without it, and then no longer on it', () => {
    expect([effects(['Prism']).flash, effects([], ['Prism']).flash, effects(['Prism'], ['Prism']).flash]).toEqual(['Prism', 'Prism', undefined]);
  });
  it('Humanity, a wound that costs nothing, paranoia', () => {
    expect(readDrugRules('Veil', LACE.description)!.primary).toEqual({ stats: [], skills: [], humanity: { count: 1, sides: 6, divisor: 1 }, painless: true });
    expect([effects(['Veil']).painless, effects([], ['Veil']).painless]).toEqual(['Veil', undefined]);
    expect(effects(['Zip']).feels).toEqual([{ drug: 'Zip', kind: 'paranoid' }]);
    expect(gear.slice(0, 5).map((g) => readDrugRules(g.name, g.description)).every((r) => r && !r.primary.unread && !r.addicted.unread)).toBe(true);
  });
  it('nobody on anything, and a name that is no street drug', () => {
    expect(effects([])).toBe(NO_DRUG_EFFECTS);
    expect(effects([], ['Cards', 'Lamp', '__proto__'])).toEqual(NO_DRUG_EFFECTS);
    for (const junk of [null, undefined, { street_drugs: 'x', addictions: 7 }]) expect(streetDrugEffects(junk, drugLookup(gear), () => SKILLS)).toEqual(NO_DRUG_EFFECTS);
  });
});

it.each([
  ['a condition nobody knows', `${P}the user's INT increases by 3 points while humming.`, ''],
  ['a STAT the app does not move', `${P}the user's COOL increases by 3 points.`, ''],
  ['a number out of range', `${P}the user's INT increases by 30 points.`, ''],
  ['a Skill that is none', 'In game terms this gives the user +3 to the following Skills: Humming and Flying.', ''],
  ['an addiction with another condition', '', 'While addicted, their INT is lowered by 1 point on Mondays.'],
])('%s: no effect, and it is said (#252)', (_name, primary, secondary) => {
  const e = effects(['Odd'], ['Odd'], [drug('Odd', primary, secondary)]);
  expect(e).toEqual({ stats: [], skills: [], feels: [], unread: ['Odd'] });
  expect(drugEffectLines(e)).toEqual(['Odd does more than the app can read: settle it at the table']);
});

it('reads a text in bullet points too', () => {
  const e = effects(['Odd'], [], [{ name: 'Odd', description: 'Primary Effect: Lasts 3 Hours\n\n- For the duration of the Primary Effect, the user’s INT increases by 3 points.\n\nSecondary Effect (DV13):\n\n- They hum.' }]);
  expect(e.stats).toEqual([{ stat: 'INT', value: 3, drug: 'Odd' }]);
});

it('shiftStat: above 8, at most 20, never lowered below 1', () => {
  const by = (value: number) => [{ stat: 'REF' as const, value, drug: 'X' }];
  expect([shiftStat('REF', 8, by(2)), shiftStat('REF', 19, by(5)), shiftStat('REF', 3, by(-5)), shiftStat('REF', 0, by(-1)), shiftStat('DEX', 5, by(2)), shiftStat('REF', 5, [...by(2), ...by(-2)])]).toEqual([10, 20, 1, 0, 5, 5]);
});

it('takes no long over a hostile text', () => {
  const start = performance.now();
  for (const filler of ['While addicted, the user and '.repeat(5e4), 'unless the user is currently experiencing the Primary Effect of '.repeat(5e4), '1. '.repeat(1e5), ' '.repeat(1e6), '\n- '.repeat(1e5)]) {
    readDrugRules('X', `Primary Effect: Lasts 3 Hours. Secondary Effect (DV13): ${filler}`);
    readDrugRules('X', filler);
  }
  expect(performance.now() - start).toBeLessThan(300);
});

it('a text in bullets, with and without a full stop before them, reads the same (#612)', () => {
  const listed = (stop: string) => `Primary Effect: Lasts 3 Hours\n\n- User takes 1d6 Humanity Loss upon taking a dose, which is returned if the user isn't affected by Veil's Secondary Effect${stop}\n- ${P}the user's REF increases by 2 points${stop}\n\nSecondary Effect (DV13):\n\n- While addicted, their REF is lowered by 3 points${stop}`;
  for (const stop of ['', '.']) expect(readDrugRules('Veil', listed(stop)), stop).toMatchObject({ primary: { humanity: { count: 1, sides: 6 }, stats: [{ value: 2 }] }, addicted: { stats: [{ value: -3 }] } });
});

it('the GM reads apart what the app applies and what is theirs to say (#612)', () => {
  const said = (on: string[], addictions: string[] = []) => drugEffectsForGM(effects(on, addictions), 'V');
  expect(said([])).toBeUndefined();
  expect(said([], ['Froth'])).toEqual({ applied_by_the_app: ['-1 to Humming, Basket Weaving, Juggling (addicted to Froth)'], for_you_to_say: ['Craves Froth when the GM says so'] });
  expect(said(['Prism'])).toEqual({ flashing_out: expect.stringContaining('{"field":"drug.flash","value":"V"}') });
});
