// #483: a patron pays for cyberware at creation (Core PDF p.119). Invented rows and prices; "Neural Link" is a real
// name on purpose, because the rule names that install.
import { describe, it, expect } from 'vitest';
import {
  cashPaid, creationBudget, creationCharge, creationTotals, exceedsCreationBudget, patronInstallMissing, patronSpent, resolveCreationPurchases,
  type CreationLookup,
} from './creationPurchases.js';
import { PATRON_HOLDS, PATRON_NAME_MAX, cleanPatronName, isPatronHold, patronForGM, patronText } from './patron.js';
import { EQUIPMENT_BUDGET } from '../schemas/moneyLimits.js';
import { validateCharacterData } from '../schemas/character-library.js';
import type { CyberpunkCharacter } from '../types/character.js';

const cw = (name: string, cost: number, type = 'internal') => ({ name, cost, type, humanity_loss: '1', install: 'clinic' });
const CATALOG: Record<string, Array<Record<string, unknown>>> = {
  cyberware: [
    cw('Neural Link', 333, 'neuralware'), cw('[EXAMPLE] Big Gland', 1000), cw('[EXAMPLE] Small Gland', 200),
    cw('[EXAMPLE] Huge Gland', 3500), cw('[EXAMPLE] Glow Skin', 900, 'fashionware'), cw('[EXAMPLE] Epic Skin', 3000, 'fashionware'),
  ],
  gear: [{ name: '[EXAMPLE] Lamp', cost: 20, category: 'Tools' }],
  fashion: [{ name: '[EXAMPLE] Coat', cost: 600, category: 'Jacket' }],
};
const lookup: CreationLookup = (key) => {
  const [category, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const item = CATALOG[category]?.find((r) => r.name === name);
  return item && { item, catalogCategory: category };
};
const installed = (...names: string[]) => names.map((name) => ({ name, type: 'x', humanity_cost: 0, active: true }));
const LINK = 'Neural Link';
const FULL = creationBudget(undefined);
const E = (n: string) => `[EXAMPLE] ${n}`;
const resolve = (data: Partial<CyberpunkCharacter>, patron: CyberpunkCharacter['patron'] | undefined = { kind: 'corporation' }) =>
  resolveCreationPurchases({ name: 'V', role: 'Solo', patron, ...data }, lookup);
const paid = (rows: ReturnType<typeof resolve>) => rows.map((r) => r.patronPaid);

describe('what a patron pays', () => {
  it('the Neural Link is free and outside the 1500; the 1500 is used in order', () => {
    const rows = resolve({ cyberware: installed(LINK, E('Big Gland'), E('Small Gland'), E('Big Gland')) });
    expect(paid(rows)).toEqual([333, 1000, 200, 300]);
    expect(patronSpent(rows)).toBe(1500);
    expect(creationTotals(rows)).toEqual({ equipment: 700, fashion: 0 });
    expect(cashPaid(rows, FULL)).toEqual([null, null, null, 700]);
  });

  it('pays only for cyberware of the cyberware list', () => {
    const rows = resolve({
      cyberware: installed(LINK), fashion: [{ name: E('Coat'), cost: 0 }],
      gear: [{ name: E('Lamp'), cost: 0, category: 'Tools' }, { name: E('Small Gland'), cost: 0, category: 'Tools' }, { name: LINK, cost: 0, category: 'Tools' }],
    });
    expect(paid(rows)).toEqual([333, 0, 0, 0, 0]);
    expect(creationTotals(rows)).toEqual({ equipment: 20 + 200 + 333, fashion: 600 });
  });

  it('fashionware comes after the other cyberware, then the fashion money, then the equipment money', () => {
    const rows = resolve({ cyberware: installed(E('Epic Skin'), LINK, E('Big Gland')) });
    expect(paid(rows)).toEqual([500, 333, 1000]);
    expect(creationCharge(creationTotals(rows), FULL)).toEqual({ equipment: 1700, fashion: 800, spill: 1700 });
    expect(cashPaid(rows, FULL)).toEqual([1700, null, null]);
  });

  it('a second Neural Link is charged to the 1500', () => {
    const rows = resolve({ cyberware: installed(LINK, LINK) });
    expect(paid(rows)).toEqual([333, 333]);
    expect(patronSpent(rows)).toBe(333);
  });

  it('fractional prices never report more than the 1500', () => {
    const rows = resolve({ cyberware: installed(LINK) });
    const parts = Array.from({ length: 15 }, () => ({ ...rows[0], patronPaid: 100.00000000000001 }));
    expect(patronSpent([rows[0], ...parts])).toBe(1500);
  });

  it('the install is missing when it is not bought, not installed, or not in the catalog', () => {
    expect(patronInstallMissing(resolve({ cyberware: installed(E('Big Gland')) }))).toBe(true);
    expect(patronInstallMissing(resolve({ cyberware: [{ name: LINK, type: 'x', humanity_cost: 0, active: false }] }))).toBe(true);
    expect(patronInstallMissing(resolve({ gear: [{ name: LINK, cost: 0, category: 'Tools' }] }))).toBe(true);
    const empty = resolveCreationPurchases({ name: 'V', role: 'Solo', patron: { kind: 'military' }, cyberware: installed(LINK) }, () => undefined);
    expect(patronInstallMissing(empty)).toBe(true);
    expect(patronInstallMissing(resolve({ cyberware: installed(LINK) }))).toBe(false);
  });

  it('without a patron nothing is paid', () => {
    const data = { cyberware: installed(LINK, E('Big Gland')) };
    const rows = resolveCreationPurchases({ name: 'V', role: 'Solo', ...data }, lookup);
    expect(paid(rows)).toEqual([undefined, undefined]);
    expect(creationTotals(rows)).toEqual({ equipment: 1333, fashion: 0 });
    expect(cashPaid(rows, FULL)).toEqual([333, 1000]);
  });

  it('selling everything never gives more than the 2550 (cash plus stored prices)', () => {
    const coat = { fashion: [{ name: E('Coat'), cost: 0 }] };
    const builds: Array<Partial<CyberpunkCharacter>> = [
      { patron: undefined, cyberware: installed(LINK, E('Big Gland')), ...coat },
      { cyberware: installed(LINK, E('Small Gland')) },
      { cyberware: installed(LINK, E('Huge Gland')) },
      { cyberware: installed(LINK, E('Glow Skin'), E('Glow Skin'), E('Glow Skin')), ...coat },
      { cyberware: installed(LINK, LINK, E('Big Gland'), E('Big Gland')) },
      { cyberware: installed(LINK, E('Epic Skin'), E('Big Gland')) },
    ];
    for (const build of builds) {
      const rows = resolve(build);
      const totals = creationTotals(rows);
      expect(exceedsCreationBudget(totals, FULL)).toBe(false);
      const sold = cashPaid(rows, FULL).reduce<number>((sum, p, i) => sum + (p ?? 0) * rows[i].quantity, 0);
      expect(EQUIPMENT_BUDGET - creationCharge(totals, FULL).equipment + sold).toBe(EQUIPMENT_BUDGET);
    }
  });
});

describe('patron text', () => {
  it('patronForGM keeps the known kind, a clean name and an amount in range', () => {
    expect(patronForGM({ kind: 'military', name: ' [EXAMPLE]\n Third\u200b Unit ', paid_eb: 1200.5, extra: 'x' }))
      .toEqual({ kind: 'Covert military force', name: '[EXAMPLE] Third Unit', cyberware_paid_eb: 1200.5 });
    expect(patronForGM({ kind: 'corporation', name: 7, paid_eb: 1501 })).toEqual({ kind: 'Corporation' });
    expect(patronForGM({ kind: 'corporation', paid_eb: NaN })).toEqual({ kind: 'Corporation' });
  });

  it('anything else is undefined', () => {
    for (const v of [undefined, null, 'corporation', [], {}, { kind: 'toString' }, { kind: '__proto__' }, Object.create({ kind: 'military' })]) {
      expect(patronForGM(v)).toBeUndefined();
      expect(patronText(v)).toBeUndefined();
    }
  });

  it('a name is capped, and an empty one is dropped', () => {
    expect(Array.from(cleanPatronName('N'.repeat(5000))!)).toHaveLength(PATRON_NAME_MAX);
    expect(cleanPatronName(' \u200b ')).toBeUndefined();
    expect(patronText({ kind: 'corporation', name: '[EXAMPLE] Orbis' })).toBe('[EXAMPLE] Orbis (Corporation)');
  });

  it('the schema takes only the known fields', () => {
    const ok = (patron: unknown) => validateCharacterData({ name: 'V', role: 'Solo', patron });
    expect(ok({ kind: 'military' })).toBe(true);
    expect(ok({ kind: 'organized_crime', name: '[EXAMPLE] The Aunts', paid_eb: 1500 })).toBe(true);
    for (const bad of [null, 'military', {}, { kind: 'fixer' }, { kind: 'military', name: '' }, { kind: 'military', name: 'N'.repeat(61) },
      { kind: 'military', paid_eb: 1501 }, { kind: 'military', paid_eb: -1 }, { kind: 'military', debt: 1 }]) expect(ok(bad)).toBe(false);
  });
});

describe('the hold of a patron (#641)', () => {
  const PATRON = { kind: 'corporation', name: '[EXAMPLE] Orbis' };
  it('is one of seven names', () => {
    expect(new Set(PATRON_HOLDS).size).toBe(7);
    expect(PATRON_HOLDS.every(isPatronHold)).toBe(true);
    for (const v of ['', 'blackmail', '[EXAMPLE] obey', null, undefined, 3, ['Blackmail']]) expect(isPatronHold(v)).toBe(false);
  });
  it('goes to the GM with a patron, and only one of the seven', () => {
    expect(patronForGM(PATRON, PATRON_HOLDS[6])).toEqual({ kind: 'Corporation', name: '[EXAMPLE] Orbis', secret_hold: PATRON_HOLDS[6] });
    for (const hold of [null, undefined, '[EXAMPLE] obey']) expect(patronForGM(PATRON, hold)).toEqual({ kind: 'Corporation', name: '[EXAMPLE] Orbis' });
    expect(patronForGM(undefined, PATRON_HOLDS[0])).toBeUndefined();
    expect(patronForGM({ ...PATRON, secret_hold: PATRON_HOLDS[0] })).not.toHaveProperty('secret_hold');
    expect(patronText({ ...PATRON, secret_hold: PATRON_HOLDS[0] })).toBe('[EXAMPLE] Orbis (Corporation)');
  });
});
