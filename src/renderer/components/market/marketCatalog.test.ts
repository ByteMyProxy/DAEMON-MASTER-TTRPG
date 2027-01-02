// #254 Phase 4. Pure mapping from the shared snapshot (real GameDataLoader, hydrated with setCatalogSnapshot).
// Expected values are hand-derived from the plan: purchasable rows with finite cost > 0, one entry per category+name.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const W = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, skill: 'Handgun', concealable: true, availability: 'costly' };
const TPL_ARMOR = { name: '[EXAMPLE] Sample Jacket', covers: ['body'], sp: 7, penalty: 0, cost: 100, availability: 'cheap', source: 'template' };

async function load(categories: Record<string, unknown>) {
  vi.resetModules();
  const loader = await import('@shared/data/GameDataLoader');
  const market = await import('./marketCatalog');
  const { catalogAvailability } = await import('@/components/catalog/catalogAvailability');
  loader.setCatalogSnapshot(categories);
  const entries = market.buildCatalogEntries(market.snapshotCategories());
  return { entries, availability: catalogAvailability('ready', 'v1', entries) };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('market catalog from the shared snapshot (#254)', () => {
  it('only 1 template armor (cost 100) -> 1 entry, availability examples', async () => {
    const { entries, availability } = await load({ armor: [TPL_ARMOR] });
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe('[EXAMPLE] Sample Jacket');
    expect(availability).toBe('examples');
  });
  it('empty snapshot -> 0 entries, availability empty', async () => {
    const { entries, availability } = await load({});
    expect(entries).toHaveLength(0);
    expect(availability).toBe('empty');
  });
  it('weapon with cost 0 is excluded', async () => {
    const { entries, availability } = await load({ weapons: [{ ...W, cost: 0 }] });
    expect(entries).toHaveLength(0);
    expect(availability).toBe('empty');
  });
  it('same name in two sources -> one entry', async () => {
    const { entries, availability } = await load({ weapons: [{ ...W, source: 'cyberpunk-red' }, { ...W, source: 'hot-pursuit' }] });
    expect(entries).toHaveLength(1);
    expect(availability).toBe('ready');
  });
});

describe('the weapons ammunition is bought for (#606)', () => {
  it('has an owned underbarrel next to its gun, fed as the weapon it works as', async () => {
    await load({
      weapons: [{ ...W, ammo_type: 'heavy_pistol' }, { ...W, name: 'Thumper', skill: 'Heavy Weapons', ammo_type: 'grenade' }],
      'weapon-attachments': [{ name: 'Under', effect: 'When wielded in two hands, the weapon can also be used as a Thumper, with only 2 shots in its magazine.', cost: 5 }, { name: 'Glass', effect: '[EXAMPLE]', cost: 5 }]
        .map((a) => ({ ...a, slot_cost: 1, eligible_weapons: [], availability: 'cheap', prevents_concealment: false })),
    });
    const { ammoWeapons, fitsWeapon } = await import('./marketCatalog');
    const own = (item_category: string, item_name: string) => ({ item_key: `${item_category}:${item_name.toLowerCase()}`, item_name, item_category });
    const found = ammoWeapons([own('weapons', 'Test Pistol'), own('weapon-attachments', 'Under'), own('weapon-attachments', 'Glass')], () => undefined as never);
    expect(found.map((w) => [w.name, w.feed.type])).toEqual([['Test Pistol', 'heavy_pistol'], ['Under', 'grenade']]);
    expect([fitsWeapon({ name: 'Boom', ammoType: 'grenade' }, found[1].feed), fitsWeapon({ name: 'Boom', ammoType: 'rifle' }, found[1].feed)]).toEqual([true, false]);
  });
  it('knows the weapons of a vehicle (#594), and no mount', async () => {
    const { GUN_ROWS, GUN_WEAPONS } = await import('@shared/data/__fixtures__/vehicleWeapons');
    await load({ weapons: GUN_WEAPONS, economy: [...GUN_ROWS] } as never);
    const { ammoWeapons } = await import('./marketCatalog');
    const own = (item_name: string) => ({ item_key: `gear:${item_name.toLowerCase()}`, item_name, item_category: 'gear' });
    const found = ammoWeapons(['Hood Burster', 'Hood Tube', 'Hood Blade', 'Roof Ring', 'Tin Horn'].map(own), () => undefined as never);
    expect(found.map((w) => [w.name, w.feed.type])).toEqual([['Hood Burster', 'rifle'], ['Hood Tube', 'rocket']]);
  });
});

// #474 Phase 3: ammunition is one entry per purchasable type; attachments carry their slot cost.
describe('ammunition and weapon attachments (#474)', () => {
  async function entriesFor() {
    const fx = await import('@shared/data/__fixtures__/syntheticCatalog');
    const { entries } = await load({
      weapons: [W], ammunition: fx.SYN_AMMO_OVERRIDE, 'weapon-attachments': [fx.SYN_ATTACHMENT],
    });
    return entries;
  }

  it('Flash Canister -> one entry per type with unit text, both at the row cost and row key', async () => {
    const flash = (await entriesFor()).filter(e => e.name === '[EXAMPLE] Flash Canister');
    expect(flash.map(e => [e.lineKey, e.ammoType, e.unitText, e.cost, e.itemKey])).toEqual([
      ...['medium_pistol', 'heavy_pistol', 'very_heavy_pistol', 'rifle'].map((t) => [`ammunition:[example] flash canister|${t}`, t, 'per 10 rounds', 50, 'ammunition:[example] flash canister']),
      ['ammunition:[example] flash canister|grenade', 'grenade', 'each', 50, 'ammunition:[example] flash canister'],
    ]);
  });

  it('Blank Lot (no types) -> no entry; Rail Clip -> slot_cost 1; a weapon -> lineKey === itemKey', async () => {
    const entries = await entriesFor();
    expect(entries.some(e => e.name === '[EXAMPLE] Blank Lot')).toBe(false);
    const rail = entries.find(e => e.name === 'Rail Clip')!;
    expect(rail.slot_cost).toBe(1);
    expect(rail.lineKey).toBe('weapon-attachments:rail clip');
    const weapon = entries.find(e => e.name === W.name)!;
    expect(weapon.lineKey).toBe(weapon.itemKey);
    expect(weapon.ammoType).toBeUndefined();
  });
});

describe('wishlistCartLine (#474 A1)', () => {
  async function fixtures() {
    const fx = await import('@shared/data/__fixtures__/syntheticCatalog');
    const market = await import('./marketCatalog');
    const row = (category: string, r: { name: string }, itemData?: string) => ({
      item_key: `${category}:${r.name.toLowerCase()}`, item_name: r.name, item_data: itemData ?? JSON.stringify(r),
    });
    return { fx, market, row };
  }

  it('one purchasable type -> a typed line; 0 or 2+ types or unreadable data -> chooseType', async () => {
    const { fx, market, row } = await fixtures();
    expect(market.wishlistCartLine(row('ammunition', fx.SYN_AMMO_GRENADE))).toEqual({
      line: {
        itemKey: 'ammunition:[example] smoke shell', lineKey: 'ammunition:[example] smoke shell|grenade',
        name: '[EXAMPLE] Smoke Shell', cost: 30, category: 'ammunition', availability: 'costly', ammoType: 'grenade', unitText: 'each',
      },
    });
    expect(market.wishlistCartLine(row('ammunition', fx.SYN_AMMO_MIXED))).toEqual({ chooseType: true });
    expect(market.wishlistCartLine(row('ammunition', fx.SYN_AMMO_UNTYPED))).toEqual({ chooseType: true });
    expect(market.wishlistCartLine(row('ammunition', fx.SYN_AMMO, '{not json'))).toEqual({ chooseType: true });
    expect(market.wishlistCartLine(row('ammunition', fx.SYN_AMMO, '["bullet"]'))).toEqual({ chooseType: true });
  });

  it('a non-ammo row keeps lineKey === itemKey; paired cyberware stays paired', async () => {
    const { fx, market, row } = await fixtures();
    const rail = market.wishlistCartLine(row('weapon-attachments', fx.SYN_ATTACHMENT));
    expect('line' in rail && rail.line.lineKey).toBe('weapon-attachments:rail clip');
    expect('line' in rail && rail.line.itemKey).toBe('weapon-attachments:rail clip');
    expect('line' in rail && rail.line.cost).toBe(100);
    const eye = market.wishlistCartLine(row('cyberware', { name: 'Example Eye', cost: 100, paired: true } as { name: string }));
    expect('line' in eye && eye.line.paired).toBe(true);
  });

  it('no wishlist row ever yields an ammunition checkout line without ammoType', async () => {
    const { fx, market, row } = await fixtures();
    const wishlist = [
      ...fx.SYN_AMMO_OVERRIDE.map(r => row('ammunition', r)),
      row('ammunition', fx.SYN_AMMO, 'null'),
      row('ammunition', fx.SYN_AMMO, '{"compatible_ammo_types":"bullet","cost_unit":"per_10_units"}'),
      row('weapon-attachments', fx.SYN_ATTACHMENT),
      row('weapons', W),
    ];
    const lines = wishlist.flatMap(w => {
      const r = market.wishlistCartLine(w);
      return 'line' in r ? [{ ...r.line, quantity: 1 }] : [];
    });
    const payload = market.checkoutLines(lines);
    expect(payload.length).toBeGreaterThan(0);
    for (const p of payload) {
      if (p.itemKey.startsWith('ammunition:')) expect(p.ammoType).toBeDefined();
      else expect(Object.hasOwn(p, 'ammoType')).toBe(false);
    }
  });
});

it('a medical-grade part does not count as an owned copy (#316)', async () => {
  const { ownedCopies } = await import('./marketCatalog');
  const row = (item_data: string | null) => ({ item_key: 'cyberware:cyberaudio suite', item_name: 'Cyberaudio Suite', item_data });
  expect(ownedCopies([row('{"medical_grade":true}'), row(null), { ...row(null), item_key: 'cyberware:cybereye' }], 'cyberware:cyberaudio suite')).toBe(1);
});

it('an owned mount raises the limit of the arms or eyes it carries (#554)', async () => {
  const { ownedLimit } = await import('./marketCatalog');
  const { makeCyberwareLookup } = await import('@shared/data/cyberwareInstall');
  const lookup = makeCyberwareLookup([{ name: '[EXAMPLE] Eye Mount', type: 'borgware', description: '[EXAMPLE] The wearer can mount up to 5 additional Cybereyes on it.' }]);
  const eye = { name: 'Cybereye', category: 'cyberware', max_per_character: 2 };
  const mount = { item_category: 'cyberware', item_name: '[EXAMPLE] Eye Mount' };
  expect(ownedLimit(eye, [], lookup)).toBe(2);
  expect(ownedLimit(eye, [mount, mount], lookup)).toBe(7);
  expect(ownedLimit({ ...eye, name: 'Cyberarm' }, [mount], lookup)).toBe(2);
  expect(ownedLimit({ ...eye, max_per_character: undefined }, [mount], lookup)).toBeUndefined();
});

describe('a wished-for vehicle (#587)', () => {
  it('is read from the live catalog: a craft with its fewest rooms, or why it is not sold', async () => {
    const ship = (name: string, more: object) => ({ name, cost: 30, availability: 'everyday', category: 'Ship', ...more });
    await load({ vehicles: [ship('Raft House', { per_room: true, min_rooms: 2 }), ship('Old House', { per_room: true }), ship('Scrap Bike', {})] });
    const { wishlistCartLine, checkoutLines } = await import('./marketCatalog');
    const { VEHICLE_ERRORS } = await import('@shared/data/vehicles');
    const wish = (name: string, data: object = {}) => wishlistCartLine({ item_key: `vehicles:${name.toLowerCase()}`, item_name: name, item_data: JSON.stringify(data) });
    const raft = wish('Raft House', { per_room: true, cost: 30 }) as { line: never };
    expect(raft).toMatchObject({ line: { cost: 60, category: 'vehicles', craft: { rooms: 2 } } });
    expect(checkoutLines([{ ...(raft.line as object), quantity: 1 } as never])).toEqual([{ itemKey: 'vehicles:raft house', quantity: 1, rooms: 2 }]);
    expect(wish('Old House')).toEqual({ refused: VEHICLE_ERRORS.NO_MINIMUM });
    expect(wish('Scrap Bike')).toEqual({ line: { itemKey: 'vehicles:scrap bike', lineKey: 'vehicles:scrap bike', name: 'Scrap Bike', cost: 30, category: 'vehicles', availability: 'everyday' } });
    expect(wish('Gone', { cost: 7 })).toMatchObject({ line: { cost: 7 } });
  });
});
