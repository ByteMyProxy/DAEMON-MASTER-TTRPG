// #474 Phase 1: the shared ammunition unit rule (Core PDF p.345, p.95).
import { describe, it, expect } from 'vitest';
import {
  ammoRoundsPerPurchase, purchasableAmmoTypes, ammoUnitText, ammoUnitSummary, ammoHoldingText, AMMO_ERRORS,
  ATTACHMENT_ERRORS,
} from './ammoUnit.js';
import { BULLET_CALIBRES, CATALOG_VALIDATORS } from './catalogGuards.js';
import {
  SYN_AMMO, SYN_AMMO_MIXED, SYN_AMMO_GRENADE, SYN_AMMO_UNTYPED, SYN_AMMO_OVERRIDE,
} from './__fixtures__/syntheticCatalog.js';

const row = (r: object): Record<string, unknown> => ({ ...r });

describe('ammoRoundsPerPurchase', () => {
  it('follows the per-type rule', () => {
    expect(ammoRoundsPerPurchase(row(SYN_AMMO), 'bullet')).toBe(10);
    expect(ammoRoundsPerPurchase(row(SYN_AMMO_MIXED), 'grenade')).toBe(1);
    expect(ammoRoundsPerPurchase(row(SYN_AMMO_MIXED), 'bullet')).toBe(10);
    expect(ammoRoundsPerPurchase(row(SYN_AMMO_MIXED), 'rocket')).toBeNull();
    expect(ammoRoundsPerPurchase(row(SYN_AMMO_GRENADE), 'grenade')).toBe(1);
    for (const t of ['bullet', 'slug', 'shell', 'arrow', 'grenade', 'rocket']) {
      expect(ammoRoundsPerPurchase(row(SYN_AMMO_UNTYPED), t)).toBeNull();
    }
  });

  it('a per_unit row sells other types one at a time', () => {
    expect(ammoRoundsPerPurchase({ ...SYN_AMMO, cost_unit: 'per_unit' }, 'bullet')).toBe(1);
  });

  it('refuses non-allowlisted types', () => {
    for (const t of ['__proto__', 'constructor', undefined, 1, null, 'BULLET', 'laser']) {
      expect(ammoRoundsPerPurchase(row(SYN_AMMO), t)).toBeNull();
    }
  });

  it('an unknown cost_unit gives null (never invented)', () => {
    expect(ammoRoundsPerPurchase({ ...SYN_AMMO, cost_unit: 'per_box' }, 'bullet')).toBeNull();
    expect(ammoRoundsPerPurchase({ ...SYN_AMMO, cost_unit: undefined }, 'bullet')).toBeNull();
  });

  it('S5: a non-array type list gives null and no purchasable types', () => {
    const variants: Record<string, unknown>[] = [
      { ...SYN_AMMO, compatible_ammo_types: 'bullet' },
      { ...SYN_AMMO, compatible_ammo_types: { bullet: true } },
      (() => { const { compatible_ammo_types: _t, ...rest } = SYN_AMMO; return rest; })(),
    ];
    for (const v of variants) {
      expect(ammoRoundsPerPurchase(v, 'bullet')).toBeNull();
      expect(purchasableAmmoTypes(v)).toEqual([]);
    }
  });
});

describe('purchasableAmmoTypes', () => {
  it('lists the row types in WEAPON_AMMO_TYPES order, bullets by calibre, deduped', () => {
    expect(purchasableAmmoTypes(row(SYN_AMMO_MIXED))).toEqual([...BULLET_CALIBRES, 'grenade']);
    expect(purchasableAmmoTypes({ ...SYN_AMMO_MIXED, compatible_ammo_types: ['grenade', 'bullet', 'grenade'] }))
      .toEqual([...BULLET_CALIBRES, 'grenade']);
    expect(purchasableAmmoTypes(row(SYN_AMMO_UNTYPED))).toEqual([]);
  });
});

describe('display texts', () => {
  it('unit text', () => {
    expect(ammoUnitText(10)).toBe('per 10 rounds');
    expect(ammoUnitText(1)).toBe('each');
  });

  it('ammoUnitSummary returns fixed strings', () => {
    expect(ammoUnitSummary(row(SYN_AMMO))).toBe('per 10 rounds');
    expect(ammoUnitSummary(row(SYN_AMMO_MIXED))).toBe('per 10 rounds; grenade each');
    expect(ammoUnitSummary(row(SYN_AMMO_GRENADE))).toBe('each');
    expect(ammoUnitSummary(row(SYN_AMMO_UNTYPED))).toBe('—');
  });

  it('ammoHoldingText', () => {
    expect(ammoHoldingText({ ammo_type: 'bullet', rounds_per_unit: 10 }, 3)).toBe('30 rounds, bullet');
    expect(ammoHoldingText({ ammo_type: 'grenade', rounds_per_unit: 1 }, 1)).toBe('1 round, grenade');
    expect(ammoHoldingText({ ammo_type: '<img>', rounds_per_unit: 10 }, 2)).toBe('20 rounds');
    expect(ammoHoldingText({ ammo_type: 'bullet' }, 2)).toBeNull();
    expect(ammoHoldingText({ ammo_type: 'bullet', rounds_per_unit: 9 }, 1)).toBe('9 rounds, bullet'); // an opened lot (#553)
    for (const bad of [0, 11, 2.5, '9']) expect(ammoHoldingText({ ammo_type: 'bullet', rounds_per_unit: bad }, 2)).toBeNull();
    expect(ammoHoldingText(null, 2)).toBeNull();
    expect(ammoHoldingText({ ammo_type: 'bullet', rounds_per_unit: 10 }, 0)).toBeNull();
  });

  it('error texts are fixed', () => {
    expect(AMMO_ERRORS.TYPE).toBe('Invalid ammunition type');
    expect(ATTACHMENT_ERRORS.EQUIP).toBe('An attachment is fitted to a weapon, in the details of that weapon');
  });
});

describe('fixtures', () => {
  it('every override row passes the ammunition guard and the override starts with SYN_AMMO', () => {
    expect(SYN_AMMO_OVERRIDE[0]).toBe(SYN_AMMO);
    for (const r of SYN_AMMO_OVERRIDE) expect(CATALOG_VALIDATORS.ammunition(r)).toBe(true);
  });
});
