// #522: how a weapon is fed, and which ammunition is loose. Invented data.
import { describe, expect, it } from 'vitest';
import { ammoChoices, ammoKey, ammoName, feedOf, inWeapon, isFired, isLoose, loadedRows, roundsOf } from './magazine';
import { catalogItemJson } from './catalogItemJson';

const gun = (more: object = {}) => ({ type: 'ranged', magazine: 8, ammo_type: 'bullet', description: '', ...more }) as never;
const row = (id: string, data: object | string, quantity = 1, item_key = 'ammunition:a') =>
  ({ id, item_key, item_name: item_key, item_category: 'ammunition', item_data: typeof data === 'string' ? data : JSON.stringify(data), quantity });
const lot = (more: object = {}) => ({ rounds_per_unit: 10, ammo_type: 'bullet', ...more });

describe('feedOf', () => {
  it('a gun by its magazine, a bow by the arrow', () => {
    expect(feedOf(gun())).toEqual({ type: 'bullet', nonBasic: false, size: 8 });
    expect(feedOf(gun({ ammo_type: 'arrow', magazine: undefined }))).toEqual({ type: 'arrow', nonBasic: false, size: null });
    expect(feedOf(gun({ ammo_type: 'arrow', magazine: 1 }))?.size).toBe(1);
  });
  it('a shotgun takes shells next to its slugs, when the catalog says so (#271)', () => {
    const slug = (alt_fire?: object) => gun({ ammo_type: 'slug', alt_fire });
    expect(feedOf(slug({ shotgun_shell: true }))).toEqual({ type: 'slug', also: 'shell', nonBasic: false, size: 8 });
    for (const w of [slug(), slug({ shotgun_shell: 'yes' }), slug(Object.create({ shotgun_shell: true })), gun({ alt_fire: { shotgun_shell: true } })]) expect(feedOf(w)).not.toHaveProperty('also');
  });
  it.each([0, -1, 1.5, 201, Number.NaN, '8', undefined])('never guesses a magazine of %s', (magazine) => {
    expect(feedOf(gun({ magazine }))).toBeNull();
  });
  it('knows nothing of an exotic, a melee weapon, no weapon or a gun without ammunition', () => {
    for (const w of [gun({ type: 'exotic' }), gun({ type: 'melee' }), null, undefined, gun({ ammo_type: undefined })]) expect(feedOf(w)).toBeNull();
  });
});

describe('ammunition rows', () => {
  it('one entry bought as slugs and as shells is two kinds (#271)', () => {
    const [slug, shell, plain] = ['slug', 'shell', 'bullet'].map((ammo_type, i) => row(String(i), lot({ ammo_type })));
    expect(new Set([slug, shell, plain].map(ammoKey)).size).toBe(3);
    expect([slug, shell, plain].map(ammoName)).toEqual(['ammunition:a (slug)', 'ammunition:a (shell)', 'ammunition:a']);
    const item = () => ({ name: 'A', compatible_ammo_types: ['slug', 'shell'] });
    expect(ammoChoices({ type: 'slug', also: 'shell', nonBasic: false, size: 4 }, [slug, shell, plain], item).map((c) => c.item_id)).toEqual(['1', '0']);
    expect(ammoChoices({ type: 'slug', nonBasic: false, size: 4 }, [slug, shell, plain], item).map((c) => c.item_id)).toEqual(['0']);
  });
  it('reads the marks as own values only', () => {
    expect(inWeapon({ in_weapon: 'w' })).toBe('w');
    for (const bad of [{}, { in_weapon: 1 }, { in_weapon: '' }, { in_weapon: 'x'.repeat(101) }, '{', null, Object.create({ in_weapon: 'w' })]) expect(inWeapon(bad)).toBeNull();
    expect([isFired({ fired: true }), isFired({ fired: 'yes' }), isFired(null)]).toEqual([true, false, false]);
  });
  it('counts rounds, none for a row that does not say', () => {
    expect([roundsOf(row('a', lot(), 3)), roundsOf(row('a', {}, 3)), roundsOf(row('a', { rounds_per_unit: 1e9 })), roundsOf(row('a', lot(), 0))]).toEqual([30, 0, 0, 0]);
  });
  it('is loose without a mark, and when the weapon it was in is gone', () => {
    const rows = [row('a', lot()), row('b', lot({ in_weapon: 'w' })), row('c', lot({ in_weapon: 'gone' })), row('d', lot({ fired: true })), row('e', lot({ in_cyberware: 'w' })), { ...row('w', {}), item_category: 'weapons' }];
    expect(rows.filter((r) => isLoose(r, rows)).map((r) => r.id)).toEqual(['a', 'c', 'w']);
    expect(loadedRows(rows, 'w').map((r) => r.id)).toEqual(['b']);
    const feed = { type: 'bullet' as const, nonBasic: false, size: 8 };
    expect(ammoChoices(feed, rows, () => ({ name: 'A', compatible_ammo_types: ['bullet'] }))).toEqual([{ item_id: 'a', name: 'ammunition:a', rounds: 20 }]);
    expect(ammoChoices(feed, rows, () => undefined)).toEqual([]);
  });
  it('a catalog row or a client never carries the marks into the inventory', () => {
    expect(JSON.stringify(catalogItemJson({ name: 'A', in_weapon: 'w', fired: true } as never))).not.toMatch(/in_weapon|fired/);
  });
});
